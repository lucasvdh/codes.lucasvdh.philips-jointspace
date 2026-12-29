import { test } from "node:test";
import assert from "node:assert/strict";
import * as net from "node:net";
import Module from "node:module";
// Type-only: gets device.ts compiled without loading it before the stub is in place.
import type {} from "../drivers/philips-jointspace/device";
import { CastPower, isCastPortOpen } from "../drivers/philips-jointspace/cast-power";
import { NotFoundError, OfflineError } from "../drivers/philips-jointspace/errors";
import { StatePoller } from "../drivers/philips-jointspace/state-poller";
import { wakeUntilReachable } from "../drivers/philips-jointspace/wake";

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => (request === "homey" ? { Device: class {} } : load(request, ...rest));
const PhilipsTvDevice = require("../drivers/philips-jointspace/device");
loader._load = load;

function titan(open: boolean, seen = true) {
  const tv = { open, seen, now: 1_000_000, android: false, error: new NotFoundError("Endpoint not found") as Error };
  const power = new CastPower({
    getPowerState: async () => { throw tv.error; },
    isCastOpen: async () => tv.open,
    canUseCast: () => !tv.android,
    wasCastSeen: () => tv.seen,
    markCastSeen: () => { tv.seen = true; },
    now: () => tv.now,
  });
  return { tv, power, on: async () => (await power.read())?.powerstate ?? null };
}

test("a TV without powerstate is on while its Cast port is open", async () => {
  const { tv, on } = titan(true, false);
  assert.equal(await on(), "On");
  tv.open = false;
  assert.equal(await on(), "Standby");
});

test("a Cast port that was never open says nothing about the power state", async () => {
  const { on } = titan(false, false);
  assert.equal(await on(), null);
});

test("a TV with powerstate doesn't use the Cast port", async () => {
  const power = new CastPower({
    getPowerState: async () => ({ powerstate: "Standby" }),
    isCastOpen: async () => assert.fail("not needed"),
    canUseCast: () => true,
    wasCastSeen: () => true,
    markCastSeen: () => {},
  });
  assert.deepEqual(await power.read(), { powerstate: "Standby" });
  assert.equal(power.active, false);
});

test("Android TVs and other errors keep failing as before", async () => {
  const { tv, power } = titan(true);
  tv.android = true;
  await assert.rejects(power.read(), NotFoundError);
  tv.android = false;
  tv.error = new OfflineError("TV unreachable");
  await assert.rejects(power.read(), OfflineError);
  assert.equal(await power.probeAwake(100), null);
});

test("the state doesn't bounce while the Cast port catches up", async () => {
  const { tv, power, on } = titan(true);
  power.expect(false);
  assert.equal(await on(), "Standby");
  tv.now += 11_000;
  tv.open = false;
  assert.equal(await on(), "Standby");
  power.expect(true);
  tv.now += 25_000;
  assert.equal(await on(), "On");
  tv.now += 25_000;
  assert.equal(await on(), "Standby", "the TV never woke up");
});

test("turning on right after off still sends Wake-on-LAN", async () => {
  const { tv, power } = titan(true);
  await power.read();
  power.expect(false);
  power.expect(true);
  let wakes = 0;
  const result = await wakeUntilReachable({
    probe: () => power.probeAwake(100),
    powerOn: async () => assert.fail("the TV has no powerstate"),
    sendWake: async () => { wakes++; tv.open = wakes >= 3; },
    sleep: async () => { tv.now += 5_000; },
    isCancelled: () => false,
    attempts: 20,
    intervalMs: 0,
  });
  assert.equal(result.outcome, "woke");
  assert.ok(wakes >= 3);
});

test("the poll passes the Cast state on and skips an unknown one", async () => {
  const polled = async (state: { powerstate: string } | null) => {
    const states: unknown[] = [];
    const ok = async () => ({});
    const api = { getAudioData: ok, getAmbiHue: ok, getAmbilight: ok, getCurrentSource: ok, getContext: ok,
      getPowerState: async () => { throw new NotFoundError("Endpoint not found"); } };
    const noop = () => undefined;
    const listener = { handleAudioChange: noop, handleAmbiHueChange: noop, handleAmbilightChange: noop, handleActivityChange: noop,
      handleScreenStateChange: noop, handleCurrentSourceChange: noop, onPollFailure: noop,
      readPowerState: async () => state, handlePowerStateChange: (_source: unknown, value: unknown) => states.push(value) };
    const timers = { setTimeout: (cb: () => void, ms: number) => { if (ms <= 1_000) setImmediate(cb); return {} as NodeJS.Timeout; }, clearTimeout: noop };
    const poller = new StatePoller(api as never, listener as never, noop, timers, { notifyChangeSupported: false });
    await (poller as unknown as { pollOnce(): Promise<void> }).pollOnce();
    return states;
  };
  assert.deepEqual(await polled({ powerstate: "On" }), [{ powerstate: "On" }]);
  assert.deepEqual(await polled(null), []);
});

test("off sends the Standby key once, and not to a TV that is off", async () => {
  const { tv, power } = titan(true);
  const sent: string[] = [];
  const device = Object.create(PhilipsTvDevice.prototype);
  Object.assign(device, {
    castPower: power,
    wakeGeneration: 0,
    api: { sendKey: async (key: string) => { sent.push(key); }, setPowerState: async () => { sent.push("powerstate"); } },
    log: () => {},
    logToReport: () => {},
    getWakeMacs: () => [],
  });
  await power.read();
  await device.onCapabilityOnOffSet(false);
  await device.onCapabilityOnOffSet(false);
  assert.deepEqual(sent, ["Standby"]);
  tv.now += 60_000;
  tv.open = false;
  await device.onCapabilityOnOffSet(false);
  assert.deepEqual(sent, ["Standby"]);
});

test("isCastPortOpen tells an open port from a closed one", async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  assert.equal(await isCastPortOpen("127.0.0.1", port), true);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await isCastPortOpen("127.0.0.1", port), false);
});
