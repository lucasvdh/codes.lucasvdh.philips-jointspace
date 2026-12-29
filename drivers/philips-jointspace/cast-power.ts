import * as net from "node:net";

import { NotFoundError } from "./errors";
import type { PowerState } from "./types";

const CAST_PORT = 8009;
const CAST_TIMEOUT_MS = 2_000;
// Cast comes up 15-30s after Wake-on-LAN and goes down about 11s after standby.
const ON_GRACE_MS = 45_000;
const OFF_GRACE_MS = 20_000;

export function isCastPortOpen(host: string, port = CAST_PORT, timeoutMs = CAST_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export interface CastPowerDeps {
  getPowerState(timeoutMs?: number): Promise<PowerState>;
  isCastOpen(): Promise<boolean>;
  /** Whether this TV may be judged by its Cast port when it has no powerstate. */
  canUseCast(): boolean;
  wasCastSeen(): boolean;
  markCastSeen(): void;
  now?(): number;
}

/**
 * Titan OS TVs answer 404 on powerstate and keep answering the API in standby.
 * Their Cast port is only open while the TV is on. Some TVs never open it, so a
 * closed port only means "off" once it has been seen open.
 */
export class CastPower {
  /** True when the last read had to fall back to the Cast port. */
  active = false;
  private expected: { on: boolean; until: number } | null = null;
  private closingUntil = 0;

  constructor(private readonly deps: CastPowerDeps) {}

  /** The TV's power state, or null when it can't be determined. */
  async read(): Promise<PowerState | null> {
    const state = await this.powerState();
    if (state) return state;
    const measured = await this.measure();
    if (this.expected) {
      if (measured !== this.expected.on && this.now() < this.expected.until) return toState(this.expected.on);
      this.expected = null;
    }
    return measured === null ? null : toState(measured);
  }

  /** For the wake loop: null means the TV still needs waking. */
  async probeAwake(timeoutMs: number): Promise<string | null> {
    try {
      const state = await this.powerState(timeoutMs);
      if (state) return state.powerstate ?? "";
      return (await this.measure()) ? "On" : null;
    } catch {
      return null;
    }
  }

  /** Report a sent command as the state until the Cast port has caught up. */
  expect(on: boolean): void {
    const now = this.now();
    if (!on) this.closingUntil = now + OFF_GRACE_MS;
    this.expected = { on, until: now + (on ? ON_GRACE_MS : OFF_GRACE_MS) };
  }

  private async powerState(timeoutMs?: number): Promise<PowerState | null> {
    try {
      const state = await this.deps.getPowerState(timeoutMs);
      this.active = false;
      return state;
    } catch (err) {
      if (!(err instanceof NotFoundError) || !this.deps.canUseCast()) throw err;
      this.active = true;
      return null;
    }
  }

  private async measure(): Promise<boolean | null> {
    if (await this.deps.isCastOpen()) {
      if (!this.deps.wasCastSeen()) this.deps.markCastSeen();
      // Still open right after standby: that says nothing about being on.
      return this.now() < this.closingUntil ? null : true;
    }
    this.closingUntil = 0;
    return this.deps.wasCastSeen() ? false : null;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

function toState(on: boolean): PowerState {
  return { powerstate: on ? "On" : "Standby" };
}
