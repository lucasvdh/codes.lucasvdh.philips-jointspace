// Kept free of Homey imports so it can be unit-tested.
import type { ApplicationIntent, TvContext } from "./types";

/**
 * Android Philips TVs have no /sources endpoint. PlayTv switches inputs on an
 * org.droidtv.playtv.SELECTURI intent with the input's passthrough URI, but
 * JointSpace can't list the inputs: the ids come from an ADB scan of the TV, or
 * are derived from its chassis for HDMI 1-4.
 */
export type InputKind =
  | "hdmi"
  | "tuner"
  | "component"
  | "composite"
  | "svideo"
  | "scart"
  | "vga"
  | "dvi"
  | "displayport"
  | "other";

export interface TvInput {
  id: string;
  kind: InputKind;
  /** HDMI port number, for kind "hdmi". */
  port?: number;
  label: string;
}

export interface InputList {
  /** default: derived from the chassis; scan: read over ADB; manual: edited on the settings page. */
  origin: "default" | "scan" | "manual";
  inputs: TvInput[];
  updatedAt?: string;
}

export type HdmiInputScheme = "tvinput" | "tis";

export const HDMI_PORTS = [1, 2, 3, 4] as const;

/**
 * TPM171E (2017) up to at least TPM191E: com.mediatek.tvinput, HDMI n = HWn+4.
 * TPM231WW (2023): com.mediatek.tis, HDMI n = HWn+1 (OLED818 report; HW5-8 leaves
 * 85PUS8808 and 77OLED808 on "Other"). TPM21x/TPM22x are unconfirmed.
 */
export function hdmiInputScheme(softwareVersion: string | null): HdmiInputScheme {
  const year = /^TPM(\d{2})/.exec(softwareVersion ?? "")?.[1];
  return year !== undefined && Number(year) >= 23 ? "tis" : "tvinput";
}

export function defaultHdmiInputId(port: number, scheme: HdmiInputScheme): string {
  return scheme === "tis"
    ? `com.mediatek.tis/.HdmiInputService/HW${port + 1}`
    : `com.mediatek.tvinput/.hdmi.HDMIInputService/HW${port + 4}`;
}

export function defaultInputs(scheme: HdmiInputScheme): TvInput[] {
  return HDMI_PORTS.map((port) => ({ id: defaultHdmiInputId(port, scheme), kind: "hdmi", port, label: `HDMI ${port}` }));
}

/** The stored list when it has inputs, otherwise HDMI 1-4 for the chassis. */
export function effectiveInputs(stored: InputList | null | undefined, scheme: HdmiInputScheme): InputList {
  if (stored && Array.isArray(stored.inputs) && stored.inputs.length > 0) return stored;
  return { origin: "default", inputs: defaultInputs(scheme) };
}

/** "HDMI 2" -> 2; anything else -> null. */
export function hdmiPortFromLabel(label: string): number | null {
  const port = Number(/^hdmi\s*(\d)$/i.exec(label.trim())?.[1]);
  return (HDMI_PORTS as readonly number[]).includes(port) ? port : null;
}

// android.media.tv.TvInputHardwareInfo.TV_INPUT_TYPE_*
const HARDWARE_KINDS: Record<number, InputKind> = {
  1: "other",
  2: "tuner",
  3: "composite",
  4: "svideo",
  5: "scart",
  6: "component",
  7: "vga",
  8: "dvi",
  9: "hdmi",
  10: "displayport",
};

const KIND_ORDER: InputKind[] = ["hdmi", "tuner", "component", "composite", "svideo", "scart", "vga", "dvi", "displayport", "other"];

const KIND_LABELS: Record<InputKind, string> = {
  hdmi: "HDMI",
  tuner: "TV",
  component: "Component",
  composite: "Composite",
  svideo: "S-Video",
  scart: "SCART",
  vga: "VGA",
  dvi: "DVI",
  displayport: "DisplayPort",
  other: "Input",
};

function kindFromServiceName(id: string): InputKind {
  const service = id.toLowerCase();
  if (service.includes("hdmi")) return "hdmi";
  if (service.includes("tuner") || service.includes("dtv") || service.includes("atv")) return "tuner";
  if (service.includes("component")) return "component";
  if (service.includes("composite") || service.includes("/.av.") || service.includes("cvbs")) return "composite";
  if (service.includes("svideo")) return "svideo";
  if (service.includes("scart")) return "scart";
  if (service.includes("vga")) return "vga";
  if (service.includes("dvi")) return "dvi";
  return "other";
}

/**
 * Reads the selectable hardware inputs from `dumpsys tv_input`. Only inputs
 * whose id ends in /HW<n> count: CEC device inputs (…/HDMI11000B) leave PlayTv
 * on "Other" without switching, and app inputs aren't inputs. TvInputHardwareInfo
 * id n gives the type and HDMI port of …/HW<n>.
 */
export function parseTvInputDump(dump: string): TvInput[] {
  const ids = new Set<string>();
  for (const match of dump.matchAll(/TvInputInfo\{id=([^,\s}]+)/g)) ids.add(match[1]);

  const hardware = new Map<number, { type: number; hdmiPort?: number }>();
  for (const match of dump.matchAll(/TvInputHardwareInfo \{id=(\d+), type=(\d+)([^}]*)\}/g)) {
    const id = Number(match[1]);
    if (hardware.has(id)) continue;
    const port = /hdmi_port=(\d+)/.exec(match[3])?.[1];
    hardware.set(id, { type: Number(match[2]), hdmiPort: port === undefined ? undefined : Number(port) });
  }

  const found: Array<Omit<TvInput, "label"> & { hw: number }> = [];
  for (const id of ids) {
    const hw = /\/HW(\d+)$/.exec(id)?.[1];
    if (hw === undefined) continue;
    const info = hardware.get(Number(hw));
    const kind = (info && HARDWARE_KINDS[info.type]) ?? kindFromServiceName(id);
    const input: Omit<TvInput, "label"> & { hw: number } = { id, kind, hw: Number(hw) };
    if (kind === "hdmi" && info?.hdmiPort !== undefined && info.hdmiPort > 0) input.port = info.hdmiPort;
    found.push(input);
  }

  found.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      (a.port ?? Number.MAX_SAFE_INTEGER) - (b.port ?? Number.MAX_SAFE_INTEGER) ||
      a.hw - b.hw,
  );

  const counts = new Map<InputKind, number>();
  for (const input of found) counts.set(input.kind, (counts.get(input.kind) ?? 0) + 1);
  const seen = new Map<InputKind, number>();
  return found.map(({ hw, ...input }) => {
    const n = (seen.get(input.kind) ?? 0) + 1;
    seen.set(input.kind, n);
    let label: string;
    if (input.kind === "hdmi" && input.port !== undefined) label = `HDMI ${input.port}`;
    else if (input.kind === "hdmi") label = `HDMI (HW${hw})`;
    else label = (counts.get(input.kind) ?? 0) > 1 && n > 1 ? `${KIND_LABELS[input.kind]} ${n}` : KIND_LABELS[input.kind];
    return { ...input, label };
  });
}

/** Rejects ids that aren't a hardware input; the settings page sends user-edited lists. */
export function sanitizeInputs(value: unknown): TvInput[] {
  if (!Array.isArray(value)) throw new Error("inputs must be a list");
  const kinds = new Set<string>(KIND_ORDER);
  const ids = new Set<string>();
  return value.map((raw, i) => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const id = String(entry.id ?? "").trim();
    const label = String(entry.label ?? "").trim();
    if (!/^[\w.]+\/[\w.$]+\/HW\d+$/.test(id)) throw new Error(`Input ${i + 1}: "${id}" is not an input id like com.mediatek.tvinput/.hdmi.HDMIInputService/HW5`);
    if (ids.has(id)) throw new Error(`Input ${i + 1}: ${id} is listed twice`);
    ids.add(id);
    if (!label) throw new Error(`Input ${i + 1}: the name is empty`);
    const kind = kinds.has(String(entry.kind)) ? (entry.kind as InputKind) : kindFromServiceName(id);
    const port = Number(entry.port);
    const input: TvInput = { id, kind, label: label.slice(0, 40) };
    if (kind === "hdmi" && Number.isInteger(port) && port > 0) input.port = port;
    return input;
  });
}

export type WatchMode = "tv" | "external" | "app";

/** /context level1: WatchTv on the tuner, WatchExtension on an external input, NA in apps and the launcher. */
export function watchMode(context: TvContext | null | undefined): WatchMode | null {
  const level1 = context?.level1;
  if (typeof level1 !== "string") return null;
  if (level1 === "WatchExtension") return "external";
  if (level1.startsWith("Watch")) return "tv";
  return "app";
}

export function passthroughUri(inputId: string): string {
  return `content://android.media.tv/passthrough/${encodeURIComponent(inputId)}`;
}

export function selectInputIntent(inputId: string): ApplicationIntent {
  return {
    action: "org.droidtv.playtv.SELECTURI",
    component: { packageName: "org.droidtv.playtv", className: "org.droidtv.playtv.PlayTvActivity" },
    extras: { uri: passthroughUri(inputId) },
  };
}
