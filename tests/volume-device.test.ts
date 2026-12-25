import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
// Type-only: gets device.ts compiled without loading it before the stub is in place.
import type {} from "../drivers/philips-jointspace/device";

// The Homey SDK only exists on a Homey, so the device gets a stub to extend.
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => (request === "homey" ? { Device: class {} } : load(request, ...rest));
const PhilipsTvDevice = require("../drivers/philips-jointspace/device");
loader._load = load;

function deviceWith(value: number | null, options: Record<string, number>, settings: Record<string, unknown> = { volumeMin: 0, volumeMax: 60, volumePercentage: true }) {
  const device = Object.create(PhilipsTvDevice.prototype);
  const values: Record<string, unknown> = { volume_set: value, volume_mute: false, onoff: true };
  Object.assign(device, {
    deviceSettings: settings,
    options,
    values,
    log: () => {},
    error: (err: unknown) => assert.fail(String(err)),
    store: {} as Record<string, unknown>,
    getStoreValue: (id: string) => device.store[id],
    setStoreValue: async (id: string, next: unknown) => { device.store[id] = next; },
    setSettings: async (next: Record<string, unknown>) => { device.savedSettings = next; },
    getCapabilityOptions: () => device.options,
    setCapabilityOptions: async (_id: string, next: Record<string, number>) => { device.options = next; },
    getCapabilityValue: (id: string) => values[id],
    setCapabilityValue: async (id: string, next: unknown) => { values[id] = next; },
  });
  return device;
}

async function init(device: any) {
  await device.keepVolumeScale();
  await device.applyVolumeOptions();
}

test("a TV paired before the percentage scale keeps its own scale", async () => {
  const device = deviceWith(1, { min: 0, max: 60, step: 1 });
  await init(device);
  assert.deepEqual(device.savedSettings, { volumePercentage: false });
  assert.deepEqual(device.options, { min: 0, max: 60, step: 1 });
  assert.equal(device.values.volume_set, 1);
  device.handleAudioChange("poll", { muted: false, current: 45 });
  assert.equal(device.values.volume_set, 45);
});

test("a newly paired TV uses percentages, also after a restart", async () => {
  const device = deviceWith(null, {});
  await init(device);
  await init(device);
  assert.equal(device.savedSettings, undefined);
  assert.deepEqual(device.options, { min: 0, max: 1 });
  device.handleAudioChange("poll", { muted: false, current: 45 });
  assert.equal(device.values.volume_set, 0.75);
});

test("switching the scale keeps the TV volume and survives a restart", async () => {
  const own = { volumeMin: 0, volumeMax: 60, volumePercentage: false };
  const percentage = { ...own, volumePercentage: true };
  const device = deviceWith(1, { min: 0, max: 60, step: 1 }, own);
  await init(device);
  await device.onSettings({ oldSettings: own, newSettings: percentage, changedKeys: ["volumePercentage"] });
  assert.equal(device.values.volume_set, 0.02);
  device.savedSettings = undefined;
  await init(device);
  assert.equal(device.savedSettings, undefined);
  assert.deepEqual(device.options, { min: 0, max: 1 });
  await device.onSettings({ oldSettings: percentage, newSettings: own, changedKeys: ["volumePercentage"] });
  assert.equal(device.values.volume_set, 1);
  assert.deepEqual(device.options, { min: 0, max: 60, step: 1 });
});
