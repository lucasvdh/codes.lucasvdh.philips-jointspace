import { test } from "node:test";
import assert from "node:assert/strict";

import { amStartFailed, selectUriCommand, switchInputOverAdb, viewCommand } from "../drivers/philips-jointspace/adb-switch";
import type { AdbShellOptions } from "../drivers/philips-jointspace/adb-client";
import { AdbError } from "../drivers/philips-jointspace/adb-client";

const KEY = { privateKeyPem: "", publicKey: "" } as never;
const HDMI = "com.mediatek.tis/.HdmiInputService/HW4";

test("the commands carry the input's passthrough URI, quoted for the shell", () => {
  assert.equal(
    selectUriCommand(HDMI),
    "am start -a org.droidtv.playtv.SELECTURI -n org.droidtv.playtv/.PlayTvActivity --es uri 'content://android.media.tv/passthrough/com.mediatek.tis%2F.HdmiInputService%2FHW4' 2>&1",
  );
  assert.match(viewCommand(HDMI), /^am start -a android\.intent\.action\.VIEW -d 'content:\/\/android\.media\.tv\/passthrough\/com\.mediatek\.tis%2F/);
  assert.ok(selectUriCommand("a'b").endsWith(`--es uri 'content://android.media.tv/passthrough/a'\\''b' 2>&1`));
});

test("am start output tells whether it worked", () => {
  assert.equal(amStartFailed("Starting: Intent { act=org.droidtv.playtv.SELECTURI cmp=org.droidtv.playtv/.PlayTvActivity (has extras) }"), false);
  assert.equal(amStartFailed("Starting: Intent { ... }\nError: Activity class {org.droidtv.playtv/org.droidtv.playtv.PlayTvActivity} does not exist."), true);
  assert.equal(amStartFailed("Starting: Intent { ... }\nError: Activity not started, unable to resolve Intent { ... }"), true);
  // PlayTv already in front: the intent still arrives (seen on a TPM171E).
  assert.equal(amStartFailed("Starting: Intent { ... }\nWarning: Activity not started, its current task has been brought to the front"), false);
  assert.equal(amStartFailed("Warning: Activity not started, intent has been delivered to currently running top-most instance."), false);
  assert.equal(amStartFailed("java.lang.SecurityException: Permission Denial: starting Intent"), true);
});

function fakeShell(outputs: string[]) {
  const commands: AdbShellOptions[] = [];
  const shell = async (options: AdbShellOptions) => {
    commands.push(options);
    const next = outputs.shift();
    if (next === undefined) throw new Error("no more output");
    return next;
  };
  return { shell, commands };
}

test("SELECTURI is tried first and never asks the TV to trust Homey", async () => {
  const { shell, commands } = fakeShell(["Starting: Intent { act=org.droidtv.playtv.SELECTURI }\n"]);
  const result = await switchInputOverAdb({ host: "tv", key: KEY, inputId: HDMI, shell });
  assert.deepEqual(result, { method: "selecturi", output: "Starting: Intent { act=org.droidtv.playtv.SELECTURI }" });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].askToTrust, false);
});

test("when the TV has no SELECTURI activity, the standard VIEW intent is used", async () => {
  const { shell, commands } = fakeShell([
    "Starting: Intent { ... }\nError: Activity class {org.droidtv.playtv/org.droidtv.playtv.PlayTvActivity} does not exist.",
    "Starting: Intent { act=android.intent.action.VIEW dat=content://android.media.tv/... }",
  ]);
  const result = await switchInputOverAdb({ host: "tv", key: KEY, inputId: HDMI, shell });
  assert.equal(result.method, "view");
  assert.equal(commands.length, 2);
  assert.match(commands[1].command, /android\.intent\.action\.VIEW/);
});

test("when neither intent starts, the error says what the TV answered", async () => {
  const { shell } = fakeShell(["Error: Activity class {x} does not exist.", "Error: Activity not started, unable to resolve Intent"]);
  await assert.rejects(
    switchInputOverAdb({ host: "tv", key: KEY, inputId: HDMI, shell }),
    (e: AdbError) => e.code === "protocol" && /does not exist/.test(e.message) && /unable to resolve/.test(e.message),
  );
});

test("an ADB connection failure is passed on, so the app can fall back to JointSpace", async () => {
  const shell = async () => { throw new AdbError("rejected", "not trusted"); };
  await assert.rejects(switchInputOverAdb({ host: "tv", key: KEY, inputId: HDMI, shell }), (e: AdbError) => e.code === "rejected");
});
