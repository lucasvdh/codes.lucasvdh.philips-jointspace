import { test, mock } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
// Type-only: gets device.ts compiled without loading it before the stub is in place.
import type {} from "../drivers/philips-jointspace/device";

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => (request === "homey" ? { Device: class {} } : load(request, ...rest));
const PhilipsTvDevice = require("../drivers/philips-jointspace/device");
loader._load = load;

function deviceWith({ osType = "MSAF_2019_P", adb = "trusted", screenstate = "On" } = {}) {
  const device = Object.create(PhilipsTvDevice.prototype);
  const values: Record<string, unknown> = { onoff: true, screen_on: true, playback_state: "playing", speaker_playing: true };
  const capabilities = new Set(Object.keys(values));
  const watcher = { isRunning: true, isReporting: true, hasReported: true, stop: () => { watcher.isRunning = false; } };
  Object.assign(device, {
    values,
    capabilities,
    watcher,
    playbackWatcher: watcher,
    playbackTriggers: [] as string[],
    screenReads: 0,
    sentKeys: [] as string[],
    registeredListeners: new Set<string>(),
    listeners: {} as Record<string, (value: unknown) => Promise<void>>,
    registerCapabilityListener: (id: string, listener: (value: unknown) => Promise<void>) => { device.listeners[id] = listener; },
    checkedHosts: [] as string[],
    consecutivePollFailures: 0,
    deviceSettings: { ipAddress: "192.0.2.10", adbPlayback: true },
    api: { sendKey: async (key: string) => { device.sentKeys.push(key); }, getScreenState: async () => { device.screenReads++; return { screenstate }; } },
    homey: { __: (key: string) => key, setTimeout, clearTimeout },
    log: () => {},
    logToReport: () => {},
    error: (...args: unknown[]) => assert.fail(args.map(String).join(" ")),
    setWarning: async () => {},
    refreshSystemMetadata: async () => {},
    checkAdbTrust: async (host: string) => { device.checkedHosts.push(host); return { status: adb }; },
    driverApi: () => ({
      triggerScreenChangedTrigger: async () => {},
      triggerPlaybackStateChangedTrigger: async (_: unknown, __: unknown, { state }: { state: string }) => { device.playbackTriggers.push(state); },
    }),
    getStoreValue: (id: string) => (id === "osType" ? osType : null),
    hasCapability: (id: string) => capabilities.has(id),
    addCapability: async (id: string) => { capabilities.add(id); },
    removeCapability: async (id: string) => { capabilities.delete(id); },
    getCapabilityValue: (id: string) => values[id] ?? null,
    setCapabilityValue: async (id: string, next: unknown) => { values[id] = next; },
  });
  return device;
}

const failPoll = (device: any) => device.onPollFailure(new Error("timeout"));
const turnOn = (device: any) => device.onSettings({
  oldSettings: { adbPlayback: false },
  newSettings: { ipAddress: "192.0.2.20", adbPlayback: true },
  changedKeys: ["adbPlayback", "ipAddress"],
});

test("failed API requests don't report stopped while ADB keeps reporting", () => {
  const device = deviceWith();
  for (let i = 0; i < 4; i++) failPoll(device);
  assert.equal(device.values.playback_state, "playing");
  assert.equal(device.watcher.isRunning, true);
  assert.deepEqual(device.playbackTriggers, []);
});

test("one failed request while ADB reconnects doesn't report stopped either", () => {
  const device = deviceWith();
  device.watcher.isReporting = false;
  failPoll(device);
  assert.equal(device.values.playback_state, "playing");
});

test("a TV that is silent on both the API and ADB is stopped", () => {
  const device = deviceWith();
  device.watcher.isReporting = false;
  failPoll(device);
  failPoll(device);
  assert.equal(device.values.playback_state, "stopped");
  assert.equal(device.watcher.isRunning, false);
  assert.deepEqual(device.playbackTriggers, ["stopped"]);
});

test("ADB that never worked doesn't report stopped when requests fail", () => {
  const device = deviceWith();
  Object.assign(device.watcher, { isReporting: false, hasReported: false });
  device.values.playback_state = null;
  failPoll(device);
  failPoll(device);
  assert.deepEqual(device.playbackTriggers, []);
});

test("a state from before the app restarted doesn't survive a TV that turned off meanwhile", () => {
  const standby = deviceWith();
  standby.playbackWatcher = undefined;
  standby.values.onoff = false;
  standby.updatePlaybackWatcher();
  assert.equal(standby.values.playback_state, "playing", "unknown power state");
  standby.handlePowerStateChange("poll", { powerstate: "Standby" });
  assert.equal(standby.values.playback_state, "stopped");
  const unreachable = deviceWith();
  unreachable.playbackWatcher = undefined;
  failPoll(unreachable);
  failPoll(unreachable);
  assert.equal(unreachable.values.playback_state, "stopped");
});

test("standby stops the watcher, also when a failed poll marked the TV off first", () => {
  const device = deviceWith();
  failPoll(device);
  assert.equal(device.values.onoff, false);
  device.handlePowerStateChange("poll", { powerstate: "Standby" });
  assert.equal(device.values.playback_state, "stopped");
  assert.equal(device.values.screen_on, false);
  assert.equal(device.watcher.isRunning, false);
});

for (const [adb, key] of [
  ["untrusted", "error.playback_adb_untrusted"],
  ["off", "error.playback_adb_off"],
  ["unreachable", "error.playback_adb_unreachable"],
  ["tls", "error.playback_adb_tls"],
  ["error", "error.playback_adb_unreachable"],
]) {
  test(`turning playback on with ADB ${adb} fails and changes nothing`, async () => {
    const device = deviceWith({ adb });
    const before = device.deviceSettings;
    await assert.rejects(turnOn(device), { message: key });
    assert.equal(device.deviceSettings, before);
    assert.deepEqual(device.checkedHosts, ["192.0.2.20"]);
  });
}

test("turning playback on for a TV without Android fails without trying ADB", async () => {
  const device = deviceWith({ osType: "Linux" });
  await assert.rejects(turnOn(device), { message: "error.playback_android_only" });
  assert.deepEqual(device.checkedHosts, []);
});

test("the screen state is read after power-on until the screen is on, not on every poll", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    const run = async (screenstate: string) => {
      const device = deviceWith({ screenstate });
      device.updatePlaybackWatcher = () => {};
      device.handlePowerStateChange("poll", { powerstate: "Standby" });
      device.handlePowerStateChange("poll", { powerstate: "On" });
      for (const ms of [3_000, 10_000, 30_000, 60_000]) {
        mock.timers.tick(ms);
        await flush();
      }
      return device;
    };
    const on = await run("On");
    assert.equal(on.values.screen_on, true);
    assert.equal(on.screenReads, 1);
    const off = await run("Off");
    assert.equal(off.values.screen_on, false);
    assert.equal(off.screenReads, 3);
  } finally {
    mock.timers.reset();
  }
});

test("the play button follows the playback state", () => {
  const device = deviceWith();
  for (const [state, playing] of [["paused", false], ["playing", true], ["stopped", false], [null, null]]) {
    device.setPlaybackState(state, null);
    assert.equal(device.values.speaker_playing, playing);
  }
});

test("the play button comes and goes with the setting and starts in the current state", async () => {
  const device = deviceWith();
  device.capabilities.delete("speaker_playing");
  device.values.speaker_playing = null;
  await device.applyPlaybackCapability();
  assert.equal(device.values.speaker_playing, true);
  assert.ok(device.listeners.speaker_playing);
  device.deviceSettings.adbPlayback = false;
  await device.applyPlaybackCapability();
  assert.equal(device.capabilities.has("speaker_playing"), false);
  assert.equal(device.capabilities.has("playback_state"), false);
});

test("the play button sends the key, and goes back when the TV ignores it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const device = deviceWith();
    await device.applyPlaybackCapability();
    await device.listeners.speaker_playing(false);
    device.values.speaker_playing = false;
    await device.listeners.speaker_playing(true);
    device.values.speaker_playing = true;
    assert.deepEqual(device.sentKeys, ["Pause", "Play"]);
    device.values.playback_state = "stopped";
    mock.timers.tick(6_000);
    assert.equal(device.values.speaker_playing, false);
  } finally {
    mock.timers.reset();
  }
});

test("restarting the app keeps the play button", async () => {
  const device = deviceWith();
  device.removeCapability = async (id: string) => assert.fail(`removed ${id}`);
  await device.migrateCapabilities();
  await device.applyPlaybackCapability();
  assert.ok(device.capabilities.has("speaker_playing"));
});

for (const [name, osType, adbPlayback] of [
  ["an Android TV with the setting off", "MSAF_2019_P", false],
  ["an Android TV that never had the setting", "MSAF_2019_P", undefined],
  ["another TV, even with the setting on", "Linux", true],
] as const) {
  test(`${name} has no play button, and loses one left from an old version`, async () => {
    const device = deviceWith({ osType });
    device.deviceSettings.adbPlayback = adbPlayback;
    await device.applyPlaybackCapability();
    assert.equal(device.capabilities.has("speaker_playing"), false);
    await device.applyPlaybackCapability();
    assert.equal(device.capabilities.has("speaker_playing"), false);
  });
}
