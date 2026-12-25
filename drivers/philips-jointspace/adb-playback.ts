// JointSpace has no playback state; Android's media sessions do. One ADB shell stays open and keeps reporting,
// so there is no new handshake for every check.
import { AdbError, AdbKey, adbShell, AdbShellOptions } from "./adb-client";

export type PlaybackState = "playing" | "paused" | "stopped";

export interface PlaybackSnapshot {
  state: PlaybackState;
  /** null when audio decided the state, or nothing plays. */
  app: string | null;
}

const SESSIONS_MARK = "@@SESSIONS";
const AUDIO_MARK = "@@AUDIO";
const TOP_MARK = "@@TOP";
const END_MARK = "@@END";

// Home screens play trailers by themselves; that doesn't count as playing.
const LAUNCHER_PACKAGES = new Set([
  "com.google.android.tvlauncher",
  "com.google.android.apps.tv.launcherx",
  "com.google.android.leanbacklauncher",
]);

export const PLAYBACK_REPORT_INTERVAL_S = 2;

// The audio players are for apps without a media session (KPN). Android 9-10 print "ID:31 -- ... state:started",
// newer versions "AudioPlaybackConfiguration piid:135 ... state:started".
export function playbackWatchCommand(intervalS = PLAYBACK_REPORT_INTERVAL_S): string {
  return [
    "while :; do",
    `echo ${SESSIONS_MARK};`,
    "dumpsys media_session 2>/dev/null | grep -E 'ownerUid=|package=|active=|state=PlaybackState';",
    `echo ${AUDIO_MARK};`,
    "dumpsys audio 2>/dev/null | grep -E '(ID:[0-9]+ |AudioPlaybackConfiguration piid:[0-9]+ ).*state:started';",
    `echo ${TOP_MARK};`,
    "dumpsys activity activities 2>/dev/null | grep -m1 -E 'mResumedActivity|topResumedActivity';",
    `echo ${END_MARK};`,
    `sleep ${intervalS};`,
    "done",
  ].join(" ");
}

// Android 13+ prints "state=PLAYING(3)" instead of "state=3".
const SESSION_STATE = /state=PlaybackState \{state=(?:[A-Z_]+\()?(\d+)/;

// 3 playing, 4 fast forwarding, 5 rewinding, 6 buffering, 8 connecting, 9-11 skipping.
const PLAYING_STATES = new Set([3, 4, 5, 6, 8, 9, 10, 11]);
const PAUSED_STATE = 2;

interface Session {
  app: string;
  uid: number | null;
  active: boolean | null;
  state: number | null;
}

export function parsePlaybackReport(report: string): PlaybackSnapshot {
  const audioAt = report.indexOf(AUDIO_MARK);
  const sessionsPart = audioAt >= 0 ? report.slice(0, audioAt) : report;
  const topAt = report.indexOf(TOP_MARK);
  const audioPart = audioAt >= 0 ? report.slice(audioAt + AUDIO_MARK.length, topAt > audioAt ? topAt : undefined) : "";
  if (topAt >= 0 && LAUNCHER_PACKAGES.has(foregroundApp(report.slice(topAt + TOP_MARK.length)) ?? "")) {
    return { state: "stopped", app: null };
  }

  const sessions: Session[] = [];
  // ownerUid is printed just before the session's package.
  let ownerUid: number | null = null;
  for (const line of sessionsPart.split("\n")) {
    const owner = /ownerUid=(\d+)/.exec(line);
    if (owner) {
      ownerUid = Number(owner[1]);
      continue;
    }
    const pkg = /^\s*package=(\S+)/.exec(line);
    if (pkg) {
      sessions.push({ app: pkg[1], uid: ownerUid, active: null, state: null });
      ownerUid = null;
      continue;
    }
    const current = sessions[sessions.length - 1];
    if (!current) continue;
    const active = /^\s*active=(true|false)/.exec(line);
    if (active) current.active = active[1] === "true";
    const state = SESSION_STATE.exec(line);
    if (state) current.state = Number(state[1]);
  }

  // An inactive session's state can be stale.
  const live = sessions.filter((s) => s.active !== false);
  const playing = live.find((s) => s.state !== null && PLAYING_STATES.has(s.state));
  if (playing) return { state: "playing", app: playing.app };
  const paused = live.find((s) => s.state === PAUSED_STATE);
  if (paused) return { state: "paused", app: paused.app };

  // NPO Start keeps an audio player for its menu preview while its session says "none", so an app whose
  // session reports a state doesn't count through its audio.
  const reportingUids = new Set(live.filter((s) => s.state !== null && s.uid !== null).map((s) => s.uid));
  const mediaAudio = audioPart.split("\n").some((line) => {
    if (!/(\bID:\d+ |AudioPlaybackConfiguration piid:\d+ ).*state:started/.test(line)) return false;
    if (!/usage=USAGE_MEDIA\b/.test(line)) return false;
    const uid = /u\/pid:(\d+)\//.exec(line);
    return !(uid && reportingUids.has(Number(uid[1])));
  });
  if (mediaAudio) return { state: "playing", app: null };
  return { state: "stopped", app: null };
}

// Android 9-10 print mResumedActivity, Android 11+ topResumedActivity.
function foregroundApp(text: string): string | null {
  return /(?:mResumedActivity: |topResumedActivity=)ActivityRecord\{\S+ u\d+ ([^\s/]+)\//.exec(text)?.[1] ?? null;
}

export class ReportSplitter {
  private buffer = "";

  push(text: string): string[] {
    this.buffer += text;
    const reports: string[] = [];
    let end = this.buffer.indexOf(END_MARK);
    while (end >= 0) {
      const chunk = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + END_MARK.length);
      const start = chunk.lastIndexOf(SESSIONS_MARK);
      if (start >= 0) reports.push(chunk.slice(start + SESSIONS_MARK.length));
      end = this.buffer.indexOf(END_MARK);
    }
    if (this.buffer.length > 64 * 1024) this.buffer = "";
    return reports;
  }
}

export function sameSnapshot(a: PlaybackSnapshot | null, b: PlaybackSnapshot | null): boolean {
  return a?.state === b?.state && a?.app === b?.app;
}

export interface PlaybackWatcherOptions {
  host: string;
  key: AdbKey;
  /** Also called with the first report after reconnecting. */
  onSnapshot: (snapshot: PlaybackSnapshot) => void;
  onError: (error: AdbError, retryInMs: number) => void;
  onConnected?: () => void;
  shell?: (options: AdbShellOptions) => Promise<string>;
  silenceTimeoutMs?: number;
  retryMs?: number;
  /** For errors the user has to solve: debugging off, key not accepted. */
  slowRetryMs?: number;
}

const SLOW_RETRY_CODES = new Set(["refused", "rejected", "tls"]);

export class PlaybackWatcher {
  private controller?: AbortController;
  private retryTimer?: NodeJS.Timeout;
  private running = false;
  private last: PlaybackSnapshot | null = null;
  private reporting = false;
  private reported = false;

  constructor(private readonly options: PlaybackWatcherOptions) {}

  get isRunning(): boolean {
    return this.running;
  }

  get isReporting(): boolean {
    return this.reporting;
  }

  get hasReported(): boolean {
    return this.reported;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.controller?.abort();
    this.controller = undefined;
    this.last = null;
    this.reporting = false;
  }

  private connect(): void {
    if (!this.running) return;
    const controller = new AbortController();
    this.controller = controller;
    const splitter = new ReportSplitter();
    this.last = null;
    const shell = this.options.shell ?? adbShell;
    shell({
      host: this.options.host,
      key: this.options.key,
      command: playbackWatchCommand(),
      askToTrust: false,
      timeoutMs: this.options.silenceTimeoutMs ?? 8_000,
      signal: controller.signal,
      onOutput: (text) => {
        for (const report of splitter.push(text)) {
          if (!this.reporting) {
            this.reporting = true;
            this.reported = true;
            this.options.onConnected?.();
          }
          const snapshot = parsePlaybackReport(report);
          if (sameSnapshot(snapshot, this.last)) continue;
          this.last = snapshot;
          this.options.onSnapshot(snapshot);
        }
      },
    })
      .then(() => new AdbError("closed", "The TV ended the playback shell."))
      .catch((err: unknown) => (err instanceof AdbError ? err : new AdbError("protocol", (err as Error).message)))
      .then((error) => {
        if (!this.running || controller.signal.aborted) return;
        this.reporting = false;
        const retryInMs = SLOW_RETRY_CODES.has(error.code)
          ? this.options.slowRetryMs ?? 60_000
          : this.options.retryMs ?? 3_000;
        this.options.onError(error, retryInMs);
        // onError may have stopped the watcher.
        if (!this.running) return;
        this.retryTimer = setTimeout(() => this.connect(), retryInMs);
      });
  }
}
