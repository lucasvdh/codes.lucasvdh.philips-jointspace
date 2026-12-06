import { AdbError, AdbErrorCode, AdbKey, adbShell, AdbShellOptions } from "./adb-client";
import { CecDevice, parseCecDevices, parseTvInputDump, parseTvInputHardware, TvInput, TvInputHardware } from "./tv-inputs";

/** Whether Homey can read the TV over ADB right now, without asking anything on the TV. */
export type AdbStatus = "trusted" | "untrusted" | "off" | "unreachable" | "tls" | "error";

export interface AdbStatusResult {
  status: AdbStatus;
  message?: string;
}

export interface AdbSnapshot {
  status: AdbStatus;
  message?: string;
  properties?: Record<string, string>;
  /** Inputs that can be selected, as the scan reads them. */
  inputs?: TvInput[];
  /** Every input id the TV lists, including CEC devices and app inputs. */
  inputIds?: string[];
  /** The input hardware and the input id Android maps each one to. */
  hardware?: TvInputHardware[];
  cecDevices?: CecDevice[];
  /** dumpsys tv_input as the TV printed it, to check the parsing against. */
  inputDump?: string;
  foregroundActivity?: string;
  playTvVersion?: string;
  /** Which activities take the input-switching intents, and the TV app packages. */
  tvAppIntents?: string;
}

// Filtered on the TV, so the serial number and MAC addresses never leave it.
const PROPERTY_PATTERN =
  "^\\[(ro\\.product\\.(model|manufacturer|device|board)|ro\\.board\\.platform|ro\\.build\\.(fingerprint|date|version\\.(release|sdk|security_patch|incremental))|ro\\.tpvision\\.[a-z0-9_.]+|ro\\.philips\\.[a-z0-9_.]+|persist\\.sys\\.locale)\\]";

const SECTION = "=== ";

export const ADB_REPORT_COMMAND = [
  `echo '${SECTION}properties'`,
  `getprop | grep -E '${PROPERTY_PATTERN}' | grep -viE 'serial|mac'`,
  `echo '${SECTION}tv_input'`,
  "dumpsys tv_input 2>/dev/null",
  `echo '${SECTION}activity'`,
  "dumpsys activity activities 2>/dev/null | grep -m1 -E 'mResumedActivity|topResumedActivity'",
  `echo '${SECTION}playtv'`,
  "dumpsys package org.droidtv.playtv 2>/dev/null | grep -m1 versionName",
  `echo '${SECTION}playtv_intents'`,
  // Which TV app takes the intents the app switches inputs with; newer TVs may use another one.
  "cmd package query-activities --brief -a org.droidtv.playtv.SELECTURI 2>&1 | head -5",
  "cmd package query-activities --brief -a android.intent.action.WATCH_TV 2>&1 | head -5",
  "pm list packages 2>/dev/null | grep -iE 'playtv|channels|tvcenter|livetv|wwtv' | head -10",
].join("; ");

export function parseAdbReport(output: string): Omit<AdbSnapshot, "status"> {
  const sections: Record<string, string> = {};
  let current = "";
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith(SECTION)) {
      current = line.slice(SECTION.length).trim();
      sections[current] = "";
    } else if (current) {
      sections[current] += `${line}\n`;
    }
  }

  const properties: Record<string, string> = {};
  for (const match of (sections.properties ?? "").matchAll(/^\[([^\]]+)\]: \[([^\]]*)\]/gm)) {
    properties[match[1]] = match[2];
  }
  const dump = sections.tv_input ?? "";
  const inputIds = [...new Set([...dump.matchAll(/TvInputInfo\{id=([^,}\s]+)/g)].map((m) => m[1]))].sort();
  const foreground = /ActivityRecord\{\S+ \S+ (\S+)/.exec(sections.activity ?? "")?.[1];
  const playTvVersion = /versionName=(\S+)/.exec(sections.playtv ?? "")?.[1];

  return {
    properties,
    inputs: parseTvInputDump(dump),
    inputIds,
    hardware: parseTvInputHardware(dump),
    cecDevices: parseCecDevices(dump),
    inputDump: dump.trim(),
    foregroundActivity: foreground,
    playTvVersion,
    tvAppIntents: sections.playtv_intents?.trim() || undefined,
  };
}

export function statusFromError(err: unknown): AdbStatusResult {
  const code: AdbErrorCode | undefined = err instanceof AdbError ? err.code : undefined;
  const message = (err as Error)?.message ?? String(err);
  switch (code) {
    case "rejected":
      return { status: "untrusted", message };
    case "refused":
      return { status: "off", message };
    case "unreachable":
      return { status: "unreachable", message };
    case "tls":
      return { status: "tls", message };
    default:
      return { status: "error", message };
  }
}

interface ReadOptions {
  host: string;
  key: AdbKey;
  timeoutMs?: number;
  shell?: (options: AdbShellOptions) => Promise<string>;
}

/** Checks whether the TV trusts Homey's key; never shows a question on the TV. */
export async function checkAdb(options: ReadOptions): Promise<AdbStatusResult> {
  const shell = options.shell ?? adbShell;
  try {
    await shell({ host: options.host, key: options.key, command: "echo ok", askToTrust: false, timeoutMs: options.timeoutMs ?? 5_000 });
    return { status: "trusted" };
  } catch (err) {
    return statusFromError(err);
  }
}

/** The ADB part of the diagnostic report; never shows a question on the TV. */
export async function readAdbSnapshot(options: ReadOptions): Promise<AdbSnapshot> {
  const shell = options.shell ?? adbShell;
  try {
    const output = await shell({
      host: options.host,
      key: options.key,
      command: ADB_REPORT_COMMAND,
      askToTrust: false,
      timeoutMs: options.timeoutMs ?? 10_000,
    });
    return { status: "trusted", ...parseAdbReport(output) };
  } catch (err) {
    return statusFromError(err);
  }
}
