import { AdbError, AdbKey, adbShell, AdbShellOptions } from "./adb-client";
import { passthroughUri } from "./tv-inputs";

export const ADB_KEY_PATH = "/userdata/adbkey.json";
export const ADB_KEY_NAME = "Homey (Philips TV app)";

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** What works on 2023 Philips Google TVs, which ignore SELECTURI: VIEW with the input's passthrough URI as data. */
export function viewCommand(inputId: string): string {
  return `am start -a android.intent.action.VIEW -d ${quote(passthroughUri(inputId))} -n org.droidtv.playtv/.PlayTvActivity -f 0x10000000 2>&1`;
}

/**
 * `am start` exits 0 even when it couldn't start anything; its output says so.
 * "Warning: Activity not started, its current task has been brought to the front"
 * is fine: the TV app was already showing and got the intent.
 */
export function amStartFailed(output: string): boolean {
  return /^(Error|Exception)|does not exist|unable to resolve|SecurityException|Permission Denial/im.test(output);
}

/** Switches an Android TV to an input over ADB. Never asks the TV to trust Homey: that only happens on the settings page. */
export async function switchInputOverAdb(options: {
  host: string;
  key: AdbKey;
  inputId: string;
  timeoutMs?: number;
  shell?: (options: AdbShellOptions) => Promise<string>;
}): Promise<string> {
  const shell = options.shell ?? adbShell;
  const output = (
    await shell({ host: options.host, key: options.key, command: viewCommand(options.inputId), askToTrust: false, timeoutMs: options.timeoutMs ?? 5_000 })
  ).trim();
  if (amStartFailed(output)) throw new AdbError("protocol", `The TV didn't start the input: ${output.split("\n").pop()}`);
  return output;
}
