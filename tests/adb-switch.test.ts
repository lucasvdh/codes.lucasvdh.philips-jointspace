import { test } from "node:test";
import assert from "node:assert/strict";

import { amStartFailed, switchInputOverAdb, viewCommand } from "../drivers/philips-jointspace/adb-switch";
import type { AdbShellOptions } from "../drivers/philips-jointspace/adb-client";
import { AdbError } from "../drivers/philips-jointspace/adb-client";

const KEY = { privateKeyPem: "", publicKey: "" } as never;
const HDMI = "com.mediatek.tis/.HdmiInputService/HW4";

test("the ADB command is VIEW with the passthrough URI as data, as on 2023 Google TVs", () => {
  assert.equal(
    viewCommand(HDMI),
    "am start -a android.intent.action.VIEW -d 'content://android.media.tv/passthrough/com.mediatek.tis%2F.HdmiInputService%2FHW4' -n org.droidtv.playtv/.PlayTvActivity -f 0x10000000 2>&1",
  );
  assert.ok(viewCommand("a'b").includes(`-d 'content://android.media.tv/passthrough/a'\\''b'`));
});

test("am start output tells whether it worked", () => {
  assert.equal(amStartFailed("Starting: Intent { act=android.intent.action.VIEW }"), false);
  // PlayTv already in front: the intent still arrives (seen on a TPM171E).
  assert.equal(amStartFailed("Starting: Intent { ... }\nWarning: Activity not started, its current task has been brought to the front"), false);
  assert.equal(amStartFailed("Starting: Intent { ... }\nError: Activity class {org.droidtv.playtv/org.droidtv.playtv.PlayTvActivity} does not exist."), true);
  assert.equal(amStartFailed("Error: Activity not started, unable to resolve Intent { ... }"), true);
  assert.equal(amStartFailed("java.lang.SecurityException: Permission Denial: starting Intent"), true);
});

test("switching over ADB never asks the TV to trust Homey and passes on what the TV said", async () => {
  const commands: AdbShellOptions[] = [];
  const output = await switchInputOverAdb({
    host: "tv", key: KEY, inputId: HDMI,
    shell: async (o) => { commands.push(o); return "Starting: Intent { act=android.intent.action.VIEW }\n"; },
  });
  assert.equal(output, "Starting: Intent { act=android.intent.action.VIEW }");
  assert.equal(commands.length, 1);
  assert.equal(commands[0].askToTrust, false);
});

test("an input the TV can't start is an error with the TV's answer", async () => {
  await assert.rejects(
    switchInputOverAdb({ host: "tv", key: KEY, inputId: HDMI, shell: async () => "Starting: Intent { }\nError: Activity class {x} does not exist." }),
    (e: AdbError) => e.code === "protocol" && /does not exist/.test(e.message),
  );
});
