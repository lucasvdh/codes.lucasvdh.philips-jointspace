import { AdbError, AdbKey, adbShell, AdbShellOptions } from "./adb-client";
import { passthroughUri } from "./tv-inputs";

export const ADB_KEY_PATH = "/userdata/adbkey.json";
export const ADB_KEY_NAME = "Homey (Philips TV app)";

export interface AdbSwitchResult {
  /** Which intent the TV accepted. */
  method: "selecturi" | "view";
  /** What `am start` printed, for the report. */
  output: string;
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function selectUriCommand(inputId: string): string {
  return `am start -a org.droidtv.playtv.SELECTURI -n org.droidtv.playtv/.PlayTvActivity --es uri ${quote(passthroughUri(inputId))} 2>&1`;
}

/** The standard Android TV way: whichever TV app handles the input's passthrough URI. */
export function viewCommand(inputId: string): string {
  return `am start -a android.intent.action.VIEW -d ${quote(passthroughUri(inputId))} 2>&1`;
}

/**
 * `am start` exits 0 even when it couldn't start anything; its output says so.
 * "Warning: Activity not started, its current task has been brought to the front"
 * is fine: the TV app was already showing and got the intent.
 */
export function amStartFailed(output: string): boolean {
  return /^(Error|Exception)|does not exist|unable to resolve|SecurityException|Permission Denial/im.test(output);
}

/**
 * Switches an Android TV to an input over ADB, for TVs that accept the JointSpace
 * activities/launch call but don't act on it. Never asks the TV to trust Homey:
 * that only happens on the settings page.
 */
export async function switchInputOverAdb(options: {
  host: string;
  key: AdbKey;
  inputId: string;
  timeoutMs?: number;
  shell?: (options: AdbShellOptions) => Promise<string>;
}): Promise<AdbSwitchResult> {
  const shell = options.shell ?? adbShell;
  const run = (command: string) =>
    shell({ host: options.host, key: options.key, command, askToTrust: false, timeoutMs: options.timeoutMs ?? 5_000 });
  const selectUri = (await run(selectUriCommand(options.inputId))).trim();
  if (!amStartFailed(selectUri)) return { method: "selecturi", output: selectUri };
  const view = (await run(viewCommand(options.inputId))).trim();
  if (!amStartFailed(view)) return { method: "view", output: view };
  throw new AdbError("protocol", `The TV didn't start the input: ${selectUri.split("\n")[0]} / ${view.split("\n")[0]}`);
}
