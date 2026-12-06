import { AdbError, AdbKey, adbShell, AdbShellOptions, AdbStage } from "./adb-client";
import { parseTvInputDump, TvInput } from "./tv-inputs";

export type ScanStage = AdbStage | "retrying";

export interface AdbRunOptions {
  host: string;
  key: AdbKey;
  onStage?: (stage: ScanStage) => void;
  confirmTimeoutMs?: number;
  pollIntervalMs?: number;
  shell?: (options: AdbShellOptions) => Promise<string>;
}

/**
 * Runs one command over ADB, asking the TV to trust Homey's key if it doesn't
 * yet. A TPM171E saves the key when the user confirms, but never answers on the
 * connection that asked. So while the TV asks, new connections with the same
 * key are tried every few seconds, and once more after a timeout; none of them
 * asks the TV again.
 */
export async function runAdbCommand(options: AdbRunOptions & { command: string }): Promise<string> {
  const shell = options.shell ?? adbShell;
  const interval = options.pollIntervalMs ?? 3_000;
  const base = { host: options.host, key: options.key, command: options.command };
  const controller = new AbortController();
  const trusted = () => shell({ ...base, askToTrust: false, signal: controller.signal });
  let asked = false;

  const poll = async (): Promise<string | null> => {
    while (!controller.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, interval));
      if (controller.signal.aborted) return null;
      try {
        return await trusted();
      } catch {
        // not trusted yet
      }
    }
    return null;
  };

  try {
    return await new Promise<string>((resolve, reject) => {
      const onStage = (stage: AdbStage) => {
        options.onStage?.(stage);
        if (stage === "confirm-on-tv" && !asked) {
          asked = true;
          void poll().then((found) => found !== null && resolve(found));
        }
      };
      shell({ ...base, onStage, signal: controller.signal, confirmTimeoutMs: options.confirmTimeoutMs ?? 120_000 }).then(
        resolve,
        reject,
      );
    });
  } catch (err) {
    const retry = err instanceof AdbError && (err.code === "timeout" || (asked && (err.code === "rejected" || err.code === "closed")));
    if (!retry) throw err;
    controller.abort();
    options.onStage?.("retrying");
    try {
      return await shell({ ...base, askToTrust: false });
    } catch (retryErr) {
      throw retryErr instanceof AdbError && retryErr.code === "rejected" ? err : retryErr;
    }
  } finally {
    controller.abort();
  }
}

/** Reads the TV's inputs over ADB. */
export async function scanTvInputs(options: AdbRunOptions): Promise<TvInput[]> {
  const inputs = parseTvInputDump(await runAdbCommand({ ...options, command: "dumpsys tv_input" }));
  if (inputs.length === 0) {
    throw new AdbError("protocol", "The TV answered, but listed no inputs that can be selected.");
  }
  return inputs;
}
