import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
// Type-only: gets device.ts compiled without loading it before the stub is in place.
import type {} from "../drivers/philips-jointspace/device";

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => (request === "homey" ? { Device: class {} } : load(request, ...rest));
const PhilipsTvDevice = require("../drivers/philips-jointspace/device");
loader._load = load;

const SCANNED = {
  origin: "scan",
  inputs: [
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW5", kind: "hdmi", port: 1, label: "HDMI 1 (SHIELD)" },
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW6", kind: "hdmi", port: 2, label: "HDMI 2" },
    { id: "com.mediatek.tvinput/.tuner.TunerInputService/HW0", kind: "tuner", label: "TV" },
  ],
};
const TUNER = "com_mediatek_tvinput_tuner_tunerinputservice_hw0";

function deviceWith(store: Record<string, unknown>) {
  const device = Object.create(PhilipsTvDevice.prototype);
  const values: Record<string, unknown> = { onoff: true, current_application: null };
  const capabilities = new Set(["onoff", "current_source", "watch_mode"]);
  Object.assign(device, {
    store,
    values,
    capabilities,
    options: {} as Record<string, { values: Array<{ id: string; title: { en: string } }> }>,
    listeners: {} as Record<string, (value: unknown) => Promise<void>>,
    sent: [] as string[],
    inputSwitchedAt: 0,
    deviceSettings: {},
    registeredListeners: new Set<string>(),
    api: {
      launchActivity: async (intent: { extras: { uri: string } }) => { device.sent.push(intent.extras.uri); },
      setSource: async (id: string) => { device.sent.push(id); },
      getSources: async () => ({ hdmi1: { name: "HDMI 1" }, tv: { name: "Watch TV" } }),
    },
    homey: { __: (key: string) => key },
    log: () => {},
    logToReport: () => {},
    error: (...args: unknown[]) => assert.fail(args.map(String).join(" ")),
    driverApi: () => ({ triggerWatchModeChangedTrigger: async () => {}, triggerCurrentSourceChangedTrigger: async () => {} }),
    getStoreValue: (id: string) => device.store[id] ?? null,
    setStoreValue: async (id: string, next: unknown) => { device.store[id] = next; },
    hasCapability: (id: string) => capabilities.has(id),
    addCapability: async (id: string) => { capabilities.add(id); values[id] = null; },
    removeCapability: async (id: string) => { capabilities.delete(id); },
    registerCapabilityListener: (id: string, listener: (value: unknown) => Promise<void>) => { device.listeners[id] = listener; },
    setCapabilityOptions: async (id: string, next: never) => { device.options[id] = next; },
    getCapabilityValue: (id: string) => values[id] ?? null,
    setCapabilityValue: async (id: string, next: unknown) => { values[id] = next; },
  });
  return device;
}

const titles = (device: any) => device.options.tv_input.values.map((v: any) => v.title.en);
const android = (extra = {}) => deviceWith({ osType: "MSAF_2018_O", softwareVersion: "TPM171E_R.107", currentSourceSupported: false, ...extra });
const context = (device: any, level1: string) => device.handleContextChange("poll", { level1 });

test("an Android TV offers HDMI 1-4, and its own inputs once scanned", async () => {
  const device = android();
  await device.applyTvInputCapability();
  assert.deepEqual(titles(device), ["HDMI 1", "HDMI 2", "HDMI 3", "HDMI 4"]);
  await device.setInputList(SCANNED);
  assert.deepEqual(titles(device), ["HDMI 1 (SHIELD)", "HDMI 2", "TV"]);
});

test("choosing an input switches the TV and stays selected while it switches", async () => {
  const device = android({ inputs: SCANNED });
  await device.applyTvInputCapability();
  await device.listeners.tv_input("hdmi_2");
  assert.match(device.sent[0], /HW6$/);
  assert.equal(device.values.tv_input, "hdmi_2");
  context(device, "NA");
  assert.equal(device.values.tv_input, "hdmi_2");
});

test("the Flow cards update the chosen input too", async () => {
  const device = android({ inputs: SCANNED });
  await device.applyTvInputCapability();
  await device.selectInput({ id: SCANNED.inputs[1].id, label: "HDMI 2" });
  assert.equal(device.values.tv_input, "hdmi_2");
  await device.selectSource("HDMI 1");
  assert.equal(device.values.tv_input, "hdmi_1");
});

test("the input follows what the TV reports it's showing", async () => {
  const device = android({ inputs: SCANNED });
  await device.applyTvInputCapability();
  device.values.tv_input = "hdmi_1";
  context(device, "WatchExtension");
  assert.equal(device.values.tv_input, "hdmi_1");
  context(device, "WatchTv");
  assert.equal(device.values.tv_input, TUNER);
  context(device, "NA");
  assert.equal(device.values.tv_input, null);
});

test("switching off, or losing the input in a new scan, clears it", async () => {
  const device = android({ inputs: SCANNED });
  await device.applyTvInputCapability();
  device.values.tv_input = "hdmi_2";
  await device.setInputList({ ...SCANNED, inputs: [SCANNED.inputs[0]] });
  assert.equal(device.values.tv_input, null);
  device.values.tv_input = "hdmi_1";
  device.handlePowerStateChange("poll", { powerstate: "Standby" });
  assert.equal(device.values.tv_input, null);
});

test("other TVs offer their own sources and follow the reported one", async () => {
  const device = deviceWith({ osType: "Linux", currentSourceSupported: true });
  await device.readSourceChoices();
  await device.applyTvInputCapability();
  assert.deepEqual(titles(device), ["HDMI 1", "Watch TV"]);
  await device.listeners.tv_input("hdmi1");
  assert.deepEqual(device.sent, ["hdmi1"]);
  device.handleCurrentSourceChange("poll", { id: "tv" });
  assert.equal(device.values.tv_input, "tv");
});

test("a TV without sources gets no input list", async () => {
  const device = deviceWith({ osType: "Linux", currentSourceSupported: false });
  await device.applyTvInputCapability();
  assert.equal(device.capabilities.has("tv_input"), false);
});
