import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";

import {
  defaultHdmiInputId,
  hdmiInputScheme,
  effectiveInputs,
  hdmiPortFromLabel,
  parseTvInputDump,
  passthroughUri,
  sanitizeInputs,
  selectInputIntent,
  watchMode,
} from "../drivers/philips-jointspace/tv-inputs";
import { decryptSystemField } from "../drivers/philips-jointspace/quirks";

// softwareversion_encrypted from a 49PUS6412 and from the 77OLED808 in #105.
const TPM171E = "lpGJ6n+CzMryF6iBHfbwt4ZUsgVPWw0v3KwmoepV8PUWB/Ho4H8NCbDkwePzVsL+\n";
const TPM231WW = "H4PGuSt2g7eNxA3mWOEXVablDXjCsq5fN6CgVZKSs0Bg2EirSwfdUrHqWQahQ2TV\n";

test("the software version decrypts to the chassis", () => {
  assert.equal(decryptSystemField(TPM171E), "TPM171E_R.107.001.143.000");
  assert.equal(decryptSystemField(TPM231WW), "TPM231WW_R.201.100.228.212");
});

test("2023 and later chassis use com.mediatek.tis, older ones com.mediatek.tvinput", () => {
  assert.equal(hdmiInputScheme("TPM171E_R.107.001.143.000"), "tvinput");
  assert.equal(hdmiInputScheme("TPM191E_R.101.001.052.000"), "tvinput");
  assert.equal(hdmiInputScheme("TPM231WW_R.201.100.228.212"), "tis");
  assert.equal(hdmiInputScheme("TPM241HE_R.001.001.001.001"), "tis");
  assert.equal(hdmiInputScheme(null), "tvinput");
  assert.equal(hdmiInputScheme("-000.000.000.000"), "tvinput");
});

test("HDMI ports map to the hardware ids of each scheme", () => {
  assert.equal(defaultHdmiInputId(1, "tvinput"), "com.mediatek.tvinput/.hdmi.HDMIInputService/HW5");
  assert.equal(defaultHdmiInputId(4, "tvinput"), "com.mediatek.tvinput/.hdmi.HDMIInputService/HW8");
  assert.equal(defaultHdmiInputId(1, "tis"), "com.mediatek.tis/.HdmiInputService/HW2");
  assert.equal(defaultHdmiInputId(4, "tis"), "com.mediatek.tis/.HdmiInputService/HW5");
});

test("source labels from the Flow card map to HDMI ports", () => {
  assert.equal(hdmiPortFromLabel("HDMI 2"), 2);
  assert.equal(hdmiPortFromLabel("hdmi4"), 4);
  assert.equal(hdmiPortFromLabel("HDMI 5"), null);
  assert.equal(hdmiPortFromLabel("TV"), null);
});

// The exact intent that switched a TPM171E to HDMI 2.
test("the select intent carries the encoded passthrough URI", () => {
  const id = "com.mediatek.tvinput/.hdmi.HDMIInputService/HW6";
  assert.equal(passthroughUri(id), "content://android.media.tv/passthrough/com.mediatek.tvinput%2F.hdmi.HDMIInputService%2FHW6");
  assert.deepEqual(selectInputIntent(id), {
    action: "org.droidtv.playtv.SELECTURI",
    component: { packageName: "org.droidtv.playtv", className: "org.droidtv.playtv.PlayTvActivity" },
    extras: { uri: "content://android.media.tv/passthrough/com.mediatek.tvinput%2F.hdmi.HDMIInputService%2FHW6" },
  });
});

// Measured on a TPM171E: WatchTv on the tuner, WatchExtension on HDMI and
// component, NA in YouTube and the launcher.
test("the context tells tuner, external input and apps apart", () => {
  assert.equal(watchMode({ level1: "WatchTv", level2: "Playstate" }), "tv");
  assert.equal(watchMode({ level1: "WatchSatellite" }), "tv");
  assert.equal(watchMode({ level1: "WatchExtension", level2: "Playstate" }), "external");
  assert.equal(watchMode({ level1: "NA", level2: "NA" }), "app");
  assert.equal(watchMode({}), null);
  assert.equal(watchMode(null), null);
});

// `adb shell dumpsys tv_input` on a 49PUS6412 (TPM171E, Android 8).
const DUMP = fs.readFileSync(path.join(__dirname, "../../tests/fixtures/dumpsys-tv-input-tpm171e.txt"), "utf8");

test("a dump lists the hardware inputs with their HDMI port", () => {
  assert.deepEqual(parseTvInputDump(DUMP), [
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW5", kind: "hdmi", port: 1, label: "HDMI 1" },
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW6", kind: "hdmi", port: 2, label: "HDMI 2" },
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW7", kind: "hdmi", port: 3, label: "HDMI 3" },
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW8", kind: "hdmi", port: 4, label: "HDMI 4" },
    { id: "com.mediatek.tvinput/.dtv.TunerInputService/HW0", kind: "tuner", label: "TV" },
    { id: "com.mediatek.tvinput/.dtv.TunerInputService/HW9", kind: "tuner", label: "TV 2" },
    { id: "com.mediatek.tvinput/.component.ComponentInputService/HW2", kind: "component", label: "Component" },
  ]);
});

test("ports come from the hardware info, not from the HW number", () => {
  const dump = [
    "  inputMap: inputId -> TvInputState",
    "    com.mediatek.tis/.HdmiInputService/HW2: info: TvInputInfo{id=com.mediatek.tis/.HdmiInputService/HW2, pkg=com.mediatek.tis}; state: 0",
    "    com.mediatek.tis/.HdmiInputService/HW3: info: TvInputInfo{id=com.mediatek.tis/.HdmiInputService/HW3, pkg=com.mediatek.tis}; state: 0",
    "    com.mediatek.tis/.HdmiInputService/HDMI4004: info: TvInputInfo{id=com.mediatek.tis/.HdmiInputService/HDMI4004, pkg=com.mediatek.tis}; state: 0",
    "    TvInputHardwareInfo {id=2, type=9, audio_type=0, audio_addr=, hdmi_port=2, cable_connection_status=1}",
    "    TvInputHardwareInfo {id=3, type=9, audio_type=0, audio_addr=, hdmi_port=1, cable_connection_status=1}",
  ].join("\n");
  assert.deepEqual(parseTvInputDump(dump).map((i) => [i.label, i.id.split("/").pop()]), [
    ["HDMI 1", "HW3"],
    ["HDMI 2", "HW2"],
  ]);
});

test("without a scan HDMI 1-4 come from the chassis", () => {
  const list = effectiveInputs(null, "tis");
  assert.equal(list.origin, "default");
  assert.deepEqual(list.inputs.map((i) => i.id.split("/").pop()), ["HW2", "HW3", "HW4", "HW5"]);
  const scanned = { origin: "scan" as const, inputs: [{ id: "x/.y/HW1", kind: "hdmi" as const, port: 1, label: "HDMI 1" }] };
  assert.equal(effectiveInputs(scanned, "tis"), scanned);
  assert.equal(effectiveInputs({ origin: "manual", inputs: [] }, "tvinput").origin, "default");
});

test("edited lists only take hardware input ids", () => {
  assert.deepEqual(
    sanitizeInputs([{ id: " com.mediatek.tvinput/.hdmi.HDMIInputService/HW5 ", label: " Shield ", kind: "hdmi", port: "1" }]),
    [{ id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW5", kind: "hdmi", port: 1, label: "Shield" }],
  );
  assert.equal(sanitizeInputs([{ id: "com.mediatek.tvinput/.component.ComponentInputService/HW2", label: "Wii" }])[0].kind, "component");
  assert.throws(() => sanitizeInputs([{ id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HDMI11000B", label: "x" }]));
  assert.throws(() => sanitizeInputs([{ id: "a.b/.C/HW1", label: "" }]));
  assert.throws(() => sanitizeInputs([{ id: "a.b/.C/HW1", label: "x" }, { id: "a.b/.C/HW1", label: "y" }]));
  assert.throws(() => sanitizeInputs("nope"));
});
