import { test } from "node:test";
import assert from "node:assert/strict";

import { AdbError, AdbShellOptions, generateAdbKey } from "../drivers/philips-jointspace/adb-client";
import {
  parsePlaybackReport,
  PlaybackSnapshot,
  PlaybackWatcher,
  playbackWatchCommand,
  ReportSplitter,
} from "../drivers/philips-jointspace/adb-playback";

const key = generateAdbKey("homey-test");

// What the grep in playbackWatchCommand leaves of `dumpsys media_session` (Android 9).
const netflixSession = (state: number | string, active = true) => `
      package=com.netflix.ninja
      active=${active}
      state=PlaybackState {state=${state}, position=754000, buffered position=0, speed=1.0, updated=81234567, actions=3669711, custom actions=[], active item id=-1, error=null}
`;
const youtubeAudio =
  "  ID:47 -- type:android.media.AudioTrack -- u/pid:10093/5120 -- state:started -- attr:AudioAttributes: usage=USAGE_MEDIA content=CONTENT_TYPE_MOVIE flags=0x0 tags= bundle=null -- session:121";
const clickAudio =
  "  ID:12 -- type:android.media.SoundPool -- u/pid:1000/1288 -- state:started -- attr:AudioAttributes: usage=USAGE_ASSISTANCE_SONIFICATION content=CONTENT_TYPE_SONIFICATION flags=0x0 tags= bundle=null";

function report(sessions: string, audio = ""): string {
  return `\n${sessions}@@AUDIO\n${audio}\n`;
}

test("a playing media session is playing, with its app", () => {
  assert.deepEqual(parsePlaybackReport(report(netflixSession(3))), { state: "playing", app: "com.netflix.ninja" });
});

test("the Android 13+ state with its name is read too", () => {
  assert.equal(parsePlaybackReport(report(netflixSession("PLAYING(3)"))).state, "playing");
  assert.equal(parsePlaybackReport(report(netflixSession("PAUSED(2)"))).state, "paused");
  assert.equal(parsePlaybackReport(report(netflixSession("SKIPPING_TO_NEXT(10)"))).state, "playing");
  assert.equal(parsePlaybackReport(report(netflixSession("NONE(0)"), youtubeAudio)).state, "playing");
  assert.equal(parsePlaybackReport(report(netflixSession("STOPPED(1)"))).state, "stopped");
});

test("buffering and seeking count as playing", () => {
  for (const state of [4, 5, 6, 8, 10]) {
    assert.equal(parsePlaybackReport(report(netflixSession(state))).state, "playing", `state=${state}`);
  }
});

test("a paused session is paused", () => {
  assert.deepEqual(parsePlaybackReport(report(netflixSession(2))), { state: "paused", app: "com.netflix.ninja" });
});

test("stopped, none and error sessions are not playing", () => {
  for (const state of [0, 1, 7]) {
    assert.deepEqual(parsePlaybackReport(report(netflixSession(state))), { state: "stopped", app: null }, `state=${state}`);
  }
});

test("an inactive session's stale playing state is ignored", () => {
  assert.equal(parsePlaybackReport(report(netflixSession(3, false))).state, "stopped");
});

test("playing beats paused across sessions", () => {
  const sessions = `
      package=com.disney.disneyplus
      active=true
      state=PlaybackState {state=2, position=0}
      package=com.viaplay.android
      active=true
      state=PlaybackState {state=3, position=10}
`;
  assert.deepEqual(parsePlaybackReport(report(sessions)), { state: "playing", app: "com.viaplay.android" });
});

test("a session without a state line doesn't borrow the next one's", () => {
  const sessions = `
      package=com.google.android.katniss
      active=true
      package=com.netflix.ninja
      active=true
      state=PlaybackState {state=3, position=1}
`;
  assert.deepEqual(parsePlaybackReport(report(sessions)), { state: "playing", app: "com.netflix.ninja" });
});

test("media audio without a session counts as playing", () => {
  assert.deepEqual(parsePlaybackReport(report("", youtubeAudio)), { state: "playing", app: null });
});

// Philips 55OLED804 with KPN live TV (newer Android format); KPN has no media session.
const kpnPlayer = (state: string) =>
  `  AudioPlaybackConfiguration piid:135 deviceId:2 type:android.media.AudioTrack u/pid:10127/13338 state:${state} attr:AudioAttributes: usage=USAGE_MEDIA content=CONTENT_TYPE_UNKNOWN flags=0xA00 tags= bundle=null sessionId:129`;

test("a started media player in the newer AudioPlaybackConfiguration format counts as playing", () => {
  assert.deepEqual(parsePlaybackReport(report("", kpnPlayer("started"))), { state: "playing", app: null });
});

test("a paused or idle player in the newer format doesn't count", () => {
  assert.equal(parsePlaybackReport(report("", kpnPlayer("paused"))).state, "stopped");
  assert.equal(parsePlaybackReport(report("", kpnPlayer("idle"))).state, "stopped");
});

// NPO Start menu on the 55OLED804: the session says "none" while the menu preview has an audio player running.
const npoSession = (state: number) => `
      ownerPid=19461, ownerUid=10125, userId=0
      package=nl.uitzendinggemist
      active=true
      state=PlaybackState {state=${state}, position=0, buffered position=0, speed=0.0, updated=28007502, actions=7339653, custom actions=[], active item id=0, error=null}
`;
const npoPlayer =
  "  AudioPlaybackConfiguration piid:8895 deviceId:2 type:android.media.AudioTrack u/pid:10125/19461 state:started attr:AudioAttributes: usage=USAGE_MEDIA content=CONTENT_TYPE_MOVIE flags=0xA00 tags= bundle=null sessionId:8897";

test("an app whose live session says it isn't playing doesn't count through its audio player", () => {
  assert.deepEqual(parsePlaybackReport(report(npoSession(0), npoPlayer)), { state: "stopped", app: null });
});

test("that app's own session still says playing when it plays", () => {
  assert.deepEqual(parsePlaybackReport(report(npoSession(3), npoPlayer)), { state: "playing", app: "nl.uitzendinggemist" });
});

test("another app's audio still counts next to a session that says none (KPN beside an idle NPO session)", () => {
  assert.deepEqual(parsePlaybackReport(report(npoSession(0), kpnPlayer("started"))), { state: "playing", app: null });
});

test("an inactive session doesn't silence its app's audio", () => {
  const inactive = npoSession(0).replace("active=true", "active=false");
  assert.equal(parsePlaybackReport(report(inactive, npoPlayer)).state, "playing");
});

test("UI sounds and event log lines don't count as playing", () => {
  const eventLog = "12-19 14:00:25:937 player piid:135 state:started DeviceId:0 usage=USAGE_MEDIA";
  assert.deepEqual(parsePlaybackReport(report("", `${clickAudio}\n${eventLog}`)), { state: "stopped", app: null });
});

test("a paused session wins over running audio", () => {
  assert.equal(parsePlaybackReport(report(netflixSession(2), youtubeAudio)).state, "paused");
});

test("nothing at all is stopped", () => {
  assert.deepEqual(parsePlaybackReport(report("")), { state: "stopped", app: null });
});

// What `dumpsys activity activities | grep -m1 -E 'mResumedActivity|topResumedActivity'` gives on the 55OLED804 (Android 9).
const top = (pkg: string, activity = ".MainActivity") => `@@TOP\n    mResumedActivity: ActivityRecord{621aa63 u0 ${pkg}/${activity} t4000}\n`;

test("a trailer on the home screen doesn't count as playing", () => {
  const home = top("com.google.android.tvlauncher");
  assert.deepEqual(parsePlaybackReport(report(netflixSession(3)) + home), { state: "stopped", app: null });
  assert.deepEqual(parsePlaybackReport(report("", youtubeAudio) + home), { state: "stopped", app: null });
});

test("playback with an app in front still counts, and the audio part ends at the foreground line", () => {
  assert.deepEqual(parsePlaybackReport(report(netflixSession(3)) + top("com.netflix.ninja")), { state: "playing", app: "com.netflix.ninja" });
  assert.deepEqual(parsePlaybackReport(report("", clickAudio) + top("com.netflix.ninja")), { state: "stopped", app: null });
  assert.deepEqual(parsePlaybackReport(report("", youtubeAudio) + top("nl.kpn.itv", ".ui.PlayerActivity")), { state: "playing", app: null });
});

test("the Android 11+ foreground line (topResumedActivity) is read too", () => {
  const home = "@@TOP\n    topResumedActivity=ActivityRecord{3f2a1b0 u0 com.google.android.apps.tv.launcherx/.home.HomeActivity t12}\n";
  assert.deepEqual(parsePlaybackReport(report(netflixSession(3)) + home), { state: "stopped", app: null });
  const netflix = "@@TOP\n    topResumedActivity=ActivityRecord{3f2a1b0 u0 com.netflix.ninja/.MainActivity t13}\n";
  assert.deepEqual(parsePlaybackReport(report(netflixSession(3)) + netflix), { state: "playing", app: "com.netflix.ninja" });
});

test("a report without the foreground line is read as before", () => {
  assert.deepEqual(parsePlaybackReport(report(netflixSession(2))), { state: "paused", app: "com.netflix.ninja" });
});

test("the command loops, reports both dumps and keeps the event log out", () => {
  const command = playbackWatchCommand(1);
  assert.match(command, /^while :; do .* done$/);
  assert.match(command, /dumpsys media_session 2>\/dev\/null \| grep -E 'ownerUid=\|package=/);
  assert.match(command, /dumpsys audio 2>\/dev\/null \| grep -E '\(ID:\[0-9\]\+ \|AudioPlaybackConfiguration piid:\[0-9\]\+ \)\.\*state:started'/);
  assert.match(command, /echo @@TOP; dumpsys activity activities 2>\/dev\/null \| grep -m1 -E 'mResumedActivity\|topResumedActivity'; echo @@END;/);
  assert.match(command, /sleep 1;/);
});

test("the splitter joins reports cut across chunks and drops partial leading output", () => {
  const splitter = new ReportSplitter();
  const full = `half a report@@END\n@@SESSIONS${netflixSession(3)}@@AUDIO\n@@END\n@@SESSIONS\n@@AUDIO\n@@END\n`;
  const out: string[] = [];
  for (let i = 0; i < full.length; i += 7) out.push(...splitter.push(full.slice(i, i + 7)));
  assert.equal(out.length, 2);
  assert.equal(parsePlaybackReport(out[0]).state, "playing");
  assert.equal(parsePlaybackReport(out[1]).state, "stopped");
});

/** A shell that hands its options to the test, which plays the TV. */
function fakeShell() {
  const calls: Array<{ options: AdbShellOptions; resolve: (v: string) => void; reject: (e: Error) => void }> = [];
  const shell = (options: AdbShellOptions) =>
    new Promise<string>((resolve, reject) => {
      calls.push({ options, resolve, reject });
      options.signal?.addEventListener("abort", () => reject(new AdbError("closed", "Stopped.")));
    });
  return { shell, calls };
}

const emit = (options: AdbShellOptions, sessions: string) =>
  options.onOutput?.(`@@SESSIONS${sessions}@@AUDIO\n@@END\n`);

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("the watcher reports changes only, without asking the TV to trust it", async () => {
  const { shell, calls } = fakeShell();
  const snapshots: PlaybackSnapshot[] = [];
  let connected = 0;
  const watcher = new PlaybackWatcher({
    host: "tv",
    key,
    shell,
    onSnapshot: (s) => snapshots.push(s),
    onError: () => assert.fail("no error expected"),
    onConnected: () => connected++,
  });
  watcher.start();
  assert.equal(calls.length, 1);
  const { options } = calls[0];
  assert.equal(options.askToTrust, false);
  assert.ok(options.onOutput);
  emit(options, "");
  emit(options, "");
  emit(options, netflixSession(3));
  emit(options, netflixSession(3));
  emit(options, netflixSession(2));
  assert.deepEqual(
    snapshots.map((s) => s.state),
    ["stopped", "playing", "paused"],
  );
  assert.equal(connected, 1);
  watcher.stop();
  await tick();
  assert.equal(calls.length, 1, "stop() must not reconnect");
});

test("the watcher reconnects quickly after a dropped shell and reports the state again", async () => {
  const { shell, calls } = fakeShell();
  const snapshots: string[] = [];
  const errors: Array<[string, number]> = [];
  const watcher = new PlaybackWatcher({
    host: "tv",
    key,
    shell,
    retryMs: 5,
    onSnapshot: (s) => snapshots.push(s.state),
    onError: (e, retry) => errors.push([e.code, retry]),
  });
  watcher.start();
  emit(calls[0].options, netflixSession(3));
  calls[0].reject(new AdbError("timeout", "The TV stopped sending the command's output."));
  await tick(20);
  assert.deepEqual(errors, [["timeout", 5]]);
  assert.equal(calls.length, 2);
  emit(calls[1].options, netflixSession(3));
  assert.deepEqual(snapshots, ["playing", "playing"]);
  watcher.stop();
});

test("the watcher waits longer when the TV refuses or doesn't trust Homey", async () => {
  const { shell, calls } = fakeShell();
  const errors: Array<[string, number]> = [];
  const watcher = new PlaybackWatcher({
    host: "tv",
    key,
    shell,
    retryMs: 5,
    slowRetryMs: 60_000,
    onSnapshot: () => undefined,
    onError: (e, retry) => errors.push([e.code, retry]),
  });
  watcher.start();
  calls[0].reject(new AdbError("rejected", "The TV doesn't know this key yet."));
  await tick(20);
  assert.deepEqual(errors, [["rejected", 60_000]]);
  assert.equal(calls.length, 1);
  watcher.stop();
});

test("the watcher knows whether reports are coming in, and can be stopped from onError", async () => {
  const { shell, calls } = fakeShell();
  const watcher: PlaybackWatcher = new PlaybackWatcher({
    host: "tv",
    key,
    shell,
    retryMs: 5,
    onSnapshot: () => undefined,
    onError: () => {
      assert.equal(watcher.isReporting, false);
      watcher.stop();
    },
  });
  watcher.start();
  assert.equal(watcher.hasReported, false);
  emit(calls[0].options, netflixSession(3));
  assert.equal(watcher.isReporting, true);
  calls[0].reject(new AdbError("closed", "gone"));
  await tick(20);
  assert.equal(watcher.hasReported, true);
  assert.equal(calls.length, 1);
});
