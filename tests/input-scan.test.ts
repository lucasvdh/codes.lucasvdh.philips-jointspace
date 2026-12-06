import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";

import { AdbError, AdbShellOptions, generateAdbKey } from "../drivers/philips-jointspace/adb-client";
import { scanTvInputs, ScanStage } from "../drivers/philips-jointspace/input-scan";

const key = generateAdbKey("homey-test");
const DUMP = fs.readFileSync(path.join(__dirname, "../../tests/fixtures/dumpsys-tv-input-tpm171e.txt"), "utf8");

test("a confirmation just after the timeout is picked up by the retry", async () => {
  const calls: AdbShellOptions[] = [];
  const stages: ScanStage[] = [];
  const inputs = await scanTvInputs({
    host: "tv",
    key,
    onStage: (s) => stages.push(s),
    shell: async (options) => {
      calls.push(options);
      if (calls.length === 1) throw new AdbError("timeout", "late");
      return DUMP;
    },
  });
  assert.equal(inputs.length, 7);
  assert.equal(calls[1].askToTrust, false);
  assert.deepEqual(stages, ["retrying"]);
});

test("without a confirmation the timeout is reported, not the retry's refusal", async () => {
  await assert.rejects(
    scanTvInputs({
      host: "tv",
      key,
      shell: async (options) => {
        throw options.askToTrust === false ? new AdbError("rejected", "unknown key") : new AdbError("timeout", "nobody confirmed");
      },
    }),
    (e: AdbError) => e.code === "timeout",
  );
});

test("a refusal is not retried", async () => {
  let calls = 0;
  await assert.rejects(
    scanTvInputs({ host: "tv", key, shell: async () => { calls++; throw new AdbError("rejected", "no"); } }),
    (e: AdbError) => e.code === "rejected",
  );
  assert.equal(calls, 1);
});

test("a dump without inputs is an error", async () => {
  await assert.rejects(scanTvInputs({ host: "tv", key, shell: async () => "nothing here" }), (e: AdbError) => e.code === "protocol");
});

test("a confirmation on a connection the TV leaves hanging is picked up by a new connection", async () => {
  const trustedCalls: AdbShellOptions[] = [];
  let mainAborted = false;
  const inputs = await scanTvInputs({
    host: "tv",
    key,
    pollIntervalMs: 5,
    shell: (options) => {
      if (options.askToTrust === false) {
        trustedCalls.push(options);
        return trustedCalls.length < 3 ? Promise.reject(new AdbError("rejected", "not yet")) : Promise.resolve(DUMP);
      }
      options.onStage?.("connecting");
      options.onStage?.("confirm-on-tv");
      return new Promise((_, reject) =>
        options.signal?.addEventListener("abort", () => {
          mainAborted = true;
          reject(new AdbError("closed", "Stopped."));
        }),
      );
    },
  });
  assert.equal(inputs.length, 7);
  assert.equal(trustedCalls.length, 3);
  assert.ok(mainAborted);
});
