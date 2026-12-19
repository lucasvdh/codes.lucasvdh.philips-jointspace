import { JointspaceApi, LogFn } from "./jointspace-api";
import {
  AmbiHueState,
  AmbilightConfiguration,
  AudioData,
  CurrentActivity,
  CurrentSource,
  NotifyChangeState,
  PowerState,
  ScreenState,
  TvContext,
} from "./types";
import { OfflineError, ProtocolError } from "./errors";
import type { MenuCurrentResponse } from "./menu";

export type StateChangeSource = "notify" | "poll";

export interface StateChangeListener {
  handlePowerStateChange(source: StateChangeSource, state: PowerState): void;
  handleAudioChange(source: StateChangeSource, state: AudioData): void;
  handleAmbiHueChange(source: StateChangeSource, state: AmbiHueState): void;
  handleAmbilightChange(source: StateChangeSource, state: AmbilightConfiguration): void;
  handleActivityChange(source: StateChangeSource, state: CurrentActivity): void;
  handleScreenStateChange(source: StateChangeSource, state: ScreenState): void;
  handleCurrentSourceChange(source: StateChangeSource, state: CurrentSource): void;
  handleContextChange?(source: StateChangeSource, state: TvContext): void;
  // Settings menu nodes behind dynamic capabilities (picture style, Ambilight style); empty to skip.
  menuNodesToPoll?(): number[];
  handleMenuValues?(source: StateChangeSource, values: MenuCurrentResponse): void;
  onPollFailure(error: Error): void;
  onPollSuccess?(): void;
  // Optional hook called whenever notifyChange succeeds. Use it to assert
  // device availability - without it the device can sit on idle notify
  // long-polls between poll cycles with no signal back to Homey.
  onNotifyReachable?(): void;
  // Gate for runtime-optional capabilities: state-poller skips polling
  // endpoints whose corresponding capability isn't currently on the device
  // (probe-driven, see device.ts:applyCurrentSourceCapability). Return true
  // for capabilities not in the gate set (default-enabled).
  isCapabilityPresent?(capabilityId: string): boolean;
}

const DEFAULT_POLL_INTERVAL_MS = 10_000;
const POLL_REQUEST_SPACING_MS = 1_000;
const NOTIFY_RETRY_BACKOFF_MS = 60_000;
// A long-poll closed sooner than this without an answer is a fault, not "no changes".
const NOTIFY_MIN_IDLE_MS = 10_000;

interface NotifyHandler {
  (source: StateChangeSource, value: unknown): void;
}

export interface StatePollerOptions {
  notifyChangeSupported: boolean;
  // Interval between full poll cycles. Default 10s. Set higher on
  // firmwares where HTTPS load needs to stay low - polling still runs as
  // a sync fallback for state notifyChange may miss, just less often.
  pollIntervalMs?: number;
  // When true, every notify and poll cycle dumps the full payload value
  // per key. Off by default - only the concise summary line is logged.
  debug?: boolean;
}

export interface TimerHost {
  setTimeout(callback: () => void, ms: number): NodeJS.Timeout;
  clearTimeout(timer: NodeJS.Timeout): void;
}

export class StatePoller {
  private readonly notifyHandlers: Record<string, NotifyHandler>;
  private pollTimer?: NodeJS.Timeout;
  private notifyTimer?: NodeJS.Timeout;
  private lastState: NotifyChangeState = {};
  private stopped = false;
  private readonly notifyChangeSupported: boolean;
  private readonly pollIntervalMs: number;
  private readonly debug: boolean;
  private offlineLogged = false;

  constructor(
    private readonly api: JointspaceApi,
    private readonly listener: StateChangeListener,
    private readonly log: LogFn,
    private readonly timers: TimerHost,
    options: StatePollerOptions = { notifyChangeSupported: true },
  ) {
    this.notifyChangeSupported = options.notifyChangeSupported;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.debug = options.debug ?? false;
    this.notifyHandlers = {
      "powerstate": (s, v) => this.listener.handlePowerStateChange(s, v as PowerState),
      "audio/volume": (s, v) => this.listener.handleAudioChange(s, v as AudioData),
      "activities/current": (s, v) => this.listener.handleActivityChange(s, v as CurrentActivity),
      "huelamp/power": (s, v) => this.listener.handleAmbiHueChange(s, v as AmbiHueState),
      "ambilight/currentconfiguration": (s, v) => this.listener.handleAmbilightChange(s, v as AmbilightConfiguration),
      "screenstate": (s, v) => this.listener.handleScreenStateChange(s, v as ScreenState),
      "sources/current": (s, v) => this.listener.handleCurrentSourceChange(s, v as CurrentSource),
      "context": (s, v) => this.listener.handleContextChange?.(s, v as TvContext),
    };
  }

  start(): void {
    this.stopped = false;
    if (this.notifyChangeSupported) {
      void this.runNotifyLoop();
    } else {
      this.log("notifyChange not supported on this TV; relying on poll only");
    }
    this.log(`polling every ${this.pollIntervalMs}ms`);
    // Run the first poll immediately so we have authoritative state before
    // waiting on notifyChange to deliver it (which we've seen drop events).
    void this.pollOnce().finally(() => this.scheduleNextPoll(this.pollIntervalMs));
  }

  stop(): void {
    this.stopped = true;
    if (this.pollTimer) this.timers.clearTimeout(this.pollTimer);
    if (this.notifyTimer) this.timers.clearTimeout(this.notifyTimer);
  }

  private async runNotifyLoop(): Promise<void> {
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        const state = await this.api.notifyChange(this.lastState);
        if (this.stopped) return;
        this.noteReachable();
        if (state) {
          this.lastState = state;
          this.parseNotifyState(state);
          continue;
        }
        const seconds = Math.round((Date.now() - startedAt) / 1000);
        if (Date.now() - startedAt >= NOTIFY_MIN_IDLE_MS) {
          if (this.debug) this.log(`notifyChange: no changes, TV ended the long-poll after ${seconds}s; polling again`);
          continue;
        }
        this.log(`notifyChange: TV closed the connection after ${seconds}s without answering; retrying in ${NOTIFY_RETRY_BACKOFF_MS / 1000}s`);
        await this.delay(NOTIFY_RETRY_BACKOFF_MS);
      } catch (err) {
        if (err instanceof ProtocolError) {
          this.log(`notifyChange: ${err.message}; retrying in ${NOTIFY_RETRY_BACKOFF_MS / 1000}s`);
          await this.delay(NOTIFY_RETRY_BACKOFF_MS);
          continue;
        }
        if (err instanceof OfflineError) {
          this.noteUnreachable(err);
          await this.delay(NOTIFY_RETRY_BACKOFF_MS);
          continue;
        }
        // Unexpected error - log with detail, back off and retry.
        this.log("notifyChange failed", err);
        await this.delay(NOTIFY_RETRY_BACKOFF_MS);
      }
    }
  }

  private noteUnreachable(err: Error): void {
    if (this.offlineLogged) return;
    this.offlineLogged = true;
    this.log(`TV unreachable, polling continues in background: ${err.message}`);
  }

  private noteReachable(): void {
    this.listener.onNotifyReachable?.();
    if (!this.offlineLogged) return;
    this.offlineLogged = false;
    this.log("TV reachable again");
  }

  private parseNotifyState(state: NotifyChangeState): void {
    const allKeys = Object.keys(state);
    const handled: string[] = [];
    const unhandled: string[] = [];
    for (const key of allKeys) {
      if (state[key] === undefined || state[key] === null) continue;
      if (this.notifyHandlers[key]) {
        handled.push(key);
      } else {
        unhandled.push(key);
      }
    }
    this.log(`notifyChange returned: handled=[${handled.join(",")}] unhandled=[${unhandled.join(",")}]`);
    // Per-key value dump - lets us see *what* the TV is reporting, not just
    // that something was reported. Critical for diagnosing missing-update
    // bugs (e.g. ambilight changes that never come through notify). Behind
    // the debug flag because for normal operation the summary above is
    // enough; switching DEBUG=true in env.json surfaces the values.
    if (this.debug) {
      for (const path of handled) {
        this.log(`  notify[${path}] = ${this.summarise(state[path])}`);
      }
      for (const path of unhandled) {
        this.log(`  notify[${path}] (unhandled) = ${this.summarise(state[path])}`);
      }
    }
    for (const path of handled) {
      this.notifyHandlers[path]("notify", state[path]);
    }
  }

  private summarise(value: unknown): string {
    try {
      const json = JSON.stringify(value);
      return json.length > 200 ? `${json.slice(0, 200)}…` : json;
    } catch {
      return String(value);
    }
  }

  private scheduleNextPoll(delayMs: number): void {
    if (this.stopped) return;
    this.pollTimer = this.timers.setTimeout(() => {
      void this.pollOnce().finally(() => this.scheduleNextPoll(this.pollIntervalMs));
    }, delayMs);
  }

  private async pollOnce(): Promise<void> {
    if (this.stopped) return;

    const menuNodes = this.listener.menuNodesToPoll?.() ?? [];
    const steps: Array<{ name: string; run: () => Promise<unknown>; apply: (value: unknown) => void; gateCapability?: string }> = [
      { name: "audio/volume",                   run: () => this.api.getAudioData(),     apply: (v) => this.listener.handleAudioChange("poll", v as AudioData) },
      { name: "HueLamp/power",                  run: () => this.api.getAmbiHue(),       apply: (v) => this.listener.handleAmbiHueChange("poll", v as AmbiHueState), gateCapability: "ambihue_onoff" },
      { name: "ambilight/currentconfiguration", run: () => this.api.getAmbilight(),     apply: (v) => this.listener.handleAmbilightChange("poll", v as AmbilightConfiguration), gateCapability: "ambilight_onoff" },
      { name: "powerstate",                     run: () => this.api.getPowerState(),    apply: (v) => this.listener.handlePowerStateChange("poll", v as PowerState) },
      { name: "sources/current",                run: () => this.api.getCurrentSource(), apply: (v) => this.listener.handleCurrentSourceChange("poll", v as CurrentSource), gateCapability: "current_source" },
      { name: "context",                        run: () => this.api.getContext(),       apply: (v) => this.listener.handleContextChange?.("poll", v as TvContext), gateCapability: "watch_mode"    },
      // notifyChange only reports a screenstate that differs from the last one it saw, and a TV in standby keeps
      // saying "On". The device marks the screen off on standby itself, so without this poll it would stay off
      // after the TV comes back on.
      { name: "screenstate",                    run: () => this.api.getScreenState(),   apply: (v) => this.listener.handleScreenStateChange("poll", v as ScreenState), gateCapability: "screen_on" },
    ];
    if (menuNodes.length > 0) {
      steps.push({
        name: "menuitems/settings/current",
        run: () => this.api.getMenuCurrent(menuNodes),
        apply: (v) => this.listener.handleMenuValues?.("poll", v as MenuCurrentResponse),
      });
    }

    let anySucceeded = false;
    let transportError: Error | undefined;

    for (let i = 0; i < steps.length; i++) {
      if (this.stopped) return;
      const step = steps[i];
      if (step.gateCapability && this.listener.isCapabilityPresent?.(step.gateCapability) === false) {
        // Capability isn't on this device (probe said unsupported). Skip
        // the API call entirely - no useful state can land here.
        continue;
      }
      try {
        const value = await step.run();
        if (this.debug) this.log(`  poll[${step.name}] = ${this.summarise(value)}`);
        step.apply(value);
        anySucceeded = true;
      } catch (err) {
        if (err instanceof OfflineError) {
          // Connectivity error - bail; no point hammering an unreachable TV.
          transportError = err;
          break;
        }
        // NotFoundError / parse error / etc.: endpoint isn't available on
        // this firmware. Skip and continue with the remaining steps.
        this.log(`  poll[${step.name}] skipped: ${(err as Error).message}`);
      }
      if (i < steps.length - 1) await this.delay(POLL_REQUEST_SPACING_MS);
    }

    if (anySucceeded) {
      this.noteReachable();
      this.listener.onPollSuccess?.();
    }
    if (transportError) {
      this.noteUnreachable(transportError);
      this.listener.onPollFailure(transportError);
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.notifyTimer = this.timers.setTimeout(() => resolve(), ms);
    });
  }
}
