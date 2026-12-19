/**
 * Just enough of the ADB wire protocol to run one shell command on a TV with
 * network debugging on: CNXN, RSA AUTH, OPEN "shell:", read until CLSE (or,
 * with onOutput, stream the output until the caller aborts). See
 * https://android.googlesource.com/platform/packages/modules/adb/+/HEAD/protocol.txt
 * Wireless debugging with a pairing code (TLS, Android 11+) is not supported.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as net from "net";
import type { Duplex } from "stream";

const A_CNXN = 0x4e584e43;
const A_AUTH = 0x48545541;
const A_OPEN = 0x4e45504f;
const A_OKAY = 0x59414b4f;
const A_CLSE = 0x45534c43;
const A_WRTE = 0x45545257;
const A_STLS = 0x534c5453;

const AUTH_TOKEN = 1;
const AUTH_SIGNATURE = 2;
const AUTH_RSAPUBLICKEY = 3;

const A_VERSION = 0x01000000;
const MAX_PAYLOAD = 256 * 1024;
const HEADER_LENGTH = 24;
const LOCAL_ID = 1;

// DigestInfo for SHA-1: adbd verifies the token as if it were a SHA-1 digest.
const SHA1_DIGEST_INFO = Buffer.from("3021300906052b0e03021a05000414", "hex");

export const ADB_PORT = 5555;

export interface AdbMessage {
  command: number;
  arg0: number;
  arg1: number;
  data: Buffer;
}

export function encodeMessage(command: number, arg0: number, arg1: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(HEADER_LENGTH);
  let checksum = 0;
  for (const byte of data) checksum = (checksum + byte) >>> 0;
  header.writeUInt32LE(command, 0);
  header.writeUInt32LE(arg0 >>> 0, 4);
  header.writeUInt32LE(arg1 >>> 0, 8);
  header.writeUInt32LE(data.length, 12);
  header.writeUInt32LE(checksum, 16);
  header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([header, data]);
}

/** Splits a byte stream into ADB messages. */
export class MessageReader {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): AdbMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: AdbMessage[] = [];
    while (this.buffer.length >= HEADER_LENGTH) {
      const command = this.buffer.readUInt32LE(0);
      const length = this.buffer.readUInt32LE(12);
      if (this.buffer.readUInt32LE(20) !== (command ^ 0xffffffff) >>> 0) {
        throw new AdbError("protocol", "The TV sent something that isn't ADB. Is port 5555 the TV's debugging port?");
      }
      if (length > MAX_PAYLOAD * 4) throw new AdbError("protocol", `ADB message too large (${length} bytes)`);
      if (this.buffer.length < HEADER_LENGTH + length) break;
      messages.push({
        command,
        arg0: this.buffer.readUInt32LE(4),
        arg1: this.buffer.readUInt32LE(8),
        data: this.buffer.subarray(HEADER_LENGTH, HEADER_LENGTH + length),
      });
      this.buffer = this.buffer.subarray(HEADER_LENGTH + length);
    }
    return messages;
  }
}

export interface AdbKey {
  /** PKCS#8 PEM. */
  privateKey: string;
  /** adbd's format: base64 of the mincrypt RSAPublicKey struct, a space and a name. */
  publicKey: string;
}

function modInverse(a: bigint, m: bigint): bigint {
  let [oldR, r] = [a % m, m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  return ((oldS % m) + m) % m;
}

function toLittleEndian(value: bigint, bytes: number): Buffer {
  const out = Buffer.alloc(bytes);
  let v = value;
  for (let i = 0; i < bytes; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function adbPublicKey(publicKey: crypto.KeyObject, name: string): string {
  const jwk = publicKey.export({ format: "jwk" });
  const n = BigInt("0x" + Buffer.from(String(jwk.n), "base64url").toString("hex"));
  const e = Number(BigInt("0x" + Buffer.from(String(jwk.e), "base64url").toString("hex")));
  const bits = 2048;
  const words = bits / 32;
  const r32 = 1n << 32n;
  const n0inv = (r32 - modInverse(n % r32, r32)) % r32;
  const rr = (1n << BigInt(bits * 2)) % n;
  const header = Buffer.alloc(8);
  header.writeUInt32LE(words, 0);
  header.writeUInt32LE(Number(n0inv), 4);
  const exponent = Buffer.alloc(4);
  exponent.writeUInt32LE(e, 0);
  const blob = Buffer.concat([header, toLittleEndian(n, bits / 8), toLittleEndian(rr, bits / 8), exponent]);
  return `${blob.toString("base64")} ${name}`;
}

export function generateAdbKey(name: string): AdbKey {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 65537 });
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: adbPublicKey(publicKey, name),
  };
}

/** Reads the key from `path`, or creates and saves one. The TV remembers it after "Always allow". */
export function loadOrCreateAdbKey(path: string, name: string): AdbKey {
  try {
    const stored = JSON.parse(fs.readFileSync(path, "utf8")) as Partial<AdbKey>;
    if (typeof stored.privateKey === "string" && typeof stored.publicKey === "string") {
      return { privateKey: stored.privateKey, publicKey: stored.publicKey };
    }
  } catch {
    // missing or unreadable: make a new one
  }
  const key = generateAdbKey(name);
  fs.writeFileSync(path, JSON.stringify(key), { mode: 0o600 });
  return key;
}

export function signToken(privateKey: string, token: Buffer): Buffer {
  return crypto.privateEncrypt(
    { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.concat([SHA1_DIGEST_INFO, token]),
  );
}

export type AdbErrorCode = "unreachable" | "refused" | "timeout" | "rejected" | "tls" | "protocol" | "closed";

export class AdbError extends Error {
  constructor(readonly code: AdbErrorCode, message: string) {
    super(message);
    this.name = "AdbError";
  }
}

export type AdbStage = "connecting" | "authenticating" | "confirm-on-tv" | "running";

export interface AdbShellOptions {
  host: string;
  port?: number;
  key: AdbKey;
  command: string;
  onStage?: (stage: AdbStage) => void;
  /** Per step; the TV's confirmation prompt gets confirmTimeoutMs instead. */
  timeoutMs?: number;
  confirmTimeoutMs?: number;
  /** false: fail with "rejected" instead of asking the TV to trust a new key. */
  askToTrust?: boolean;
  /**
   * Streams the output instead of collecting it: for a command that keeps
   * running until it is aborted. timeoutMs then also bounds the silence
   * between two pieces of output. The promise resolves with "".
   */
  onOutput?: (text: string) => void;
  signal?: AbortSignal;
  connect?: (host: string, port: number) => Duplex;
}

function defaultConnect(host: string, port: number): Duplex {
  return net.connect({ host, port });
}

export function adbShell(options: AdbShellOptions): Promise<string> {
  const { host, key, command, onStage } = options;
  const port = options.port ?? ADB_PORT;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const confirmTimeoutMs = options.confirmTimeoutMs ?? 60_000;

  return new Promise<string>((resolve, reject) => {
    const socket = (options.connect ?? defaultConnect)(host, port);
    const reader = new MessageReader();
    const output: Buffer[] = [];
    const decoder = new TextDecoder("utf-8");
    let stage: AdbStage = "connecting";
    let signed = false;
    let remoteId: number | null = null;
    let done = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (error: AdbError | null, result?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      socket.removeAllListeners("data");
      socket.on("error", () => undefined);
      socket.destroy();
      if (error) reject(error);
      else resolve(result ?? "");
    };

    const arm = (ms: number, error: () => AdbError) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(error()), ms);
    };

    const setStage = (next: AdbStage) => {
      stage = next;
      onStage?.(next);
    };

    const send = (cmd: number, arg0: number, arg1: number, data?: Buffer) => {
      if (!done) socket.write(encodeMessage(cmd, arg0, arg1, data));
    };

    const handle = (message: AdbMessage) => {
      switch (message.command) {
        case A_AUTH:
          if (message.arg0 !== AUTH_TOKEN) return;
          if (!signed) {
            signed = true;
            setStage("authenticating");
            send(A_AUTH, AUTH_SIGNATURE, 0, signToken(key.privateKey, message.data));
          } else if (options.askToTrust === false) {
            finish(new AdbError("rejected", "The TV doesn't know this key yet."));
          } else if (stage !== "confirm-on-tv") {
            setStage("confirm-on-tv");
            arm(confirmTimeoutMs, () => new AdbError("timeout", "Nobody confirmed the debugging request on the TV in time."));
            send(A_AUTH, AUTH_RSAPUBLICKEY, 0, Buffer.from(`${key.publicKey}\0`));
          } else {
            finish(new AdbError("rejected", "The TV refused the debugging request."));
          }
          return;
        case A_STLS:
          finish(new AdbError("tls", "This TV only accepts wireless debugging with a pairing code, which the app doesn't support."));
          return;
        case A_CNXN:
          setStage("running");
          arm(timeoutMs, () => new AdbError("timeout", "The TV did not answer the command in time."));
          send(A_OPEN, LOCAL_ID, 0, Buffer.from(`shell:${command}\0`));
          return;
        case A_OKAY:
          if (message.arg1 === LOCAL_ID) remoteId = message.arg0;
          return;
        case A_WRTE:
          if (message.arg1 !== LOCAL_ID) return;
          remoteId = message.arg0;
          if (options.onOutput) options.onOutput(decoder.decode(message.data, { stream: true }));
          else output.push(Buffer.from(message.data));
          arm(timeoutMs, () => new AdbError("timeout", "The TV stopped sending the command's output."));
          send(A_OKAY, LOCAL_ID, remoteId);
          return;
        case A_CLSE:
          if (message.arg1 !== LOCAL_ID) return;
          send(A_CLSE, LOCAL_ID, remoteId ?? message.arg0);
          finish(null, Buffer.concat(output).toString("utf8"));
          return;
        default:
          return;
      }
    };

    const onAbort = () => finish(new AdbError("closed", "Stopped."));
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    setStage("connecting");
    arm(timeoutMs, () => new AdbError("unreachable", `No answer from ${host}:${port}.`));

    socket.on("connect", () => {
      arm(timeoutMs, () => new AdbError("timeout", "The TV accepted the connection but did not start ADB."));
      send(A_CNXN, A_VERSION, MAX_PAYLOAD, Buffer.from("host::\0"));
    });
    socket.on("data", (chunk: Buffer) => {
      try {
        for (const message of reader.push(chunk)) handle(message);
      } catch (err) {
        finish(err instanceof AdbError ? err : new AdbError("protocol", (err as Error).message));
      }
    });
    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED") {
        finish(new AdbError("refused", `${host} refused a connection on port ${port}: debugging is off on the TV.`));
      } else if (err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH" || err.code === "ETIMEDOUT") {
        finish(new AdbError("unreachable", `${host} can't be reached (${err.code}).`));
      } else {
        finish(new AdbError("closed", err.message));
      }
    });
    socket.on("close", () => {
      if (stage === "confirm-on-tv") finish(new AdbError("rejected", "The TV refused the debugging request."));
      else finish(new AdbError("closed", "The TV closed the ADB connection."));
    });
  });
}
