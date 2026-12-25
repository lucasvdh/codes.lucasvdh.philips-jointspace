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
export interface TvInputHardware {
  /** The hardware device id, as Android numbers it. */
  deviceId: number;
  type: number;
  kind: InputKind;
  hdmiPort?: number;
  /** The input id Android maps this hardware to, if any. */
  inputId?: string;
}

export interface CecDevice {
  name: string;
  /** The HDMI port it's on. */
  port?: number;
  logicalAddress?: string;
  physicalAddress?: string;
  deviceType?: number;
  vendorId?: number;
}

/** Lines of an indented "name:" block in a dumpsys dump. */
function dumpBlock(dump: string, name: string): string[] {
  const lines = dump.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().startsWith(`${name}:`));
  if (start < 0) return [];
  const indent = lines[start].search(/\S/);
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "") continue;
    if (line.search(/\S/) <= indent) break;
    block.push(line.trim());
  }
  return block;
}

/** The TV's input hardware, with the input id Android maps each one to. */
export function parseTvInputHardware(dump: string): TvInputHardware[] {
  const inputIds = new Map<number, string>();
  for (const line of dumpBlock(dump, "mHardwareInputIdMap")) {
    const match = /^(\d+): (\S+)$/.exec(line);
    if (match) inputIds.set(Number(match[1]), match[2]);
  }
  const hardware = new Map<number, TvInputHardware>();
  for (const match of dump.matchAll(/TvInputHardwareInfo \{id=(\d+), type=(\d+)([^}]*)\}/g)) {
    const deviceId = Number(match[1]);
    if (hardware.has(deviceId)) continue;
    const type = Number(match[2]);
    const port = /hdmi_port=(\d+)/.exec(match[3])?.[1];
    const entry: TvInputHardware = { deviceId, type, kind: HARDWARE_KINDS[type] ?? "other" };
    if (port !== undefined) entry.hdmiPort = Number(port);
    const inputId = inputIds.get(deviceId);
    if (inputId) entry.inputId = inputId;
    hardware.set(deviceId, entry);
  }
  return [...hardware.values()].sort((a, b) => a.deviceId - b.deviceId);
}

/** Devices the TV sees over HDMI-CEC, such as a SHIELD or a soundbar. */
export function parseCecDevices(dump: string): CecDevice[] {
  const devices: CecDevice[] = [];
  for (const line of dumpBlock(dump, "mHdmiDeviceList")) {
    const field = (name: string) => new RegExp(`${name}: (.*?)(?= \\w+: |$)`).exec(line)?.[1]?.trim();
    const name = field("display_name");
    if (name === undefined) continue;
    const device: CecDevice = { name };
    const port = field("port_id");
    if (port !== undefined && /^\d+$/.test(port)) device.port = Number(port);
    const logical = field("logical_address");
    if (logical) device.logicalAddress = logical;
    const physical = field("physical_address");
    if (physical) device.physicalAddress = physical;
    const deviceType = field("device_type");
    if (deviceType && /^\d+$/.test(deviceType)) device.deviceType = Number(deviceType);
    const vendor = field("vendor_id");
    if (vendor && /^\d+$/.test(vendor)) device.vendorId = Number(vendor);
    devices.push(device);
  }
  return devices;
}

/** The names of the CEC devices on each HDMI port, such as "SHIELD" or a soundbar. */
function cecNamesByPort(devices: CecDevice[]): Map<number, string[]> {
  const byPort = new Map<number, string[]>();
  for (const device of devices) {
    // Device type 0 is the TV itself.
    if (device.deviceType === 0 || !device.name.trim()) continue;
    // The first digit of the physical address is the port when port_id is missing: 0x1100 is HDMI 1.
    const fromAddress = /^0x([1-9])/i.exec(device.physicalAddress ?? "")?.[1];
    const port = device.port ?? (fromAddress ? Number(fromAddress) : undefined);
    if (port === undefined || port < 1) continue;
    const names = byPort.get(port) ?? [];
    if (!names.includes(device.name.trim())) names.push(device.name.trim());
    byPort.set(port, names);
  }
  return byPort;
}

const MAX_LABEL_LENGTH = 40;

function hdmiLabel(port: number, cecNames?: string[]): string {
  const base = `HDMI ${port}`;
  if (!cecNames?.length) return base;
  const label = `${base} (${cecNames.join(", ")})`;
  return label.length <= MAX_LABEL_LENGTH ? label : `${label.slice(0, MAX_LABEL_LENGTH - 2)}…)`;
}

export function parseTvInputDump(dump: string): TvInput[] {
  const ids = new Set<string>();
  for (const match of dump.matchAll(/TvInputInfo\{id=([^,\s}]+)/g)) ids.add(match[1]);

  // Android's own map from hardware to input id; the HW<n> suffix is only a fallback, it needn't be the device id.
  const hardware = parseTvInputHardware(dump);
  const byInputId = new Map(hardware.filter((h) => h.inputId).map((h) => [h.inputId as string, h]));
  const byDeviceId = new Map(hardware.map((h) => [h.deviceId, h]));
  const cecNames = cecNamesByPort(parseCecDevices(dump));

  const found: Array<Omit<TvInput, "label"> & { hw: number }> = [];
  for (const id of ids) {
    const hw = /\/HW(\d+)$/.exec(id)?.[1];
    if (hw === undefined) continue;
    const info = byInputId.get(id) ?? (byInputId.size === 0 ? byDeviceId.get(Number(hw)) : undefined);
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
    if (input.kind === "hdmi" && input.port !== undefined) label = hdmiLabel(input.port, cecNames.get(input.port));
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

/**
 * How an Android TV is asked to show an input. SELECTURI works on 2019-2021 TVs; 2023 Google TVs
 * ignore it (#105), so the others are there to find out what they take. JointSpace drops an
 * intent's data URI, so VIEW with a data URI only works over ADB.
 */
export const INPUT_METHODS = ["selecturi", "selecturi-plain", "view-extra", "adb"] as const;
export type InputMethod = (typeof INPUT_METHODS)[number];

export function isInputMethod(value: unknown): value is InputMethod {
  return typeof value === "string" && (INPUT_METHODS as readonly string[]).includes(value);
}

const PLAY_TV = { packageName: "org.droidtv.playtv", className: "org.droidtv.playtv.PlayTvActivity" };

/** The JointSpace intent for a method; "adb" doesn't go through JointSpace. */
export function inputIntent(inputId: string, method: Exclude<InputMethod, "adb">): ApplicationIntent {
  switch (method) {
    case "selecturi-plain":
      return { action: "org.droidtv.playtv.SELECTURI", component: PLAY_TV, extras: { uri: `content://android.media.tv/passthrough/${inputId}` } };
    case "view-extra":
      return { action: "android.intent.action.VIEW", component: PLAY_TV, extras: { uri: passthroughUri(inputId) } };
    default:
      return selectInputIntent(inputId);
  }
}

export function selectInputIntent(inputId: string): ApplicationIntent {
  return {
    action: "org.droidtv.playtv.SELECTURI",
    component: { packageName: "org.droidtv.playtv", className: "org.droidtv.playtv.PlayTvActivity" },
    extras: { uri: passthroughUri(inputId) },
  };
}

/** An input as a value of the tv_input capability. */
export interface InputChoice {
  value: string;
  /** What selectInput takes: an Android input id or a /sources id. */
  id: string;
  label: string;
  kind?: InputKind;
}

/** HDMI values follow the port, so they survive a scan that changes the input ids. */
export function inputChoices(inputs: Array<Pick<TvInput, "id" | "label"> & Partial<TvInput>>): InputChoice[] {
  const used = new Set<string>();
  return inputs.map(({ id, label, kind, port }) => {
    const base = kind === "hdmi" && port ? `hdmi_${port}` : id.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    let value = base;
    for (let n = 2; used.has(value); n++) value = `${base}_${n}`;
    used.add(value);
    return kind ? { value, id, label, kind } : { value, id, label };
  });
}

/** Whether the TV can still be on this input, given what it reports about what it shows. */
export function inputFitsWatchMode(kind: InputKind | undefined, mode: WatchMode): boolean {
  return mode === (kind === "tuner" ? "tv" : "external");
}
