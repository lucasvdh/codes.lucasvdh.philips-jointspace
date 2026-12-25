"use strict";

import Homey from "homey";

import { JointspaceApi } from "./jointspace-api";
import { StatePoller, StateChangeListener, StateChangeSource } from "./state-poller";
import { AmbilightConfigurations, ambilightModeFromConfiguration, AmbilightModeKey } from "./enums";
import { decryptSystemField, extractCanonicalId, extractSystemMetadata, featureCapabilities, isUnstableCanonicalId, extractTransportConfig, osHasAmbilightModeQuirk, osPollIntervalMs, osRequiresHttpsForAuthenticatedEndpoints, osSupportsGoogleAssistant } from "./quirks";
import {
  defaultHdmiInputId,
  effectiveInputs,
  hdmiInputScheme,
  hdmiPortFromLabel,
  InputChoice,
  inputChoices,
  inputFitsWatchMode,
  InputList,
  inputIntent,
  InputMethod,
  isInputMethod,
  TvInput,
  watchMode,
  WatchMode,
} from "./tv-inputs";
import {
  AmbiHueState,
  AmbilightConfiguration,
  Application,
  ApplicationIntent,
  AudioData,
  CurrentActivity,
  CurrentSource,
  TvContext,
  JointspaceConfig,
  JointspaceCredentials,
  PowerState,
  ScreenState,
} from "./types";
import { ForbiddenError, NotFoundError } from "./errors";
import { activityLog, commandScope, deviceScope } from "./activity-log";
import { mergeMacs, resolveWakeInfo, sendMagicPackets, wakeUntilReachable } from "./wake";
import { ambilightModeFromConfigPoll, featureCapabilityChanges, fromTvVolume, snapSliderValue, toTvVolume, volumeOptions, volumeScale } from "./capabilities";
import {
  AMBILIGHT_OFF,
  availableOptions,
  currentAmbilightMode,
  currentPictureStyle,
  currentSliderValue,
  extractMenuCapabilities,
  MenuCapabilities,
  MenuCurrentResponse,
  menuNodesToRead,
  MenuOption,
} from "./menu";

const CAPABILITY_DEBOUNCE_MS = 100;
const INIT_OFF_FALLBACK_MS = 3_000;
const SCREEN_REFRESH_DELAYS_MS = [3_000, 10_000, 30_000];
const PLAYBACK_MAX_ERRORS = 5;
const PLAY_BUTTON_SETTLE_MS = 6_000;
const WAKE_ATTEMPTS = 10;
const WAKE_ATTEMPT_INTERVAL_MS = 2_000;
const WAKE_PROBE_TIMEOUT_MS = 1_500;
const INPUT_SWITCH_GRACE_MS = 15_000;
const SYSTEM_REPROBE_INTERVAL_MS = 60 * 60 * 1000;

interface DeviceData {
  id: string;
  mac?: string | null;
  credentials?: Partial<JointspaceCredentials>;
}

type PlaybackState = import("./adb-playback").PlaybackState;

interface DeviceSettings {
  ipAddress: string;
  apiVersion: number;
  secure?: boolean;
  port?: number;
  volumeMax?: number;
  volumeMin?: number;
  volumePercentage?: boolean;
  adbPlayback?: boolean;
}

interface SimplifiedApplication {
  id: string;
  name: string;
  intent: ApplicationIntent;
  // Populated lazily once the per-app icon fetch completes; absent on
  // firmwares that don't expose `/applications/{id}/icon` or while the
  // background preload is still running.
  image?: string;
}

interface SimplifiedChannel {
  id: string;
  name: string;
  ccid: number | string;
  preset?: string;
}

interface PhilipsTvDriverLike {
  triggerApplicationOpenedTrigger(device: Homey.Device, args: { app: string }): Promise<unknown>;
  triggerSpecificApplicationOpenedTrigger(device: Homey.Device, state: { id: string; name: string }): Promise<unknown>;
  triggerScreenChangedTrigger(device: Homey.Device, args: { enabled: boolean }): Promise<unknown>;
  triggerWatchModeChangedTrigger(device: Homey.Device, args: { mode: string }): Promise<unknown>;
  triggerPlaybackStateChangedTrigger(device: Homey.Device, tokens: { app: string }, state: { state: string }): Promise<unknown>;
  triggerCurrentSourceChangedTrigger(device: Homey.Device, args: { source: string }): Promise<unknown>;
  triggerAmbiHueChangedTrigger(device: Homey.Device, args: { enabled: boolean }): Promise<unknown>;
  triggerAmbilightChangedTrigger(device: Homey.Device, args: { enabled: boolean }): Promise<unknown>;
  triggerAmbilightModeChangedTrigger(device: Homey.Device, args: { mode: string }): Promise<unknown>;
  triggerPictureStyleChangedTrigger(device: Homey.Device, args: { style: string }): Promise<unknown>;
}

const KEY_CAPABILITY_TO_TV_KEY: Record<string, string> = {
  key_stop: "Stop",
  key_play: "Play",
  key_pause: "Pause",
  key_play_pause: "PlayPause",
  key_online: "Online",
  key_record: "Record",
  key_rewind: "Rewind",
  key_fast_forward: "FastForward",
  key_toggle_ambilight: "AmbilightOnOff",
  key_source: "Source",
  key_toggle_subtitles: "Subtitle",
  key_teletext: "Teletext",
  key_viewmode: "Viewmode",
  key_watch_tv: "WatchTV",
  key_confirm: "Confirm",
  key_previous: "Previous",
  key_next: "Next",
  key_adjust: "Adjust",
  key_cursor_left: "CursorLeft",
  key_cursor_up: "CursorUp",
  key_cursor_right: "CursorRight",
  key_cursor_down: "CursorDown",
  key_info: "Info",
  key_digit_0: "Digit0",
  key_digit_1: "Digit1",
  key_digit_2: "Digit2",
  key_digit_3: "Digit3",
  key_digit_4: "Digit4",
  key_digit_5: "Digit5",
  key_digit_6: "Digit6",
  key_digit_7: "Digit7",
  key_digit_8: "Digit8",
  key_digit_9: "Digit9",
  key_dot: "Dot",
  key_options: "Options",
  key_back: "Back",
  key_home: "Home",
  key_find: "Find",
  key_red: "RedColour",
  key_green: "GreenColour",
  key_yellow: "YellowColour",
  key_blue: "BlueColour",
  // channel_up/down were declared in driver.compose but never wired up
  channel_up: "ChannelStepUp",
  channel_down: "ChannelStepDown",
};

const NEW_CAPABILITIES = ["current_application"] as const;
const REMOVED_CAPABILITIES = ["speaker_playing"] as const;

const STORE_OS_TYPE = "osType";
const STORE_NOTIFY_CHANGE_SUPPORTED = "notifyChangeSupported";
const STORE_PAIRING_TYPE = "pairingType";
const STORE_LAST_AMBILIGHT_MODE = "lastSetAmbilightMode";
const STORE_SCREEN_STATE_SUPPORTED = "screenStateSupported";
const STORE_CURRENT_SOURCE_SUPPORTED = "currentSourceSupported";
const STORE_SOFTWARE_VERSION = "softwareVersion";
const STORE_CONTEXT_SUPPORTED = "contextSupported";
const STORE_INPUTS = "inputs";
const STORE_SOURCE_CHOICES = "sourceChoices";
const STORE_INPUT_METHOD = "inputMethod";
const STORE_CREDENTIALS = "credentials";
const STORE_CANONICAL_ID = "canonicalId";
const STORE_WAKE_MACS = "wakeMacs";
const STORE_WAKE_ON_LAN_ENABLED = "wakeOnLanEnabled";
const STORE_MENU_CAPABILITIES = "menuCapabilities";
// capability id -> whether /system says the TV has the feature (absent: unknown, keep)
const STORE_FEATURE_CAPABILITIES = "featureCapabilities";
const STORE_VOLUME_SCALE_CHOSEN = "volumeScaleChosen";
// capability id -> the option list last applied with setCapabilityOptions
const STORE_APPLIED_OPTIONS = "appliedCapabilityOptions";

const CAPABILITY_SCREEN_ON = "screen_on";
const CAPABILITY_CURRENT_SOURCE = "current_source";
const CAPABILITY_WATCH_MODE = "watch_mode";
const CAPABILITY_TV_INPUT = "tv_input";
const CAPABILITY_PICTURE_STYLE = "picture_style";
const CAPABILITY_AMBILIGHT_MODE = "ambilight_mode";
const CAPABILITY_PLAYBACK_STATE = "playback_state";
const CAPABILITY_SPEAKER_PLAYING = "speaker_playing";
const SLIDER_CAPABILITIES = ["ambilight_brightness", "ambilight_saturation"] as const;

// Listeners for capabilities that come and go with the TV's features.
const FEATURE_LISTENERS: Record<string, (device: PhilipsTvDevice, value: unknown) => Promise<unknown>> = {
  ambilight_mode: (device, value) => device.setAmbilightMode(value as string),
  ambilight_onoff: (device, value) => device.setAmbilight(value as boolean),
  ambihue_onoff: (device, value) => device.setAmbiHueFromCapability(value as boolean),
  key_toggle_ambilight: (device) => device.sendKeyFromCapability("key_toggle_ambilight"),
  key_record: (device) => device.sendKeyFromCapability("key_record"),
  tv_input: (device, value) => device.setTvInput(value as string),
  speaker_playing: (device, value) => device.setPlaying(value as boolean),
};

class PhilipsTvDevice extends Homey.Device implements StateChangeListener {
  private api!: JointspaceApi;
  private poller?: StatePoller;
  private playbackWatcher?: import("./adb-playback").PlaybackWatcher;
  private playbackErrorCode: string | null = null;
  private playbackErrors = 0;
  private screenRefreshTimer?: NodeJS.Timeout;
  private playButtonTimer?: NodeJS.Timeout;
  private applications: SimplifiedApplication[] | null = null;
  // Icons fetched in background after the first getApplications() - each
  // value is a data URI ready for Homey's autocomplete `image` field.
  // Apps without a registered icon (or 404) stay absent.
  private applicationIcons = new Map<string, string>();
  private applicationIconsPreloadStarted = false;
  // Tracks the last Homey-initiated app launch so handleActivityChange can
  // suppress the notify-driven trigger for the brief window where the TV
  // reports a parent activity (e.g. SettingsMenuActivity) instead of the
  // child we actually launched (e.g. WirelessAndNetworkSettingsActivity).
  // Without this the specific_application_opened trigger fires for the
  // wrong app on Settings sub-pages.
  private lastLaunchedApp: { app: SimplifiedApplication; expiresAt: number } | null = null;
  private channels: SimplifiedChannel[] | null = null;
  private channelListId: string = "alltv";
  private deviceData!: DeviceData;
  private deviceSettings!: DeviceSettings;
  private initOffFallback?: NodeJS.Timeout;
  private systemReprobeTimer?: NodeJS.Timeout;
  private wakeGeneration = 0;
  private inputSwitchedAt = 0;
  private consecutivePollFailures = 0;
  private notRespondingWarningShown = false;
  private failureTriggeredRefresh = false;
  private screenOnListenerRegistered = false;
  private pictureStyleListenerRegistered = false;
  private readonly registeredListeners = new Set<string>();
  // Options the TV currently refuses (e.g. HDR styles without HDR content), from the last menu poll.
  private unavailableMenuOptions = new Set<string>();

  error(...args: unknown[]): void {
    super.error(...args);
    activityLog.add(deviceScope(String(this.getData().id)), ...args);
  }

  /** Commands and power/screen changes also go into the diagnostic report. */
  private logToReport(...args: unknown[]): void {
    this.log(...args);
    activityLog.add(commandScope(String(this.getData().id)), ...args);
  }

  async onInit(): Promise<void> {
    this.deviceData = this.getData() as DeviceData;
    this.deviceSettings = this.getSettings() as DeviceSettings;
    this.applications = null;

    await this.migrateCapabilities();
    await this.migrateCredentialsToStore();
    // Clear "unavailable" left behind by <= 3.7.2 (#64).
    await this.setAvailable().catch(this.error.bind(this));

    const debug = this.homey.env?.DEBUG === "true";
    this.api = new JointspaceApi(this.buildApiConfig(), {
      log: (...args) => {
        this.log(`[api]`, ...args);
        activityLog.add(deviceScope(this.deviceData.id), "[api]", ...args);
      },
      debug,
    });

    this.registerCapabilityListeners();
    await this.applyScreenStateCapability();
    await this.applyCurrentSourceCapability();
    await this.applyWatchModeCapability();
    await this.applyTvInputCapability();
    await this.applyFeatureCapabilities();
    await this.applyMenuCapabilities();
    await this.keepVolumeScale();
    await this.applyVolumeOptions();

    // If we don't hear from the TV within INIT_OFF_FALLBACK_MS, assume it's
    // off. Cleared by the first powerstate notification.
    this.initOffFallback = this.homey.setTimeout(() => {
      this.setCapabilityValue("onoff", false).catch(this.error.bind(this));
    }, INIT_OFF_FALLBACK_MS);

    // Wait for the transport-verify to complete before constructing the
    // poller - refreshSystemMetadata writes osType to store, which decides
    // whether the poller runs in notify-only mode (MSAF) or full polling.
    // Without this, notifyChange returns fast, triggers handleActivityChange,
    // which fires getApplications on HTTPS/1926 in parallel with the verify
    // probe. On TVs with flaky HTTPS that second concurrent connection hangs
    // until the request timeout. Capped at 8s so a fully offline TV doesn't
    // block startup either.
    await Promise.race([
      this.refreshSystemMetadata(),
      new Promise<void>((resolve) => this.homey.setTimeout(resolve, 8000)),
    ]);

    // Re-apply optional capabilities now that refreshSystemMetadata has had
    // a chance to write fresh probe results. The earlier calls (before the
    // race) catch existing devices on the stale flag; this second pass
    // covers freshly-paired devices whose flag was null at first apply.
    // Both calls are idempotent.
    await this.applyScreenStateCapability();
    await this.applyCurrentSourceCapability();
    await this.applyWatchModeCapability();
    await this.applyTvInputCapability();
    await this.applyFeatureCapabilities();
    await this.applyMenuCapabilities();
    await this.applyPlaybackCapability();

    this.scheduleSystemReprobe();
    this.startPoller();
    this.updatePlaybackWatcher();
    this.log("Initialised");
  }

  /** Notify-only or full polling, and the interval, depend on the TV's store values. */
  private startPoller(): void {
    this.poller?.stop();
    const notifyChangeSupported = (this.getStoreValue(STORE_NOTIFY_CHANGE_SUPPORTED) as boolean | null) ?? true;
    const osType = this.getStoreValue(STORE_OS_TYPE) as string | null;
    this.poller = new StatePoller(
      this.api,
      this,
      (...args) => this.log(`[poller]`, ...args),
      this.homey,
      { notifyChangeSupported, pollIntervalMs: osPollIntervalMs(osType), debug: this.homey.env?.DEBUG === "true" },
    );
    this.poller.start();
  }

  async onDeleted(): Promise<void> {
    this.teardown();
  }

  async onUninit(): Promise<void> {
    this.teardown();
  }

  private teardown(): void {
    this.poller?.stop();
    this.stopPlaybackWatcher();
    if (this.screenRefreshTimer) this.homey.clearTimeout(this.screenRefreshTimer);
    this.screenRefreshTimer = undefined;
    if (this.playButtonTimer) this.homey.clearTimeout(this.playButtonTimer);
    if (this.initOffFallback) this.homey.clearTimeout(this.initOffFallback);
    if (this.systemReprobeTimer) this.homey.clearTimeout(this.systemReprobeTimer);
    this.wakeGeneration++;
    this.initOffFallback = undefined;
    this.systemReprobeTimer = undefined;
  }

  async onSettings({
    oldSettings,
    newSettings,
    changedKeys,
  }: {
    newSettings: Record<string, unknown>;
    oldSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<void> {
    // First, because Homey keeps the old settings when this throws.
    if (changedKeys.includes("adbPlayback") && newSettings.adbPlayback === true) {
      await this.assertPlaybackPossible(newSettings.ipAddress as string);
    }
    this.deviceSettings = newSettings as unknown as DeviceSettings;
    if (changedKeys.some((k) => k === "volumeMax" || k === "volumeMin" || k === "volumePercentage")) {
      const value = this.getCapabilityValue("volume_set") as number | null;
      await this.applyVolumeOptions();
      if (value !== null) {
        const tvVolume = toTvVolume(value, volumeScale(oldSettings));
        await this.setCapabilityValue("volume_set", fromTvVolume(tvVolume, volumeScale(newSettings)))
          .catch(this.error.bind(this));
      }
    }
    if (changedKeys.some((k) => k === "ipAddress" || k === "port" || k === "secure" || k === "apiVersion")) {
      this.api.updateConfig(this.buildApiConfig());
      // Settings just changed (likely from a Repair, or a manual edit).
      // Re-run the transport verify against the new target so we self-correct
      // if the advertised transport turns out to be flaky on this TV.
      // Without this, a wrong transport sits broken until the hourly probe.
      void this.refreshSystemMetadata();
    }
    if (changedKeys.includes("adbPlayback") || changedKeys.includes("ipAddress")) {
      this.stopPlaybackWatcher();
      await this.applyPlaybackCapability();
      this.updatePlaybackWatcher();
    }
  }

  /** Called by the driver after a Repair: setSettings/setStoreValue from the driver don't reach onSettings. */
  async applyRepair(): Promise<void> {
    this.deviceSettings = this.getSettings() as DeviceSettings;
    this.api.updateConfig(this.buildApiConfig());
    this.applications = null;
    this.channels = null;
    this.unavailableMenuOptions.clear();
    await this.refreshSystemMetadata();
    await this.applyScreenStateCapability();
    await this.applyCurrentSourceCapability();
    await this.applyWatchModeCapability();
    await this.applyTvInputCapability();
    await this.applyFeatureCapabilities();
    await this.applyMenuCapabilities();
    await this.applyPlaybackCapability();
    this.startPoller();
    this.stopPlaybackWatcher();
    this.updatePlaybackWatcher();
  }

  // --- public surface used by app.ts flow listeners ----------------------

  getJointspaceClient(): JointspaceApi {
    return this.api;
  }

  async getApplications(): Promise<SimplifiedApplication[]> {
    if (!this.applications) {
      try {
        const raw = await this.api.getApplications();
        this.applications = raw.map((app: Application) => ({
          id: app.id,
          name: app.label,
          intent: app.intent,
        }));
      } catch (err) {
        this.error("getApplications failed", err);
        throw err;
      }
    }
    // Trigger the icon preload exactly once per device lifetime. Runs in
    // the background; new icons land as they arrive and surface on the
    // next call below.
    if (!this.applicationIconsPreloadStarted) {
      this.applicationIconsPreloadStarted = true;
      void this.preloadApplicationIcons();
    }
    // Build a fresh array each call so the caller sees icons populated
    // since the last lookup. Map is cheap; the underlying `applications`
    // is not mutated.
    return this.applications.map((app) => {
      const image = this.applicationIcons.get(app.id);
      return image ? { ...app, image } : app;
    });
  }

  /**
   * Fetch per-app icons in the background with low concurrency. The TV's
   * HTTPS server is fragile (see docs/development/restlet-quirks.md); two
   * parallel digest-authed binary fetches is the sweet spot - fast enough
   * that icons are populated within a few seconds for ~50 apps, slow
   * enough that the Restlet accept-queue doesn't saturate.
   */
  private async preloadApplicationIcons(): Promise<void> {
    if (!this.applications) return;
    const queue = this.applications
      .map((a) => a.id)
      .filter((id) => !this.applicationIcons.has(id));
    if (queue.length === 0) return;
    const startedAt = Date.now();
    const CONCURRENCY = 2;
    let succeeded = 0;
    let missing = 0; // 404 - app has no icon registered, expected
    const failures: Array<{ id: string; reason: string }> = [];
    const worker = async (): Promise<void> => {
      while (queue.length > 0) {
        const id = queue.shift();
        if (!id) return;
        try {
          const icon = await this.api.getApplicationIcon(id);
          if (icon) {
            this.applicationIcons.set(id, `data:${icon.contentType};base64,${icon.body.toString("base64")}`);
            succeeded += 1;
          } else {
            missing += 1;
          }
        } catch (err) {
          // Per-app failure shouldn't block siblings or surface as user
          // error - autocomplete just shows that app without an icon.
          const e = err as Error & { code?: string };
          failures.push({ id, reason: e.code ?? e.name ?? e.message });
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    const elapsed = Date.now() - startedAt;
    if (failures.length === 0) {
      this.log(`Application icons preloaded: ${succeeded} fetched, ${missing} without icon (${elapsed}ms)`);
    } else {
      this.log(`Application icons preloaded: ${succeeded} fetched, ${missing} without icon, ${failures.length} failed (${elapsed}ms)`);
      // Group failures by reason so a sweep of socket-hangups doesn't
      // spam the log with one line per app.
      const byReason = new Map<string, string[]>();
      for (const f of failures) {
        const list = byReason.get(f.reason) ?? [];
        list.push(f.id);
        byReason.set(f.reason, list);
      }
      for (const [reason, ids] of byReason) {
        this.log(`  icon failure [${reason}]: ${ids.join(", ")}`);
      }
    }
  }

  async openApplication(app: SimplifiedApplication): Promise<void> {
    try {
      await this.api.launchActivity(app.intent);
      this.logToReport(`Sent: open app ${app.name}`);
    } catch (err) {
      this.error(`openApplication(${app.name}) failed`, err);
      throw err;
    }
    // Lock in the launch context so handleActivityChange knows to suppress
    // the about-to-arrive notify event for this package (the TV often
    // reports a parent activity instead of the child we actually launched).
    this.lastLaunchedApp = { app, expiresAt: Date.now() + 5000 };
    // Optimistically reflect the launch - capability + both triggers fire
    // here with the exact app the user picked, not whatever the TV decides
    // to report as foreground.
    const previous = (this.getCapabilityValue("current_application") as string | null) ?? null;
    if (previous !== app.name) {
      this.log(`App ${previous ?? "?"} -> ${app.name} (action)`);
      this.setCapabilityValue("current_application", app.name).catch(this.error.bind(this));
    }
    await this.driverApi()
      .triggerApplicationOpenedTrigger(this, { app: app.name })
      .catch(this.error.bind(this));
    await this.driverApi()
      .triggerSpecificApplicationOpenedTrigger(this, { id: app.id, name: app.name })
      .catch(this.error.bind(this));
  }

  /**
   * `label` comes from the action dropdown ("HDMI 1", ...). Legacy TVs take
   * /sources/current ("HDMI 1" -> "hdmi1"); Android TVs have no /sources, so
   * PlayTv gets the input's passthrough URI. Google Assistant is the last resort.
   */
  async selectSource(label: string): Promise<void> {
    const osType = this.getStoreValue(STORE_OS_TYPE) as string | null;
    const port = hdmiPortFromLabel(label);
    const sourcesMissing = this.getStoreValue(STORE_CURRENT_SOURCE_SUPPORTED) === false;

    if (!sourcesMissing || port === null || !osType?.startsWith("MSAF_")) {
      try {
        await this.api.setSource(label.toLowerCase().replace(/\s+/g, ""));
        this.logToReport(`Sent: source ${label} via /sources/current`);
        this.showInput(this.inputChoices().find((c) => c.label.toLowerCase() === label.toLowerCase()));
        return;
      } catch (err) {
        this.log(`/sources/current failed for ${label}:`, (err as Error).message);
      }
    }

    if (port !== null && osType?.startsWith("MSAF_")) {
      const input = this.getInputList().inputs.find((i) => i.kind === "hdmi" && i.port === port);
      const inputId = input?.id ?? defaultHdmiInputId(port, this.hdmiScheme());
      try {
        await this.switchAndroidInput(inputId, label);
        this.showInput(this.inputChoices().find((c) => c.id === inputId));
        return;
      } catch (err) {
        this.log(`Selecting ${inputId} failed:`, (err as Error).message);
      }
    }

    if (!osSupportsGoogleAssistant(osType)) {
      throw new Error(this.homey.__("error.source_switch_unsupported", { source: label }));
    }
    this.log(`Falling back to a Google Assistant search for ${label}`);
    await this.sendGoogleAssistantSearch(label);
  }

  /** Android TVs switch inputs through PlayTv; other TVs through /sources/current. */
  isAndroidTv(): boolean {
    return (this.getStoreValue(STORE_OS_TYPE) as string | null)?.startsWith("MSAF_") === true;
  }

  getSoftwareVersion(): string | null {
    return (this.getStoreValue(STORE_SOFTWARE_VERSION) as string | null) ?? null;
  }

  hdmiScheme() {
    return hdmiInputScheme(this.getSoftwareVersion());
  }

  /** The scanned or edited inputs, or HDMI 1-4 derived from the chassis. */
  getInputList(): InputList {
    return effectiveInputs(this.getStoreValue(STORE_INPUTS) as InputList | null, this.hdmiScheme());
  }

  /** null goes back to the derived HDMI 1-4. */
  async setInputList(list: InputList | null): Promise<void> {
    await this.setStoreValue(STORE_INPUTS, list ? { ...list, updatedAt: new Date().toISOString() } : null);
    this.logToReport(list ? `Inputs saved (${list.origin}): ${list.inputs.map((i) => i.label).join(", ")}` : "Inputs reset to the derived HDMI 1-4");
    await this.applyTvInputCapability();
  }

  /** For the "Switch to input" card: the input list on Android TVs, /sources on the others. */
  async getInputOptions(): Promise<Array<Pick<TvInput, "id" | "label">>> {
    if (this.isAndroidTv()) return this.getInputList().inputs;
    try {
      const sources = await this.api.getSources();
      const options = Object.entries(sources).map(([id, source]) => ({ id, label: source?.name || id }));
      if (options.length > 0) return options;
    } catch (err) {
      this.log("Listing /sources failed:", (err as Error).message);
    }
    return this.getInputList().inputs.map((i) => ({ id: i.label, label: i.label }));
  }

  /** From the "Switch to input" card and the settings page's test button. */
  async selectInput(input: Pick<TvInput, "id" | "label">, method?: InputMethod): Promise<void> {
    await this.sendInput(input, method);
    this.showInput(this.inputChoices().find((c) => c.id === input.id || c.label === input.label));
  }

  private async sendInput(input: Pick<TvInput, "id" | "label">, method?: InputMethod): Promise<void> {
    if (!this.isAndroidTv()) {
      // A /sources id ("hdmi1") or an input label ("HDMI 1").
      if (/^[\w-]+$/.test(input.id)) {
        await this.api.setSource(input.id);
        this.logToReport(`Sent: source ${input.label} via /sources/current`);
      } else {
        await this.selectSource(input.label);
      }
      return;
    }
    await this.switchAndroidInput(input.id, input.label, method);
  }

  async setTvInput(value: string): Promise<void> {
    const choice = this.inputChoices().find((c) => c.value === value);
    if (!choice) throw new Error(this.homey.__("error.input_unknown"));
    await this.selectInput(choice);
  }

  private inputChoices(): InputChoice[] {
    if (this.isAndroidTv()) return inputChoices(this.getInputList().inputs);
    if (this.getStoreValue(STORE_CURRENT_SOURCE_SUPPORTED) !== true) return [];
    return (this.getStoreValue(STORE_SOURCE_CHOICES) as InputChoice[] | null) ?? [];
  }

  private showInput(choice: InputChoice | undefined): void {
    this.inputSwitchedAt = Date.now();
    this.setTvInputValue(choice?.value ?? null);
  }

  private setTvInputValue(value: string | null): void {
    if (!this.hasCapability(CAPABILITY_TV_INPUT) || this.getCapabilityValue(CAPABILITY_TV_INPUT) === value) return;
    this.setCapabilityValue(CAPABILITY_TV_INPUT, value).catch(this.error.bind(this));
  }

  /** Keeps the list of sources, so the device still has its choices when the TV is off. */
  private async readSourceChoices(): Promise<void> {
    if (this.isAndroidTv() || this.getStoreValue(STORE_CURRENT_SOURCE_SUPPORTED) !== true) return;
    try {
      const sources = Object.entries(await this.api.getSources()).map(([id, source]) => ({ id, label: source?.name || id }));
      if (sources.length > 0) await this.setStoreValue(STORE_SOURCE_CHOICES, inputChoices(sources));
    } catch (err) {
      this.log("Listing /sources failed:", (err as Error).message);
    }
  }

  private async forgetAppliedOptions(capabilityId: string): Promise<void> {
    const { [capabilityId]: _, ...applied } = (this.getStoreValue(STORE_APPLIED_OPTIONS) as Record<string, string> | null) ?? {};
    await this.setStoreValue(STORE_APPLIED_OPTIONS, applied);
  }

  private async applyTvInputCapability(): Promise<void> {
    const choices = this.inputChoices();
    if (choices.length === 0) {
      if (this.hasCapability(CAPABILITY_TV_INPUT)) {
        await this.removeCapability(CAPABILITY_TV_INPUT).catch((err: Error) =>
          this.error(`removeCapability(${CAPABILITY_TV_INPUT}) failed:`, err),
        );
        this.registeredListeners.delete(CAPABILITY_TV_INPUT);
      }
      return;
    }
    if (!this.hasCapability(CAPABILITY_TV_INPUT)) {
      try {
        await this.addCapability(CAPABILITY_TV_INPUT);
        await this.forgetAppliedOptions(CAPABILITY_TV_INPUT);
      } catch (err) {
        this.error(`addCapability(${CAPABILITY_TV_INPUT}) failed:`, err);
        return;
      }
    }
    this.registerFeatureListeners();
    const current = this.getCapabilityValue(CAPABILITY_TV_INPUT) as string | null;
    if (current !== null && !choices.some((c) => c.value === current)) this.setTvInputValue(null);
    await this.applyCapabilityValues(CAPABILITY_TV_INPUT, choices.map((c) => ({ id: c.value, title: { en: c.label } })));
  }

  getInputMethod(): InputMethod {
    const stored = this.getStoreValue(STORE_INPUT_METHOD);
    return isInputMethod(stored) ? stored : "selecturi";
  }

  async setInputMethod(method: InputMethod): Promise<void> {
    await this.setStoreValue(STORE_INPUT_METHOD, method);
    this.logToReport(`Input switching method: ${method}`);
  }

  /** Android TVs: through PlayTv, the way the chosen method says. */
  private async switchAndroidInput(inputId: string, label: string, method = this.getInputMethod()): Promise<void> {
    if (method === "adb") {
      const adb = require("./adb-switch") as typeof import("./adb-switch");
      const { loadOrCreateAdbKey } = require("./adb-client") as typeof import("./adb-client");
      const key = loadOrCreateAdbKey(adb.ADB_KEY_PATH, adb.ADB_KEY_NAME);
      try {
        const output = await adb.switchInputOverAdb({ host: this.deviceSettings.ipAddress, key, inputId });
        this.logToReport(`Sent: input ${label} (${inputId}) over ADB: ${output.split("\n").pop()}`);
      } catch (err) {
        this.logToReport(`Switching ${label} over ADB failed: ${(err as Error).message}`);
        throw new Error(this.homey.__("error.input_adb_failed", { error: (err as Error).message }));
      }
      return;
    }
    await this.api.launchActivity(inputIntent(inputId, method));
    this.logToReport(`Sent: input ${label} (${inputId}) via ${method}`);
  }

  async sendGoogleAssistantSearch(query: string): Promise<void> {
    const intent: ApplicationIntent = {
      extras: { query },
      action: "Intent {  act=android.intent.action.ASSIST cmp=com.google.android.katniss/com.google.android.apps.tvsearch.app.launch.trampoline.SearchActivityTrampoline flg=0x10200000 }",
      component: {
        packageName: "com.google.android.katniss",
        className: "com.google.android.apps.tvsearch.app.launch.trampoline.SearchActivityTrampoline",
      },
    };
    try {
      await this.api.launchActivity(intent);
      this.logToReport("Sent: open Google Assistant");
    } catch (err) {
      this.error("sendGoogleAssistantSearch failed", err);
      throw err;
    }
  }

  async setAmbiHue(state: boolean): Promise<void> {
    try {
      await this.api.setAmbiHue(state);
      this.logToReport(`Sent: AmbiHue ${state ? "on" : "off"}`);
    } catch (err) {
      this.error(`setAmbiHue(${state}) failed`, err);
      throw err;
    }
    await this.driverApi()
      .triggerAmbiHueChangedTrigger(this, { enabled: state })
      .catch(this.error.bind(this));
  }

  async setScreen(state: boolean): Promise<void> {
    try {
      await this.api.setScreenState(state ? "On" : "Off");
      this.logToReport(`Sent: screen ${state ? "on" : "off"}`);
    } catch (err) {
      this.error(`setScreen(${state}) failed`, err);
      throw err;
    }
    // Capability + screen_changed trigger fire via handleScreenStateChange
    // once the next notify/poll round picks up the new value.
  }

  async setAmbilight(state: boolean): Promise<void> {
    try {
      await this.api.setAmbilight(state);
      this.logToReport(`Sent: Ambilight ${state ? "on" : "off"}`);
      await this.driverApi()
        .triggerAmbilightChangedTrigger(this, { enabled: state })
        .catch(this.error.bind(this));
    } catch (err) {
      this.log("setAmbilight failed", err);
      throw err;
    }
  }

  async setAmbilightMode(mode: string): Promise<void> {
    if (mode === AMBILIGHT_OFF) {
      await this.setAmbilight(false);
      await this.setCapabilityValue(CAPABILITY_AMBILIGHT_MODE, mode).catch(this.error.bind(this));
      return;
    }
    const menuOption = this.menuOption(this.menuCapabilities()?.ambilight?.options, mode);
    if (menuOption) {
      try {
        await this.api.setMenuListValue(menuOption.nodeId, menuOption.enumId);
      } catch (err) {
        this.error(`setAmbilightMode(${mode}) failed`, err);
        throw err;
      }
      this.logToReport(`Sent: Ambilight mode ${mode} (menu)`);
      // The menu reports the new mode right away; a cached mode from the config path would only override it.
      await this.setStoreValue(STORE_LAST_AMBILIGHT_MODE, null).catch(this.error.bind(this));
      await this.setCapabilityValue(CAPABILITY_AMBILIGHT_MODE, mode).catch(this.error.bind(this));
      await this.driverApi().triggerAmbilightModeChangedTrigger(this, { mode }).catch(this.error.bind(this));
      return;
    }
    const configuration = AmbilightConfigurations[mode as AmbilightModeKey];
    if (!configuration) {
      throw new Error(`This TV has no Ambilight style "${mode}"`);
    }
    try {
      await this.api.setAmbilightConfiguration(configuration);
      this.logToReport(`Sent: Ambilight mode ${mode}`);
      await this.setStoreValue(STORE_LAST_AMBILIGHT_MODE, mode).catch(this.error.bind(this));
      await this.driverApi()
        .triggerAmbilightModeChangedTrigger(this, { mode })
        .catch(this.error.bind(this));
    } catch (err) {
      this.error("setAmbilightMode failed", err);
      throw err;
    }
  }

  async getChannels(): Promise<SimplifiedChannel[]> {
    if (this.channels) return this.channels;
    try {
      const apiVersion = Number(this.deviceSettings.apiVersion) || 1;
      if (apiVersion >= 5) {
        await this.discoverPreferredChannelListId();
        const list = await this.api.getChannelList(this.channelListId);
        this.channels = (list.Channel ?? []).map((c) => ({
          id: String(c.ccid),
          name: c.name ?? c.preset ?? `Channel ${c.ccid}`,
          ccid: c.ccid,
          preset: c.preset,
        }));
      } else {
        const legacy = await this.api.getLegacyChannels();
        this.channels = Object.entries(legacy).map(([id, entry]) => ({
          id,
          name: entry.name ?? entry.preset ?? `Channel ${id}`,
          ccid: id,
          preset: entry.preset,
        }));
      }
      return this.channels;
    } catch (err) {
      this.error("getChannels failed", err);
      throw err;
    }
  }

  async setChannel(channel: SimplifiedChannel): Promise<void> {
    try {
      await this.api.setChannel(channel.ccid, this.channelListId);
      this.logToReport(`Sent: channel ${channel.name}`);
    } catch (err) {
      this.error(`setChannel(${channel.name}) failed`, err);
      throw err;
    }
  }

  /**
   * v6+ TVs expose multiple channel lists (alltv, allsat, allcable). Pick
   * the first one advertised under channelLists so the autocomplete and
   * setChannel use the same list.
   */
  private async discoverPreferredChannelListId(): Promise<void> {
    try {
      const db = await this.api.getChannelLists();
      const first = db.channelLists?.[0]?.id;
      if (first) this.channelListId = first;
    } catch (err) {
      this.log("Could not enumerate channel lists, defaulting to 'alltv':", (err as Error).message);
    }
  }

  // --- StateChangeListener implementation --------------------------------

  handlePowerStateChange(source: StateChangeSource, state: PowerState): void {
    if (this.initOffFallback) {
      this.homey.clearTimeout(this.initOffFallback);
      this.initOffFallback = undefined;
    }
    const on = state.powerstate === "On";
    const wasOn = this.getCapabilityValue("onoff") as boolean | null;
    if (wasOn !== on) {
      this.logToReport(`Power state -> ${on} (${source})`);
      this.setCapabilityValue("onoff", on).catch(this.error.bind(this));
      // When the TV turns off, the previously-running app is no longer
      // active - reset the capability so flows checking "current app is X"
      // don't misfire on a stale value.
      if (!on && this.hasCapability(CAPABILITY_WATCH_MODE) && this.getCapabilityValue(CAPABILITY_WATCH_MODE) !== null) {
        this.setCapabilityValue(CAPABILITY_WATCH_MODE, null).catch(this.error.bind(this));
      }
      if (!on) this.setTvInputValue(null);
      if (!on && this.getCapabilityValue("current_application") !== null) {
        this.setCapabilityValue("current_application", null).catch(this.error.bind(this));
      }
      if (on) this.refreshScreenState();
    }
    // Also without a change: a failed poll may have marked the TV off already. On standby /screenstate can stay "On".
    if (!on) this.handleScreenStateChange(source, { screenstate: "Off" });
    // getCapabilityValue still has the old value here.
    this.updatePlaybackWatcher(on);
  }

  handleAudioChange(source: StateChangeSource, state: AudioData): void {
    const muted = state.muted === true;
    const currentVolume = this.getCapabilityValue("volume_set") as number | null;
    const volume = fromTvVolume(state.current, volumeScale(this.deviceSettings));
    const powerOn = this.getCapabilityValue("onoff") as boolean | null;

    if (this.getCapabilityValue("volume_mute") !== muted) {
      this.log(`Mute -> ${muted} (${source})`);
      this.setCapabilityValue("volume_mute", muted).catch(this.error.bind(this));
    }

    // When muted, the TV reports volume 0. We need the pre-mute level to
    // restore it on unmute, so skip volume updates while muted. We also skip
    // updates when the TV is *known* off - speaker switches (TV / audio
    // system) change the reported volume independently. powerOn === null
    // means "not yet observed" (first poll before notify lands), so we
    // accept the update there instead of dropping it.
    if (!muted && powerOn !== false && currentVolume !== volume) {
      this.log(`Volume ${currentVolume} -> ${volume} (TV: ${state.current}, ${source})`);
      this.setCapabilityValue("volume_set", volume).catch(this.error.bind(this));
    }
  }

  handleAmbiHueChange(source: StateChangeSource, state: AmbiHueState): void {
    const enabled = state.power === "On";
    if (this.getCapabilityValue("ambihue_onoff") !== enabled) {
      this.log(`AmbiHue -> ${enabled} (${source})`);
      this.setCapabilityValue("ambihue_onoff", enabled).catch(this.error.bind(this));
      void this.driverApi()
        .triggerAmbiHueChangedTrigger(this, { enabled })
        .catch(this.error.bind(this));
    }
  }

  handleAmbilightChange(source: StateChangeSource, state: AmbilightConfiguration): void {
    const enabled = state.styleName !== "OFF";
    const currentEnabled = this.getCapabilityValue("ambilight_onoff") as boolean | null;
    if (currentEnabled !== enabled) {
      this.log(`Ambilight -> ${enabled} (${source})`);
      this.setCapabilityValue("ambilight_onoff", enabled).catch(this.error.bind(this));
      void this.driverApi()
        .triggerAmbilightChangedTrigger(this, { enabled })
        .catch(this.error.bind(this));
    }

    // With the menu, handleMenuValues reads the mode; two sources would flip the capability back and forth.
    const { mode: newMode, clearCache } = ambilightModeFromConfigPoll({
      menuHasAmbilight: Boolean(this.menuCapabilities()?.ambilight),
      reported: ambilightModeFromConfiguration(state),
      cached: this.getStoreValue(STORE_LAST_AMBILIGHT_MODE) as string | null,
      osHasQuirk: osHasAmbilightModeQuirk(this.getStoreValue(STORE_OS_TYPE) as string | null),
    });
    if (clearCache) void this.setStoreValue(STORE_LAST_AMBILIGHT_MODE, null).catch(this.error.bind(this));
    const currentMode = this.getCapabilityValue("ambilight_mode") as string | null;
    if (newMode && newMode !== currentMode) {
      this.log(`Ambilight mode ${currentMode ?? "?"} -> ${newMode} (${source})`);
      this.setCapabilityValue("ambilight_mode", newMode).catch(this.error.bind(this));
      void this.driverApi()
        .triggerAmbilightModeChangedTrigger(this, { mode: newMode })
        .catch(this.error.bind(this));
    }
  }

  handleActivityChange(source: StateChangeSource, state: CurrentActivity): void {
    // Recent-launch suppression: if Homey just fired openApplication for an
    // app in the same package the TV now reports as active, that notify is
    // (almost certainly) the TV confirming our launch - typically with a
    // parent activity. We already updated state and fired triggers
    // optimistically in openApplication; firing again here with the
    // TV-resolved match would double-fire and tag the wrong sub-app.
    const recent = this.lastLaunchedApp;
    if (
      recent &&
      Date.now() < recent.expiresAt &&
      recent.app.intent.component.packageName === state.component.packageName
    ) {
      this.log(
        `Activity notify suppressed: matches recent launch of ${recent.app.name} ` +
        `(reported component=${state.component.packageName}/${state.component.className})`,
      );
      return;
    }
    void this.getApplications()
      .then((apps) => {
        // Try exact match (package + class) first; fall back to package-only.
        // The TV often reports a running activity with a className that
        // differs from what the apps list registers (e.g. ...HomeActivity
        // vs ...MainActivity) - same app, different entry point. Requiring
        // both fields strictly used to make notify show "unknown" on every
        // app switch.
        const exact = apps.find(
          (a) =>
            a.intent.component.packageName === state.component.packageName &&
            a.intent.component.className === state.component.className,
        );
        const byPackage = exact
          ?? apps.find((a) => a.intent.component.packageName === state.component.packageName);
        const currentName = (this.getCapabilityValue("current_application") as string | null) ?? null;
        if (byPackage) {
          if (currentName !== byPackage.name) {
            this.log(`App ${currentName ?? "?"} -> ${byPackage.name} (${source}${exact ? "" : ", package-match"})`);
            this.setCapabilityValue("current_application", byPackage.name).catch(this.error.bind(this));
            void this.driverApi()
              .triggerApplicationOpenedTrigger(this, { app: byPackage.name })
              .catch(this.error.bind(this));
            // Per-app trigger: the runListener filters on user-selected app.
            void this.driverApi()
              .triggerSpecificApplicationOpenedTrigger(this, { id: byPackage.id, name: byPackage.name })
              .catch(this.error.bind(this));
          }
        } else if (currentName !== null) {
          // Activity isn't in the launchable apps list - typically a system
          // surface (Settings, EPG, TV-tuner on some firmwares). Log the
          // exact component so we can tell whether the apps list is
          // genuinely missing it or whether this is a system-only activity.
          this.log(
            `App ${currentName} -> unknown (${source}, ` +
            `component=${state.component.packageName}/${state.component.className})`,
          );
          this.setCapabilityValue("current_application", null).catch(this.error.bind(this));
          void this.driverApi()
            .triggerApplicationOpenedTrigger(this, { app: "" })
            .catch(this.error.bind(this));
        }
      })
      .catch(this.error.bind(this));
  }

  handleScreenStateChange(source: StateChangeSource, state: ScreenState): void {
    if (!this.hasCapability(CAPABILITY_SCREEN_ON)) return;
    // Accept both "On" (every live firmware we've tested) and "screenOn"
    // (defensive - we've never seen it in the wild but the value-format
    // for this endpoint isn't officially documented).
    // A TV in standby can keep reporting "On".
    const on = (state.screenstate === "On" || state.screenstate === "screenOn") && this.getCapabilityValue("onoff") !== false;
    if (this.getCapabilityValue(CAPABILITY_SCREEN_ON) !== on) {
      this.logToReport(`Screen state -> ${on ? "on" : "off"} (${source})`);
      this.setCapabilityValue(CAPABILITY_SCREEN_ON, on).catch(this.error.bind(this));
      void this.driverApi()
        .triggerScreenChangedTrigger(this, { enabled: on })
        .catch(this.error.bind(this));
    }
  }

  handleContextChange(source: StateChangeSource, state: TvContext): void {
    if (!this.hasCapability(CAPABILITY_WATCH_MODE)) return;
    const mode = watchMode(state);
    if (mode !== null) this.syncInputWithWatchMode(mode);
    if (mode === null || this.getCapabilityValue(CAPABILITY_WATCH_MODE) === mode) return;
    this.logToReport(`Watching -> ${mode} (${source})`);
    this.setCapabilityValue(CAPABILITY_WATCH_MODE, mode).catch(this.error.bind(this));
    void this.driverApi()
      .triggerWatchModeChangedTrigger(this, { mode })
      .catch(this.error.bind(this));
  }

  private syncInputWithWatchMode(mode: WatchMode): void {
    // The TV needs a moment to switch, and until then still reports what it showed before.
    if (Date.now() - this.inputSwitchedAt < INPUT_SWITCH_GRACE_MS) return;
    const choices = this.inputChoices();
    const shown = this.hasCapability(CAPABILITY_TV_INPUT) ? this.getCapabilityValue(CAPABILITY_TV_INPUT) : null;
    const current = choices.find((c) => c.value === shown);
    if (current && inputFitsWatchMode(current.kind, mode)) return;
    const tuners = mode === "tv" ? choices.filter((c) => c.kind === "tuner") : [];
    this.setTvInputValue(tuners.length === 1 ? tuners[0].value : null);
  }

  handleCurrentSourceChange(source: StateChangeSource, state: CurrentSource): void {
    if (!this.hasCapability("current_source")) return;
    const id = state?.id ?? null;
    if (!this.isAndroidTv()) this.setTvInputValue(this.inputChoices().find((c) => c.id === id)?.value ?? null);
    const previous = this.getCapabilityValue("current_source") as string | null;
    if (previous === id) return;
    this.log(`Source ${previous ?? "?"} -> ${id ?? "unknown"} (${source})`);
    this.setCapabilityValue("current_source", id).catch(this.error.bind(this));
    if (id) {
      void this.driverApi()
        .triggerCurrentSourceChangedTrigger(this, { source: id })
        .catch(this.error.bind(this));
    }
  }

  onPollFailure(error: Error): void {
    this.consecutivePollFailures += 1;
    if (this.getCapabilityValue("onoff")) {
      this.log("Poll failed; marking TV off:", error.message);
      this.setCapabilityValue("onoff", false).catch(this.error.bind(this));
    }
    this.stopPlaybackIfUnreachable();
    // Warn instead of setUnavailable(): a TV in standby stops answering too, and an
    // unavailable device can't receive onoff=true, which blocks Wake-on-LAN (#64).
    if (this.consecutivePollFailures === 3 && !this.notRespondingWarningShown) {
      this.log("3 consecutive poll failures; showing not-responding warning");
      this.notRespondingWarningShown = true;
      this.setWarning(this.homey.__("warning.tv_not_responding")).catch(this.error.bind(this));
    }
    // If polls keep failing while we think the advertised transport is fine,
    // the TV's HTTPS service may have died mid-session. Trigger one
    // refreshSystemMetadata so verifyAdvertisedTransport can flip us back to
    // HTTP/1925 quickly instead of waiting for the hourly probe. Gate this
    // with a flag so we only fire once per failure run.
    if (this.consecutivePollFailures === 5 && !this.failureTriggeredRefresh) {
      this.failureTriggeredRefresh = true;
      this.log(`${this.consecutivePollFailures} consecutive poll failures; re-verifying transport`);
      void this.refreshSystemMetadata();
    }
  }

  onPollSuccess(): void {
    if (this.consecutivePollFailures > 0) {
      this.log(`Poll recovered after ${this.consecutivePollFailures} failure(s)`);
      this.consecutivePollFailures = 0;
      this.failureTriggeredRefresh = false;
    }
    this.clearNotRespondingWarning();
    // Reaffirm availability on every successful poll. Cheap to call when
    // already available; restores availability if Homey's own heuristic
    // marked the device unavailable (e.g. after a notifyChange ProtocolError
    // long-hang that Homey treats as a disconnect signal).
    this.setAvailable().catch(this.error.bind(this));
  }

  private clearNotRespondingWarning(): void {
    if (!this.notRespondingWarningShown) return;
    this.notRespondingWarningShown = false;
    this.unsetWarning().catch(this.error.bind(this));
  }

  onNotifyReachable(): void {
    this.clearNotRespondingWarning();
    // Notify long-poll succeeded - TV is responding on HTTP/1925. Reaffirm
    // availability so a slow poll interval (60s on MSAF) doesn't leave
    // Homey thinking the device is gone between polls.
    this.setAvailable().catch(this.error.bind(this));
  }

  isCapabilityPresent(capabilityId: string): boolean {
    return this.hasCapability(capabilityId);
  }

  // --- internals --------------------------------------------------------

  private buildApiConfig(): JointspaceConfig {
    const credentials = this.readCredentials();
    const apiVersion = Number(this.deviceSettings.apiVersion) || 1;
    return {
      host: this.deviceSettings.ipAddress,
      apiVersion,
      secured: this.deviceSettings.secure ?? false,
      port: this.deviceSettings.port ?? JointspaceApi.portForApiVersion(apiVersion),
      credentials,
    };
  }

  /**
   * Prefer credentials from store (writable, can be replaced via Repair).
   * Fall back to data (immutable, set at pair time) for devices that
   * haven't been through the data→store migration yet.
   */
  private readCredentials(): JointspaceCredentials | undefined {
    const stored = this.getStoreValue(STORE_CREDENTIALS) as Partial<JointspaceCredentials> | null;
    if (stored?.user && stored?.pass) return { user: stored.user, pass: stored.pass };
    const fromData = this.deviceData.credentials;
    if (fromData?.user && fromData?.pass) return { user: fromData.user, pass: fromData.pass };
    return undefined;
  }

  /**
   * One-time migration: copy credentials from immutable data into the
   * mutable store, so the Repair flow can replace them later.
   */
  /**
   * Mirror of driver.ts verifyAdvertisedTransport: when the TV advertises
   * secured_transport=true, confirm HTTPS/1926 actually answers. If it
   * doesn't, downgrade settings to HTTP/1925 so all subsequent authenticated
   * calls go to the working transport. Without this, devices on TVs whose
   * HTTPS is dead (e.g. only one network interface serves it) keep timing
   * out on every poll cycle even though HTTP/1925 works fine.
   *
   * Fast-path: if getSystem just succeeded via HTTPS we don't probe again -
   * a second concurrent HTTPS request to a fragile TV often hangs even
   * when the first one worked.
   *
   * MSAF exception: on Android-XTV firmware HTTP/1925 only serves /system
   * (everything else 404s), so falling back there is worse than useless.
   * Keep the broken HTTPS setting; subsequent calls will fail with a
   * connection-timed-out error which at least matches reality and prompts
   * the user to power-cycle the TV.
   */
  private async verifyAdvertisedTransport(
    transport: { apiVersion: number; secured: boolean; port: number },
    osType: string | null,
  ): Promise<{ apiVersion: number; secured: boolean; port: number }> {
    if (!transport.secured) return transport;
    const lastSystemTransport = this.api.getLastSystemTransport();
    if (lastSystemTransport?.protocol === "https" && lastSystemTransport.port === transport.port) {
      return transport;
    }
    if (await this.api.verifyHttpsResponds()) return transport;
    if (osRequiresHttpsForAuthenticatedEndpoints(osType)) {
      this.log(`HTTPS/${transport.port} doesn't respond and osType=${osType} only serves authenticated endpoints over HTTPS; keeping current transport so failures surface clearly instead of as misleading 404s.`);
      return transport;
    }
    this.log(`HTTPS/${transport.port} doesn't respond despite advertised secured_transport=true; falling back to HTTP/1925`);
    return { apiVersion: transport.apiVersion, secured: false, port: 1925 };
  }

  private async migrateCredentialsToStore(): Promise<void> {
    if (this.getStoreValue(STORE_CREDENTIALS)) return;
    const dc = this.deviceData.credentials;
    if (!dc?.user || !dc?.pass) return;
    try {
      await this.setStoreValue(STORE_CREDENTIALS, { user: dc.user, pass: dc.pass });
    } catch (err) {
      this.error("Failed to migrate credentials to store:", err);
    }
  }

  /**
   * One-time backfill: compute and persist this TV's canonical id (serial-X,
   * uuid-X, mdns-X, ip-X - see extractCanonicalId for ordering) into the
   * store. data.id is immutable, so devices paired before the canonical-id
   * scheme keep their legacy id in data.id but gain a canonical id here.
   * The driver's pair-time dedup reads both, so future pair attempts
   * recognise this TV regardless of which legacy id was originally stored.
   */
  private async backfillCanonicalId(system: import("./types").SystemInfo): Promise<void> {
    const stored = this.getStoreValue(STORE_CANONICAL_ID) as string | null;
    if (stored && !isUnstableCanonicalId(stored)) return;
    const legacyId = this.deviceData.id;
    const canonical = extractCanonicalId(system, {
      usn: legacyId.startsWith("uuid:") ? legacyId : undefined,
      ip: this.deviceSettings.ipAddress,
    });
    if (canonical === stored) return;
    try {
      await this.setStoreValue(STORE_CANONICAL_ID, canonical);
      this.log(`Backfilled canonicalId=${canonical} (legacy data.id=${legacyId})`);
    } catch (err) {
      this.error("Failed to backfill canonicalId:", err);
    }
  }

  private driverApi(): PhilipsTvDriverLike {
    return this.driver as unknown as PhilipsTvDriverLike;
  }

  /**
   * Best-effort probe to refresh cached system state. Runs at every onInit
   * and once an hour after that. Updates two layers:
   *   - store: osType + notifyChange-support flag (used by quirks + poller)
   *   - settings: apiVersion / secured / port (so firmware updates that
   *     change endpoints are picked up without a re-pair)
   * If the TV is unreachable we keep using whatever was cached during the
   * last successful pair/probe.
   */
  private async refreshSystemMetadata(): Promise<void> {
    try {
      const system = await this.api.getSystem();
      const { osType, notifyChangeSupported, pairingType } = extractSystemMetadata(system);
      await this.setStoreValue(STORE_OS_TYPE, osType);
      await this.setStoreValue(STORE_NOTIFY_CHANGE_SUPPORTED, notifyChangeSupported);
      await this.setStoreValue(STORE_PAIRING_TYPE, pairingType);
      await this.setStoreValue(
        STORE_SOFTWARE_VERSION,
        decryptSystemField(system.softwareversion_encrypted) ?? system.softwareversion ?? null,
      );
      await this.backfillCanonicalId(system);
      await this.setStoreValue(STORE_FEATURE_CAPABILITIES, featureCapabilities(system));

      await this.probeScreenStateSupport();
      await this.probeCurrentSourceSupport();
      await this.readSourceChoices();
      await this.probeContextSupport(osType);
      await this.probeMenuCapabilities();

      const advertised = extractTransportConfig(system);
      const transport = await this.verifyAdvertisedTransport(advertised, osType);
      const settingsUpdate: Partial<DeviceSettings> = {};
      if (transport.apiVersion !== this.deviceSettings.apiVersion) settingsUpdate.apiVersion = transport.apiVersion;
      if (transport.secured !== this.deviceSettings.secure) settingsUpdate.secure = transport.secured;
      if (transport.port !== this.deviceSettings.port) settingsUpdate.port = transport.port;
      if (Object.keys(settingsUpdate).length > 0) {
        this.log("Transport changed, updating settings:", settingsUpdate);
        await this.setSettings(settingsUpdate);
        this.deviceSettings = { ...this.deviceSettings, ...settingsUpdate };
        this.api.updateConfig(this.buildApiConfig());
      }
      // The TV just answered, so it's in the ARP cache.
      await this.refreshWakeInfo();
    } catch (err) {
      this.log("refreshSystemMetadata failed (TV likely offline):", (err as Error).message);
    }
  }

  private scheduleSystemReprobe(): void {
    this.systemReprobeTimer = this.homey.setTimeout(() => {
      void this.refreshSystemMetadata()
        .then(() => this.applyScreenStateCapability())
        .then(() => this.applyCurrentSourceCapability())
        .then(() => this.applyWatchModeCapability())
        .then(() => this.applyTvInputCapability())
        .finally(() => this.scheduleSystemReprobe());
    }, SYSTEM_REPROBE_INTERVAL_MS);
  }

  /**
   * Probes GET /screenstate to decide whether this TV exposes the
   * screen-only-off mode. Only writes the store flag; the capability
   * itself is added/removed by applyScreenStateCapability(). Called from
   * refreshSystemMetadata so the result lands alongside osType /
   * notifyChange support.
   */
  private async probeScreenStateSupport(): Promise<void> {
    // Always probe - no official endpoints-per-firmware matrix and a
    // firmware update could add the endpoint later. A failure is cheap
    // (single HTTPS call, ~10s timeout worst case) and recorded so the
    // hourly reprobe doesn't waste effort.
    try {
      const state = await this.api.getScreenState();
      const supported = typeof state?.screenstate === "string" && state.screenstate.length > 0;
      await this.setStoreValue(STORE_SCREEN_STATE_SUPPORTED, supported);
      if (supported && this.hasCapability(CAPABILITY_SCREEN_ON)) {
        const on = state.screenstate === "On" || state.screenstate === "screenOn";
        if (this.getCapabilityValue(CAPABILITY_SCREEN_ON) !== on) {
          await this.setCapabilityValue(CAPABILITY_SCREEN_ON, on);
        }
      }
    } catch (err) {
      if (err instanceof NotFoundError) {
        await this.setStoreValue(STORE_SCREEN_STATE_SUPPORTED, false);
      }
      // Other errors (transient offline / timeout): leave flag alone so
      // a working capability survives a TV-was-briefly-offline window.
    }
  }

  /**
   * Add or remove the screen_on capability based on the cached probe
   * result, and ensure the listener is registered while the capability
   * is present. Capability listeners are per-instance and don't survive
   * an app restart, so we must register once per onInit. The flag guards
   * against double-registration when this is also called from the hourly
   * probe.
   */
  private async applyScreenStateCapability(): Promise<void> {
    const supported = (this.getStoreValue(STORE_SCREEN_STATE_SUPPORTED) as boolean | null) ?? false;
    const present = this.hasCapability(CAPABILITY_SCREEN_ON);
    if (supported && !present) {
      await this.addCapability(CAPABILITY_SCREEN_ON).catch((err: Error) =>
        this.error(`addCapability(${CAPABILITY_SCREEN_ON}) failed:`, err),
      );
    } else if (!supported && present) {
      await this.removeCapability(CAPABILITY_SCREEN_ON).catch((err: Error) =>
        this.error(`removeCapability(${CAPABILITY_SCREEN_ON}) failed:`, err),
      );
      this.screenOnListenerRegistered = false;
      return;
    }
    if (this.hasCapability(CAPABILITY_SCREEN_ON) && !this.screenOnListenerRegistered) {
      this.registerCapabilityListener(CAPABILITY_SCREEN_ON, (value: boolean) =>
        this.onCapabilityScreenOnSet(value),
      );
      this.screenOnListenerRegistered = true;
    }
  }

  private async onCapabilityScreenOnSet(value: boolean): Promise<void> {
    try {
      await this.api.setScreenState(value ? "On" : "Off");
      this.logToReport(`Sent: screen ${value ? "on" : "off"}`);
    } catch (err) {
      this.error(`setScreenState(${value}) failed`, err);
      throw err;
    }
  }

  /**
   * Mirror of probeScreenStateSupport for /sources/current. Some firmwares
   * (notably MSAF_*) 404 on this endpoint - no point adding a capability the
   * TV can never fill. The probe runs at every refreshSystemMetadata so a
   * firmware update that adds the endpoint is picked up within the hourly
   * reprobe window.
   */
  private async probeCurrentSourceSupport(): Promise<void> {
    try {
      const value = await this.api.getCurrentSource();
      const supported = typeof value?.id === "string" && value.id.length > 0;
      await this.setStoreValue(STORE_CURRENT_SOURCE_SUPPORTED, supported);
    } catch (err) {
      // 404 = endpoint genuinely not on this firmware - record as
      // unsupported. Any other error (offline, parse error, timeout) is
      // transient or unrelated; keep the previous flag so we don't tear
      // down a working capability because the TV happened to be off.
      // Some Saphi firmwares 403 the sources endpoints permanently (#69).
      if (err instanceof NotFoundError || err instanceof ForbiddenError) {
        await this.setStoreValue(STORE_CURRENT_SOURCE_SUPPORTED, false);
      }
    }
  }

  /**
   * Add or remove the current_source capability based on the cached probe
   * result. No listener (read-only state capability) so simpler than
   * applyScreenStateCapability.
   */
  private async applyCurrentSourceCapability(): Promise<void> {
    const supported = (this.getStoreValue(STORE_CURRENT_SOURCE_SUPPORTED) as boolean | null) ?? false;
    const present = this.hasCapability(CAPABILITY_CURRENT_SOURCE);
    if (supported && !present) {
      await this.addCapability(CAPABILITY_CURRENT_SOURCE).catch((err: Error) =>
        this.error(`addCapability(${CAPABILITY_CURRENT_SOURCE}) failed:`, err),
      );
    } else if (!supported && present) {
      await this.removeCapability(CAPABILITY_CURRENT_SOURCE).catch((err: Error) =>
        this.error(`removeCapability(${CAPABILITY_CURRENT_SOURCE}) failed:`, err),
      );
    }
  }


  /** Android TVs without sources/current only tell, through /context, whether the tuner, an input or an app plays. */
  private async probeContextSupport(osType: string | null): Promise<void> {
    if (!osType?.startsWith("MSAF_")) {
      await this.setStoreValue(STORE_CONTEXT_SUPPORTED, false);
      return;
    }
    try {
      const context = await this.api.getContext();
      await this.setStoreValue(STORE_CONTEXT_SUPPORTED, typeof context?.level1 === "string");
    } catch (err) {
      if (err instanceof NotFoundError || err instanceof ForbiddenError) {
        await this.setStoreValue(STORE_CONTEXT_SUPPORTED, false);
      }
    }
  }

  /** A TV in standby can keep saying "On", so notifyChange has no change to report after power-on. */
  private refreshScreenState(attempt = 0): void {
    if (this.screenRefreshTimer) this.homey.clearTimeout(this.screenRefreshTimer);
    this.screenRefreshTimer = undefined;
    if (!this.hasCapability(CAPABILITY_SCREEN_ON) || attempt >= SCREEN_REFRESH_DELAYS_MS.length) return;
    const timer = this.homey.setTimeout(async () => {
      if (this.getCapabilityValue("onoff") !== true || this.getCapabilityValue(CAPABILITY_SCREEN_ON) === true) return;
      try {
        const state = await this.api.getScreenState();
        if (this.screenRefreshTimer !== timer) return;
        this.handleScreenStateChange("poll", state);
        if (state.screenstate !== "Off") return;
      } catch (err) {
        this.log("Reading the screen state failed:", (err as Error).message);
      }
      if (this.screenRefreshTimer === timer) this.refreshScreenState(attempt + 1);
    }, SCREEN_REFRESH_DELAYS_MS[attempt]);
    this.screenRefreshTimer = timer;
  }

  // --- playback state over ADB -------------------------------------------

  private async assertPlaybackPossible(host: string): Promise<void> {
    if (!this.isAndroidTv()) throw new Error(this.homey.__("error.playback_android_only"));
    const result = await this.checkAdbTrust(host);
    if (result.status === "trusted") return;
    this.logToReport(`Playback: not turned on, ADB ${result.status}: ${result.message ?? ""}`);
    const reason = result.status === "error" ? "unreachable" : result.status;
    throw new Error(this.homey.__(`error.playback_adb_${reason}`));
  }

  private async checkAdbTrust(host: string): Promise<import("./adb-report").AdbStatusResult> {
    const { checkAdb } = require("./adb-report") as typeof import("./adb-report");
    const { loadOrCreateAdbKey } = require("./adb-client") as typeof import("./adb-client");
    const { ADB_KEY_PATH, ADB_KEY_NAME } = require("./adb-switch") as typeof import("./adb-switch");
    return checkAdb({ host, key: loadOrCreateAdbKey(ADB_KEY_PATH, ADB_KEY_NAME) });
  }

  /** One failed request doesn't mean the TV is off. */
  private stopPlaybackIfUnreachable(): void {
    if (this.playbackWatcher?.isReporting || this.consecutivePollFailures < 2) return;
    const neverKnown = !this.playbackWatcher?.hasReported && this.getCapabilityValue(CAPABILITY_PLAYBACK_STATE) === null;
    if (neverKnown) this.stopPlaybackWatcher();
    else this.updatePlaybackWatcher(false);
  }

  private playbackWanted(): boolean {
    return this.deviceSettings.adbPlayback === true && this.isAndroidTv();
  }

  private async applyPlaybackCapability(): Promise<void> {
    const wanted = this.playbackWanted();
    for (const capabilityId of [CAPABILITY_PLAYBACK_STATE, CAPABILITY_SPEAKER_PLAYING]) {
      const present = this.hasCapability(capabilityId);
      if (wanted && !present) {
        await this.addCapability(capabilityId).catch((err: Error) =>
          this.error(`addCapability(${capabilityId}) failed:`, err),
        );
      } else if (!wanted && present) {
        await this.removeCapability(capabilityId).catch((err: Error) =>
          this.error(`removeCapability(${capabilityId}) failed:`, err),
        );
        this.registeredListeners.delete(capabilityId);
      }
    }
    this.registerFeatureListeners();
    this.showPlaying(this.getCapabilityValue(CAPABILITY_PLAYBACK_STATE) as PlaybackState | null);
  }

  async setPlaying(playing: boolean): Promise<void> {
    await this.sendKey(playing ? "Play" : "Pause");
    // The TV may ignore the key, for example on HDMI.
    if (this.playButtonTimer) this.homey.clearTimeout(this.playButtonTimer);
    this.playButtonTimer = this.homey.setTimeout(
      () => this.showPlaying(this.getCapabilityValue(CAPABILITY_PLAYBACK_STATE) as PlaybackState | null),
      PLAY_BUTTON_SETTLE_MS,
    );
  }

  private showPlaying(state: PlaybackState | null): void {
    if (!this.hasCapability(CAPABILITY_SPEAKER_PLAYING)) return;
    const playing = state === null ? null : state === "playing";
    if (this.getCapabilityValue(CAPABILITY_SPEAKER_PLAYING) === playing) return;
    this.setCapabilityValue(CAPABILITY_SPEAKER_PLAYING, playing).catch(this.error.bind(this));
  }

  private updatePlaybackWatcher(powerOn?: boolean): void {
    const on = powerOn ?? this.getCapabilityValue("onoff") === true;
    const shouldRun =
      this.playbackWanted() &&
      this.hasCapability(CAPABILITY_PLAYBACK_STATE) &&
      on &&
      !!this.deviceSettings.ipAddress;
    if (shouldRun) {
      if (this.playbackWatcher?.isRunning) return;
      const { PlaybackWatcher } = require("./adb-playback") as typeof import("./adb-playback");
      const { loadOrCreateAdbKey } = require("./adb-client") as typeof import("./adb-client");
      const { ADB_KEY_PATH, ADB_KEY_NAME } = require("./adb-switch") as typeof import("./adb-switch");
      this.playbackErrorCode = null;
      this.playbackErrors = 0;
      this.playbackWatcher = new PlaybackWatcher({
        host: this.deviceSettings.ipAddress,
        key: loadOrCreateAdbKey(ADB_KEY_PATH, ADB_KEY_NAME),
        onConnected: () => {
          if (this.playbackErrorCode !== null) this.logToReport("Playback: ADB connected again");
          this.playbackErrorCode = null;
          this.playbackErrors = 0;
        },
        onSnapshot: (snapshot) => this.setPlaybackState(snapshot.state, snapshot.app),
        onError: (error, retryInMs) => {
          if (error.code !== this.playbackErrorCode) {
            this.logToReport(`Playback: ADB ${error.code}: ${error.message} Retrying every ${retryInMs / 1000}s.`);
            this.playbackErrorCode = error.code;
          }
          this.playbackErrors += 1;
          const needsUser = error.code === "refused" || error.code === "rejected" || error.code === "tls";
          if (needsUser || this.playbackErrors >= PLAYBACK_MAX_ERRORS) this.setPlaybackState(null, null);
          this.stopPlaybackIfUnreachable();
        },
      });
      this.playbackWatcher.start();
      this.log("Playback: watching over ADB");
      return;
    }
    const wasWatching = this.playbackWatcher !== undefined;
    this.stopPlaybackWatcher();
    // Without a watcher, the value can still be from before the app restarted.
    const hasState = wasWatching || (this.getCapabilityValue(CAPABILITY_PLAYBACK_STATE) ?? null) !== null;
    if (powerOn === false && hasState) this.setPlaybackState("stopped", null);
    else if (wasWatching) this.setPlaybackState(null, null);
  }

  private stopPlaybackWatcher(): void {
    this.playbackWatcher?.stop();
    this.playbackWatcher = undefined;
  }

  private setPlaybackState(state: PlaybackState | null, app: string | null): void {
    if (!this.hasCapability(CAPABILITY_PLAYBACK_STATE)) return;
    if (this.getCapabilityValue(CAPABILITY_PLAYBACK_STATE) === state) return;
    this.logToReport(`Playback -> ${state ?? "unknown"}${app ? ` (${app})` : ""}`);
    this.setCapabilityValue(CAPABILITY_PLAYBACK_STATE, state).catch(this.error.bind(this));
    this.showPlaying(state);
    if (state === null) return;
    void this.driverApi()
      .triggerPlaybackStateChangedTrigger(this, { app: app ?? "" }, { state })
      .catch(this.error.bind(this));
  }

  private async applyWatchModeCapability(): Promise<void> {
    const wanted =
      this.getStoreValue(STORE_CONTEXT_SUPPORTED) === true &&
      this.getStoreValue(STORE_CURRENT_SOURCE_SUPPORTED) === false;
    const present = this.hasCapability(CAPABILITY_WATCH_MODE);
    if (wanted && !present) {
      await this.addCapability(CAPABILITY_WATCH_MODE).catch((err: Error) =>
        this.error(`addCapability(${CAPABILITY_WATCH_MODE}) failed:`, err),
      );
    } else if (!wanted && present) {
      await this.removeCapability(CAPABILITY_WATCH_MODE).catch((err: Error) =>
        this.error(`removeCapability(${CAPABILITY_WATCH_MODE}) failed:`, err),
      );
    }
  }

  // --- optional capabilities from /system's jsonfeatures ----------------

  private featureSupport(): Record<string, boolean | null> {
    return (this.getStoreValue(STORE_FEATURE_CAPABILITIES) as Record<string, boolean | null> | null) ?? {};
  }

  /** Removes capabilities for features the TV says it lacks (e.g. AmbiHue, recording), and restores them. */
  private async applyFeatureCapabilities(): Promise<void> {
    const { add, remove } = featureCapabilityChanges(this.featureSupport(), (id) => this.hasCapability(id));
    for (const capabilityId of remove) {
      this.log(`Removing ${capabilityId}: the TV doesn't report this feature`);
      await this.removeCapability(capabilityId).catch((err: Error) =>
        this.error(`removeCapability(${capabilityId}) failed:`, err),
      );
      this.registeredListeners.delete(capabilityId);
    }
    for (const capabilityId of add) {
      await this.addCapability(capabilityId).catch((err: Error) =>
        this.error(`addCapability(${capabilityId}) failed:`, err),
      );
    }
    this.registerFeatureListeners();
  }

  private registerFeatureListeners(): void {
    for (const [capabilityId, listener] of Object.entries(FEATURE_LISTENERS)) {
      if (!this.hasCapability(capabilityId) || this.registeredListeners.has(capabilityId)) continue;
      this.registerCapabilityListener(capabilityId, async (value: unknown) => { await listener(this, value); });
      this.registeredListeners.add(capabilityId);
    }
  }

  // --- settings menu: picture style and the Ambilight style list --------

  private menuCapabilities(): MenuCapabilities | null {
    return (this.getStoreValue(STORE_MENU_CAPABILITIES) as MenuCapabilities | null) ?? null;
  }

  private menuOption(options: MenuOption[] | undefined, id: string): MenuOption | undefined {
    return options?.find((o) => o.id === id && o.enumId >= 0);
  }

  /**
   * Reads which picture styles and Ambilight styles this TV offers. A 403/404
   * means the TV has no menu API; any other error keeps the last known result.
   */
  private async probeMenuCapabilities(): Promise<void> {
    let capabilities: MenuCapabilities;
    try {
      capabilities = extractMenuCapabilities(await this.api.getMenuStructure());
    } catch (err) {
      if (!(err instanceof NotFoundError || err instanceof ForbiddenError)) return;
      capabilities = { pictureStyle: null, ambilight: null };
    }
    if (JSON.stringify(capabilities) === JSON.stringify(this.menuCapabilities())) return;
    this.log(
      `Settings menu: picture style ${capabilities.pictureStyle?.options.length ?? 0} options, ` +
      `Ambilight style ${capabilities.ambilight?.options.length ?? 0} options`,
    );
    await this.setStoreValue(STORE_MENU_CAPABILITIES, capabilities);
  }

  private async applyMenuCapabilities(): Promise<void> {
    const menu = this.menuCapabilities();

    const picture = menu?.pictureStyle;
    if (picture && picture.options.length > 0) {
      if (!this.hasCapability(CAPABILITY_PICTURE_STYLE)) {
        await this.addCapability(CAPABILITY_PICTURE_STYLE).catch((err: Error) =>
          this.error(`addCapability(${CAPABILITY_PICTURE_STYLE}) failed:`, err),
        );
      }
      if (this.hasCapability(CAPABILITY_PICTURE_STYLE) && !this.pictureStyleListenerRegistered) {
        this.registerCapabilityListener(CAPABILITY_PICTURE_STYLE, (value: string) => this.setPictureStyle(value));
        this.pictureStyleListenerRegistered = true;
      }
      await this.applyInitialCapabilityValues(CAPABILITY_PICTURE_STYLE, picture.options);
    } else if (menu && this.hasCapability(CAPABILITY_PICTURE_STYLE)) {
      await this.removeCapability(CAPABILITY_PICTURE_STYLE).catch((err: Error) =>
        this.error(`removeCapability(${CAPABILITY_PICTURE_STYLE}) failed:`, err),
      );
      this.pictureStyleListenerRegistered = false;
    }

    // Without a menu the manifest's fixed Ambilight list stays in place.
    if (menu?.ambilight && this.hasCapability(CAPABILITY_AMBILIGHT_MODE)) {
      await this.applyInitialCapabilityValues(CAPABILITY_AMBILIGHT_MODE, menu.ambilight.options);
    }

    if (menu) await this.applySliderCapabilities(menu);
  }

  /** Ambilight brightness and saturation, with the range this TV reports. */
  private async applySliderCapabilities(menu: MenuCapabilities): Promise<void> {
    const sliders = this.featureSupport().ambilight_onoff === false ? {} : (menu.sliders ?? {});
    const applied = (this.getStoreValue(STORE_APPLIED_OPTIONS) as Record<string, string> | null) ?? {};
    for (const capabilityId of SLIDER_CAPABILITIES) {
      const slider = sliders[capabilityId];
      if (!slider) {
        if (this.hasCapability(capabilityId)) {
          await this.removeCapability(capabilityId).catch((err: Error) =>
            this.error(`removeCapability(${capabilityId}) failed:`, err),
          );
          this.registeredListeners.delete(capabilityId);
        }
        continue;
      }
      if (!this.hasCapability(capabilityId)) {
        await this.addCapability(capabilityId).catch((err: Error) =>
          this.error(`addCapability(${capabilityId}) failed:`, err),
        );
      }
      if (!this.hasCapability(capabilityId)) continue;
      const options = { min: slider.min, max: slider.max, step: slider.step, decimals: 0 };
      const signature = JSON.stringify(options);
      if (applied[capabilityId] !== signature) {
        await this.setCapabilityOptions(capabilityId, options)
          .then(() => this.setStoreValue(STORE_APPLIED_OPTIONS, {
            ...((this.getStoreValue(STORE_APPLIED_OPTIONS) as Record<string, string> | null) ?? {}),
            [capabilityId]: signature,
          }))
          .catch((err: Error) => this.error(`setCapabilityOptions(${capabilityId}) failed:`, err));
      }
      if (!this.registeredListeners.has(capabilityId)) {
        this.registerCapabilityListener(capabilityId, async (value: number) => { await this.setAmbilightSlider(capabilityId, value); });
        this.registeredListeners.add(capabilityId);
      }
    }
  }

  async setAmbilightSlider(capabilityId: string, value: number): Promise<void> {
    const slider = this.menuCapabilities()?.sliders?.[capabilityId];
    if (!slider || !this.hasCapability(capabilityId)) throw new Error(`This TV has no ${capabilityId}`);
    const clamped = snapSliderValue(slider, value);
    await this.api.setMenuSliderValue(slider.nodeId, clamped);
    this.logToReport(`Sent: ${capabilityId} ${clamped}`);
    await this.setCapabilityValue(capabilityId, clamped).catch(this.error.bind(this));
  }

  /** The full list until the first menu poll narrows it to what the TV allows. */
  private async applyInitialCapabilityValues(capabilityId: string, options: MenuOption[]): Promise<void> {
    const applied = (this.getStoreValue(STORE_APPLIED_OPTIONS) as Record<string, string> | null) ?? {};
    if (applied[capabilityId]) return;
    await this.applyMenuOptionValues(capabilityId, options);
  }

  private async applyAvailableOptions(menu: MenuCapabilities, values: MenuCurrentResponse): Promise<void> {
    const unavailable = new Set<string>();
    const lists: Array<[string, MenuOption[] | undefined]> = [
      [CAPABILITY_PICTURE_STYLE, this.hasCapability(CAPABILITY_PICTURE_STYLE) ? menu.pictureStyle?.options : undefined],
      [CAPABILITY_AMBILIGHT_MODE, this.hasCapability(CAPABILITY_AMBILIGHT_MODE) ? menu.ambilight?.options : undefined],
    ];
    for (const [capabilityId, options] of lists) {
      if (!options) continue;
      const available = availableOptions(options, values);
      for (const o of options) if (!available.includes(o)) unavailable.add(`${capabilityId}:${o.id}`);
      if (available.length > 0) await this.applyMenuOptionValues(capabilityId, available);
    }
    this.unavailableMenuOptions = unavailable;
  }

  /** Limits an enum capability to the options this TV offers. setCapabilityOptions is expensive, so only on change. */
  private async applyMenuOptionValues(capabilityId: string, options: MenuOption[]): Promise<void> {
    await this.applyCapabilityValues(capabilityId, options.map((o) => ({ id: o.id, title: this.capabilityValueTitle(capabilityId, o) })));
  }

  private async applyCapabilityValues(capabilityId: string, values: Array<{ id: string; title: Record<string, string> }>): Promise<void> {
    const applied = (this.getStoreValue(STORE_APPLIED_OPTIONS) as Record<string, string> | null) ?? {};
    const signature = JSON.stringify(values);
    if (applied[capabilityId] === signature) return;
    try {
      await this.setCapabilityOptions(capabilityId, { values });
      await this.setStoreValue(STORE_APPLIED_OPTIONS, { ...applied, [capabilityId]: signature });
      this.log(`${capabilityId} options: ${values.map((v) => v.id).join(", ")}`);
    } catch (err) {
      this.error(`setCapabilityOptions(${capabilityId}) failed:`, err);
    }
  }

  private capabilityValueTitle(capabilityId: string, option: MenuOption): Record<string, string> {
    const manifest = this.homey.manifest as { capabilities?: Record<string, { values?: Array<{ id: string; title: Record<string, string> }> }> };
    const known = manifest.capabilities?.[capabilityId]?.values?.find((v) => v.id === option.id);
    return known?.title ?? { en: option.fallbackTitle };
  }

  private optionName(capabilityId: string, option: MenuOption): string {
    const title = this.capabilityValueTitle(capabilityId, option);
    return title[this.homey.i18n.getLanguage()] ?? title.en ?? option.id;
  }

  /** For the flow card autocomplete. */
  getPictureStyleOptions(): Array<{ id: string; name: string }> {
    return (this.menuCapabilities()?.pictureStyle?.options ?? [])
      .filter((o) => !this.unavailableMenuOptions.has(`${CAPABILITY_PICTURE_STYLE}:${o.id}`))
      .map((o) => ({ id: o.id, name: this.optionName(CAPABILITY_PICTURE_STYLE, o) }));
  }

  /** For the flow card autocomplete: the TV's own styles, or the fixed list for TVs without the menu. */
  getAmbilightModeOptions(): Array<{ id: string; name: string }> {
    if (!this.hasCapability(CAPABILITY_AMBILIGHT_MODE)) return [];
    const menuOptions = this.menuCapabilities()?.ambilight?.options;
    if (menuOptions) {
      return menuOptions
        .filter((o) => !this.unavailableMenuOptions.has(`${CAPABILITY_AMBILIGHT_MODE}:${o.id}`))
        .map((o) => ({ id: o.id, name: this.optionName(CAPABILITY_AMBILIGHT_MODE, o) }));
    }
    const manifest = this.homey.manifest as { capabilities?: Record<string, { values?: Array<{ id: string; title: Record<string, string> }> }> };
    const language = this.homey.i18n.getLanguage();
    return (manifest.capabilities?.[CAPABILITY_AMBILIGHT_MODE]?.values ?? [])
      .map((v) => ({ id: v.id, name: v.title[language] ?? v.title.en ?? v.id }));
  }

  async setPictureStyle(id: string): Promise<void> {
    const option = this.menuOption(this.menuCapabilities()?.pictureStyle?.options, id);
    if (!option) throw new Error(`This TV has no picture style "${id}"`);
    await this.api.setMenuListValue(option.nodeId, option.enumId);
    this.logToReport(`Sent: picture style ${id}`);
    this.applyPictureStyle(option, "set");
  }

  private applyPictureStyle(option: MenuOption, source: StateChangeSource | "set"): void {
    const current = this.getCapabilityValue(CAPABILITY_PICTURE_STYLE) as string | null;
    if (current === option.id) return;
    this.log(`Picture style ${current ?? "?"} -> ${option.id} (${source})`);
    this.setCapabilityValue(CAPABILITY_PICTURE_STYLE, option.id).catch(this.error.bind(this));
    void this.driverApi()
      .triggerPictureStyleChangedTrigger(this, { style: this.optionName(CAPABILITY_PICTURE_STYLE, option) })
      .catch(this.error.bind(this));
  }

  menuNodesToPoll(): number[] {
    const menu = this.menuCapabilities();
    return menu ? menuNodesToRead(menu) : [];
  }

  handleMenuValues(source: StateChangeSource, values: MenuCurrentResponse): void {
    const menu = this.menuCapabilities();
    if (!menu) return;
    void this.applyAvailableOptions(menu, values).catch(this.error.bind(this));

    if (menu.pictureStyle && this.hasCapability(CAPABILITY_PICTURE_STYLE)) {
      const id = currentPictureStyle(menu.pictureStyle, values);
      const option = id ? menu.pictureStyle.options.find((o) => o.id === id) : undefined;
      if (option) this.applyPictureStyle(option, source);
    }

    for (const [capabilityId, slider] of Object.entries(menu.sliders ?? {})) {
      if (!this.hasCapability(capabilityId)) continue;
      const value = currentSliderValue(slider, values);
      const current = this.getCapabilityValue(capabilityId) as number | null;
      if (value != null && value !== current) {
        this.log(`${capabilityId} ${current ?? "?"} -> ${value} (${source})`);
        this.setCapabilityValue(capabilityId, value).catch(this.error.bind(this));
      }
    }

    if (menu.ambilight && this.hasCapability(CAPABILITY_AMBILIGHT_MODE)) {
      const mode = currentAmbilightMode(menu.ambilight, values);
      const current = this.getCapabilityValue(CAPABILITY_AMBILIGHT_MODE) as string | null;
      if (mode && mode !== current) {
        this.log(`Ambilight mode ${current ?? "?"} -> ${mode} (${source}, menu)`);
        this.setCapabilityValue(CAPABILITY_AMBILIGHT_MODE, mode).catch(this.error.bind(this));
        void this.driverApi()
          .triggerAmbilightModeChangedTrigger(this, { mode })
          .catch(this.error.bind(this));
      }
    }
  }

  private async migrateCapabilities(): Promise<void> {
    const features = this.featureSupport();
    for (const capability of NEW_CAPABILITIES) {
      if (features[capability] === false) continue;
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch((err: Error) =>
          this.error(`Failed to add capability ${capability}:`, err),
        );
      }
    }
    for (const capability of REMOVED_CAPABILITIES) {
      if (this.hasCapability(capability)) {
        await this.removeCapability(capability).catch((err: Error) =>
          this.error(`Failed to remove capability ${capability}:`, err),
        );
      }
    }
  }

  private registerCapabilityListeners(): void {
    this.registerMultipleCapabilityListener(
      Object.keys(KEY_CAPABILITY_TO_TV_KEY).filter((c) => !(c in FEATURE_LISTENERS)),
      async (capabilityValues: Record<string, unknown>) => {
        const [capability] = Object.keys(capabilityValues);
        const tvKey = KEY_CAPABILITY_TO_TV_KEY[capability];
        if (!tvKey) return;
        await this.sendKey(tvKey);
      },
      CAPABILITY_DEBOUNCE_MS,
    );

    this.registerCapabilityListener("onoff", (value: boolean) => this.onCapabilityOnOffSet(value));
    this.registerFeatureListeners();
    this.registerCapabilityListener("speaker_next", () => this.sendKey("Next"));
    this.registerCapabilityListener("speaker_prev", () => this.sendKey("Previous"));
    this.registerCapabilityListener("volume_up", () => this.sendKey("VolumeUp"));
    this.registerCapabilityListener("volume_down", () => this.sendKey("VolumeDown"));
    this.registerCapabilityListener("volume_mute", async (value: boolean) => {
      const scale = volumeScale(this.deviceSettings);
      const volume = this.getCapabilityValue("volume_set") as number | null;
      const tvVolume = volume === null ? Math.round(scale.max / 2) : toTvVolume(volume, scale);
      try {
        await this.api.setVolume(tvVolume, value);
        this.logToReport(`Sent: mute ${value ? "on" : "off"}`);
      } catch (err) {
        this.error(`volume_mute(${value}) failed`, err);
        throw err;
      }
    });
    this.registerCapabilityListener("volume_set", (value: number) =>
      this.setVolume(toTvVolume(value, volumeScale(this.deviceSettings))),
    );
  }

  /** TVs paired before 3.10.3 stay on the TV's own scale, so their Flows keep working (#124). */
  private async keepVolumeScale(): Promise<void> {
    if (this.getStoreValue(STORE_VOLUME_SCALE_CHOSEN)) return;
    const options = this.getCapabilityOptions("volume_set") as { max?: number } | undefined;
    if (options?.max !== undefined) {
      await this.setSettings({ volumePercentage: false });
      this.deviceSettings = { ...this.deviceSettings, volumePercentage: false };
    }
    await this.setStoreValue(STORE_VOLUME_SCALE_CHOSEN, true);
  }

  private async applyVolumeOptions(): Promise<void> {
    await this.setCapabilityOptions("volume_set", volumeOptions(volumeScale(this.deviceSettings)));
  }

  private async onCapabilityOnOffSet(value: boolean): Promise<void> {
    this.log(`Powering ${value ? "on" : "off"}`);
    const generation = ++this.wakeGeneration;
    const macs = this.getWakeMacs();
    if (value && macs.length > 0) {
      // In the background: waking can take ~20s, longer than a capability call should block.
      void this.wakeAndPowerOn(macs, generation);
      return;
    }
    try {
      await this.api.setPowerState(value);
      this.logToReport(`Sent: power ${value ? "on" : "off"}`);
    } catch (err) {
      this.error("setPowerState failed", err);
      throw err;
    }
  }

  private async wakeAndPowerOn(macs: string[], generation: number): Promise<void> {
    const log = (...args: unknown[]) => this.log("[wake]", ...args);
    const { outcome, attempt } = await wakeUntilReachable({
      probe: () => this.api.getPowerState(WAKE_PROBE_TIMEOUT_MS).then((s) => s.powerstate ?? "", () => null),
      powerOn: () => this.api.setPowerState(true),
      sendWake: () => sendMagicPackets(macs, this.deviceSettings.ipAddress, log),
      sleep: (ms) => new Promise<void>((resolve) => this.homey.setTimeout(resolve, ms)),
      isCancelled: () => generation !== this.wakeGeneration,
      attempts: WAKE_ATTEMPTS,
      intervalMs: WAKE_ATTEMPT_INTERVAL_MS,
    });
    if (outcome === "no-answer") {
      this.error(`[wake] TV did not answer after ${attempt} wake attempts; check that Wake-on-LAN is enabled on the TV`);
    } else {
      this.logToReport(`[wake] Power on: ${outcome} (attempt ${attempt})`);
    }
  }

  private getWakeMacs(): string[] {
    const stored = (this.getStoreValue(STORE_WAKE_MACS) as unknown[] | null) ?? [];
    return mergeMacs(stored, [this.deviceData.mac]);
  }

  private async refreshWakeInfo(): Promise<void> {
    const ip = this.deviceSettings.ipAddress;
    const log = (...args: unknown[]) => this.log("[wake]", ...args);
    const info = await resolveWakeInfo(
      () => this.homey.arp.getMAC(ip),
      () => this.api.getNetworkDevices(),
      log,
    );
    const macs = mergeMacs(info.macs, this.getWakeMacs());
    const previous = (this.getStoreValue(STORE_WAKE_MACS) as string[] | null) ?? [];
    if (macs.join() !== previous.join()) {
      log("Wake MACs:", macs.join(", ") || "none");
      await this.setStoreValue(STORE_WAKE_MACS, macs);
    }
    if (info.wakeOnLanEnabled !== null) {
      await this.setStoreValue(STORE_WAKE_ON_LAN_ENABLED, info.wakeOnLanEnabled);
    }
  }

  private async onCapabilityAmbiHueOnOffSet(value: boolean): Promise<void> {
    // Some firmwares expect the AmbiHue toggle as a menu setting update
    // rather than the HueLamp/power endpoint. Keep the legacy menu-item
    // path that was used before - POST to HueLamp/power doesn't actuate
    // on every model.
    try {
      await this.api.setSetting({
        values: [
          {
            value: {
              Nodeid: 2131230774,
              Controllable: "true",
              Available: "true",
              data: { value: value ? "true" : "false" },
            },
          },
        ],
      });
      this.logToReport(`Sent: AmbiHue ${value ? "on" : "off"} (menu setting)`);
    } catch (err) {
      this.error(`ambihue_onoff(${value}) failed`, err);
      throw err;
    }
  }

  setAmbiHueFromCapability(value: boolean): Promise<void> {
    return this.onCapabilityAmbiHueOnOffSet(value);
  }

  sendKeyFromCapability(capabilityId: string): Promise<void> {
    return this.sendKey(KEY_CAPABILITY_TO_TV_KEY[capabilityId]);
  }

  private async sendKey(key: string): Promise<void> {
    try {
      await this.api.sendKey(key);
      this.logToReport(`Sent: key ${key}`);
    } catch (err) {
      this.error(`sendKey(${key}) failed:`, err);
      throw err;
    }
  }

  private async setVolume(volume: number, mute = false): Promise<void> {
    try {
      await this.api.setVolume(volume, mute);
      this.logToReport(`Sent: volume ${volume}${mute ? " (muted)" : ""}`);
    } catch (err) {
      this.error(`setVolume(${volume}) failed:`, err);
      throw err;
    }
  }
}

module.exports = PhilipsTvDevice;
