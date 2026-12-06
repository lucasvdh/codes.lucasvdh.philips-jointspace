import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";

import { AdbError, AdbShellOptions, generateAdbKey } from "../drivers/philips-jointspace/adb-client";
import { checkAdb, parseAdbReport, readAdbSnapshot } from "../drivers/philips-jointspace/adb-report";

const key = generateAdbKey("homey-test");
const DUMP = fs.readFileSync(path.join(__dirname, "../../tests/fixtures/dumpsys-tv-input-tpm171e.txt"), "utf8");

const OUTPUT = [
  "=== properties",
  "[ro.product.model]: [TPM171E]",
  "[ro.build.version.release]: [8.0.0]",
  "[ro.tpvision.product.swversion]: [TPM171E_R.107.001.143.000]",
  "=== tv_input",
  DUMP,
  "=== activity",
  "    mResumedActivity: ActivityRecord{8b59571 u0 org.droidtv.playtv/.PlayTvActivity t39}",
  "=== playtv",
  "    versionName=8.0.0",
].join("\n");

test("the report output is split into properties, inputs, activity and PlayTv version", () => {
  const snapshot = parseAdbReport(OUTPUT);
  assert.deepEqual(snapshot.properties, {
    "ro.product.model": "TPM171E",
    "ro.build.version.release": "8.0.0",
    "ro.tpvision.product.swversion": "TPM171E_R.107.001.143.000",
  });
  assert.equal(snapshot.inputs?.length, 7);
  assert.ok(snapshot.inputIds?.includes("com.mediatek.tvinput/.hdmi.HDMIInputService/HDMI11000B"));
  assert.equal(new Set(snapshot.inputIds).size, snapshot.inputIds?.length);
  assert.equal(snapshot.foregroundActivity, "org.droidtv.playtv/.PlayTvActivity");
  assert.equal(snapshot.playTvVersion, "8.0.0");
});

test("the report and the status check never ask the TV to trust the key", async () => {
  const calls: AdbShellOptions[] = [];
  const shell = async (options: AdbShellOptions) => {
    calls.push(options);
    return OUTPUT;
  };
  assert.equal((await readAdbSnapshot({ host: "tv", key, shell })).status, "trusted");
  assert.deepEqual(await checkAdb({ host: "tv", key, shell }), { status: "trusted" });
  assert.ok(calls.every((c) => c.askToTrust === false));
});

test("ADB errors become a status instead of failing the report", async () => {
  const fail = (code: ConstructorParameters<typeof AdbError>[0]) => async () => {
    throw new AdbError(code, code);
  };
  assert.equal((await readAdbSnapshot({ host: "tv", key, shell: fail("rejected") })).status, "untrusted");
  assert.equal((await readAdbSnapshot({ host: "tv", key, shell: fail("refused") })).status, "off");
  assert.equal((await checkAdb({ host: "tv", key, shell: fail("unreachable") })).status, "unreachable");
  assert.equal((await checkAdb({ host: "tv", key, shell: fail("tls") })).status, "tls");
});
