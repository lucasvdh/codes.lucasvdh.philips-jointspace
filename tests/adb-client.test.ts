import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "crypto";
import * as net from "net";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import {
  AdbError,
  AdbStage,
  adbShell,
  encodeMessage,
  generateAdbKey,
  loadOrCreateAdbKey,
  MessageReader,
} from "../drivers/philips-jointspace/adb-client";

const A_CNXN = 0x4e584e43;
const A_AUTH = 0x48545541;
const A_OPEN = 0x4e45504f;
const A_OKAY = 0x59414b4f;
const A_CLSE = 0x45534c43;
const A_WRTE = 0x45545257;
const A_STLS = 0x534c5453;

const key = generateAdbKey("homey-test");

/** Rebuilds the modulus from adbd's key blob, the way adbd reads it. */
function modulusFromAdbKey(publicKey: string): Buffer {
  const blob = Buffer.from(publicKey.split(" ")[0], "base64");
  assert.equal(blob.length, 524);
  assert.equal(blob.readUInt32LE(0), 64);
  assert.equal(blob.readUInt32LE(520), 65537);
  return Buffer.from(blob.subarray(8, 264)).reverse();
}

function verifies(publicKey: string, token: Buffer, signature: Buffer): boolean {
  const modulus = modulusFromAdbKey(publicKey);
  const keyObject = crypto.createPublicKey({
    key: { kty: "RSA", n: modulus.toString("base64url"), e: "AQAB" },
    format: "jwk",
  });
  try {
    const digestInfo = crypto.publicDecrypt({ key: keyObject, padding: crypto.constants.RSA_PKCS1_PADDING }, signature);
    return digestInfo.subarray(-20).equals(token);
  } catch {
    return false;
  }
}

interface FakeTv {
  /** Keys the TV accepts without asking. */
  known: string[];
  /** What the user does with the prompt: accept, deny (closes), or nothing. */
  prompt?: "accept" | "deny" | "ignore";
  tls?: boolean;
  output?: string;
  commands: string[];
}

async function withFakeTv(tv: FakeTv, run: (port: number) => Promise<void>): Promise<void> {
  const server = net.createServer((socket) => {
    const reader = new MessageReader();
    const token = crypto.randomBytes(20);
    const send = (cmd: number, a0: number, a1: number, data?: Buffer) => socket.write(encodeMessage(cmd, a0, a1, data));
    socket.on("data", (chunk) => {
      for (const m of reader.push(chunk)) {
        if (m.command === A_CNXN) {
          if (tv.tls) send(A_STLS, 0x01000000, 0);
          else send(A_AUTH, 1, 0, token);
        } else if (m.command === A_AUTH && m.arg0 === 2) {
          const ok = tv.known.some((k) => verifies(k, token, m.data));
          if (ok) send(A_CNXN, 0x01000001, 4096, Buffer.from("device::ro.product.model=TPM171E;\0"));
          else send(A_AUTH, 1, 0, token);
        } else if (m.command === A_AUTH && m.arg0 === 3) {
          const publicKey = m.data.toString().replace(/\0$/, "");
          modulusFromAdbKey(publicKey);
          if (tv.prompt === "accept") {
            tv.known.push(publicKey);
            send(A_CNXN, 0x01000001, 4096, Buffer.from("device::\0"));
          } else if (tv.prompt === "deny") {
            socket.destroy();
          }
        } else if (m.command === A_OPEN) {
          tv.commands.push(m.data.toString().replace(/\0$/, ""));
          const remote = 7;
          send(A_OKAY, remote, m.arg0);
          const out = Buffer.from(tv.output ?? "");
          // Two chunks, to check that the output is joined.
          send(A_WRTE, remote, m.arg0, out.subarray(0, 10));
          send(A_WRTE, remote, m.arg0, out.subarray(10));
          send(A_CLSE, remote, m.arg0);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as net.AddressInfo).port);
  } finally {
    server.close();
  }
}

test("a known key runs the command without a prompt on the TV", async () => {
  const tv: FakeTv = { known: [key.publicKey], output: "inputMap: inputId -> TvInputState\n  …" , commands: [] };
  const stages: AdbStage[] = [];
  await withFakeTv(tv, async (port) => {
    const out = await adbShell({ host: "127.0.0.1", port, key, command: "dumpsys tv_input", onStage: (s) => stages.push(s) });
    assert.equal(out, "inputMap: inputId -> TvInputState\n  …");
  });
  assert.deepEqual(tv.commands, ["shell:dumpsys tv_input"]);
  assert.deepEqual(stages, ["connecting", "authenticating", "running"]);
});

test("a new key is sent for confirmation and accepted", async () => {
  const tv: FakeTv = { known: [], prompt: "accept", output: "ok", commands: [] };
  const stages: AdbStage[] = [];
  await withFakeTv(tv, async (port) => {
    assert.equal(await adbShell({ host: "127.0.0.1", port, key, command: "echo ok", onStage: (s) => stages.push(s) }), "ok");
  });
  assert.deepEqual(stages, ["connecting", "authenticating", "confirm-on-tv", "running"]);
  assert.deepEqual(tv.known, [key.publicKey]);
});

test("a denied prompt is reported as rejected", async () => {
  await withFakeTv({ known: [], prompt: "deny", commands: [] }, async (port) => {
    await assert.rejects(adbShell({ host: "127.0.0.1", port, key, command: "x" }), (e: AdbError) => e.code === "rejected");
  });
});

test("an unanswered prompt times out", async () => {
  await withFakeTv({ known: [], prompt: "ignore", commands: [] }, async (port) => {
    await assert.rejects(
      adbShell({ host: "127.0.0.1", port, key, command: "x", confirmTimeoutMs: 200 }),
      (e: AdbError) => e.code === "timeout",
    );
  });
});

test("TLS-only wireless debugging is reported", async () => {
  await withFakeTv({ known: [], tls: true, commands: [] }, async (port) => {
    await assert.rejects(adbShell({ host: "127.0.0.1", port, key, command: "x" }), (e: AdbError) => e.code === "tls");
  });
});

test("a closed port means debugging is off", async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await assert.rejects(adbShell({ host: "127.0.0.1", port, key, command: "x" }), (e: AdbError) => e.code === "refused");
});

test("the key is created once and then reused", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "adbkey-")), "adbkey.json");
  const first = loadOrCreateAdbKey(file, "homey-test");
  const second = loadOrCreateAdbKey(file, "homey-test");
  assert.deepEqual(second, first);
  assert.match(first.publicKey, / homey-test$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a trusted-only retry fails instead of prompting again", async () => {
  await withFakeTv({ known: [], prompt: "accept", commands: [] }, async (port) => {
    await assert.rejects(
      adbShell({ host: "127.0.0.1", port, key, command: "x", askToTrust: false }),
      (e: AdbError) => e.code === "rejected",
    );
  });
});

test("onOutput streams the output instead of collecting it", async () => {
  const tv: FakeTv = { known: [key.publicKey], output: "@@SESSIONS\n@@AUDIO\n@@END\n", commands: [] };
  const pieces: string[] = [];
  await withFakeTv(tv, async (port) => {
    const out = await adbShell({ host: "127.0.0.1", port, key, command: "while :; do ...; done", onOutput: (t) => pieces.push(t) });
    assert.equal(out, "");
  });
  assert.equal(pieces.length, 2);
  assert.equal(pieces.join(""), "@@SESSIONS\n@@AUDIO\n@@END\n");
});

test("onOutput keeps a UTF-8 character that is split across chunks whole", async () => {
  // The fake TV cuts after 10 bytes: "Wiedergab" + the first byte of "é".
  const tv: FakeTv = { known: [key.publicKey], output: "Wiedergabé läuft", commands: [] };
  const pieces: string[] = [];
  await withFakeTv(tv, async (port) => {
    await adbShell({ host: "127.0.0.1", port, key, command: "x", onOutput: (t) => pieces.push(t) });
  });
  assert.equal(pieces.join(""), "Wiedergabé läuft");
});
