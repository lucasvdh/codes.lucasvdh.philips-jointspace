import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";

import {
  defaultHdmiInputId,
  defaultInputs,
  inputChoices,
  inputFitsWatchMode,
  hdmiInputScheme,
  effectiveInputs,
  hdmiPortFromLabel,
  parseCecDevices,
  parseTvInputDump,
  parseTvInputHardware,
  inputIntent,
  isInputMethod,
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
    { id: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW5", kind: "hdmi", port: 1, label: "HDMI 1 (SHIELD)" },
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

test("the hardware map decides what an input is, not the HW number in its id", () => {
  // As on newer TVs: HDMI 1-4 are HW2-HW5, but hardware 2 is a component input.
  const hw = (id: number, type: number, port?: number) =>
    `    TvInputHardwareInfo {id=${id}, type=${type}, audio_type=0, audio_addr=, ${port ? `hdmi_port=${port}, ` : ""}cable_connection_status=2}`;
  const info = (id: string) => `    ${id}: TvInputInfo{id=${id}, pkg=com.mediatek.tis, service=x}`;
  const dump = [
    "  mHardwareList:",
    hw(2, 6), hw(3, 2), hw(10, 9, 1), hw(11, 9, 2), hw(12, 9, 3), hw(13, 9, 4),
    "  mHardwareInputIdMap: deviceId -> inputId",
    "    10: com.mediatek.tis/.HdmiInputService/HW2",
    "    11: com.mediatek.tis/.HdmiInputService/HW3",
    "    12: com.mediatek.tis/.HdmiInputService/HW4",
    "    13: com.mediatek.tis/.HdmiInputService/HW5",
    "    3: com.mediatek.tis/.TunerInputService/HW0",
    "  mInputMap: inputId -> inputInfo",
    info("com.mediatek.tis/.HdmiInputService/HW2"),
    info("com.mediatek.tis/.HdmiInputService/HW3"),
    info("com.mediatek.tis/.HdmiInputService/HW4"),
    info("com.mediatek.tis/.HdmiInputService/HW5"),
    info("com.mediatek.tis/.TunerInputService/HW0"),
  ].join("\n");
  assert.deepEqual(
    parseTvInputDump(dump).map((i) => `${i.label}=${i.id}`),
    [
      "HDMI 1=com.mediatek.tis/.HdmiInputService/HW2",
      "HDMI 2=com.mediatek.tis/.HdmiInputService/HW3",
      "HDMI 3=com.mediatek.tis/.HdmiInputService/HW4",
      "HDMI 4=com.mediatek.tis/.HdmiInputService/HW5",
      "TV=com.mediatek.tis/.TunerInputService/HW0",
    ],
  );
});

test("the hardware list and the CEC devices are read from the dump", () => {
  const hardware = parseTvInputHardware(DUMP);
  assert.equal(hardware.length, 20);
  assert.deepEqual(hardware.find((h) => h.deviceId === 12), {
    deviceId: 12,
    type: 6,
    kind: "component",
    inputId: "com.mediatek.tvinput/.component.ComponentInputService/HW2",
  });
  assert.deepEqual(hardware.find((h) => h.deviceId === 5), {
    deviceId: 5,
    type: 9,
    kind: "hdmi",
    hdmiPort: 1,
    inputId: "com.mediatek.tvinput/.hdmi.HDMIInputService/HW5",
  });
  assert.deepEqual(parseCecDevices(DUMP), [
    { name: "SHIELD", port: 1, logicalAddress: "0x0B", physicalAddress: "0x1100", deviceType: 4, vendorId: 1099 },
  ]);
});

test("CEC devices name the HDMI port they're on, without the TV itself", () => {
  const cec = (fields: string) => `    CEC: ${fields}`;
  const hw = (id: number, port: number) =>
    `    TvInputHardwareInfo {id=${id}, type=9, audio_type=0, audio_addr=, hdmi_port=${port}, cable_connection_status=2}`;
  const dump = [
    "  mHardwareList:",
    hw(5, 1), hw(6, 2), hw(7, 3),
    "  mHdmiDeviceList:",
    cec("logical_address: 0x00 device_type: 0 vendor_id: 1 display_name: TV power_status: 0 physical_address: 0x0000 port_id: 0"),
    cec("logical_address: 0x05 device_type: 5 vendor_id: 2 display_name: Sonos Arc power_status: 0 physical_address: 0x2000 port_id: 2"),
    cec("logical_address: 0x04 device_type: 4 vendor_id: 3 display_name: Apple TV power_status: 0 physical_address: 0x2100 port_id: 2"),
    cec("logical_address: 0x08 device_type: 4 vendor_id: 4 display_name: PlayStation 5 power_status: 1 physical_address: 0x3000"),
    "  mHardwareInputIdMap: deviceId -> inputId",
    "    5: x.y/.Hdmi/HW5",
    "    6: x.y/.Hdmi/HW6",
    "    7: x.y/.Hdmi/HW7",
    "  mInputMap: inputId -> inputInfo",
    "    x.y/.Hdmi/HW5: TvInputInfo{id=x.y/.Hdmi/HW5, pkg=x.y, service=x}",
    "    x.y/.Hdmi/HW6: TvInputInfo{id=x.y/.Hdmi/HW6, pkg=x.y, service=x}",
    "    x.y/.Hdmi/HW7: TvInputInfo{id=x.y/.Hdmi/HW7, pkg=x.y, service=x}",
  ].join("\n");
  assert.deepEqual(parseTvInputDump(dump).map((i) => i.label), [
    "HDMI 1",
    "HDMI 2 (Sonos Arc, Apple TV)",
    "HDMI 3 (PlayStation 5)",
  ]);
});

test("each switching method builds its own PlayTv intent", () => {
  const id = "com.mediatek.tis/.HdmiInputService/HW2";
  const playTv = { packageName: "org.droidtv.playtv", className: "org.droidtv.playtv.PlayTvActivity" };
  assert.deepEqual(inputIntent(id, "selecturi"), {
    action: "org.droidtv.playtv.SELECTURI", component: playTv,
    extras: { uri: "content://android.media.tv/passthrough/com.mediatek.tis%2F.HdmiInputService%2FHW2" },
  });
  assert.deepEqual(inputIntent(id, "selecturi-plain"), {
    action: "org.droidtv.playtv.SELECTURI", component: playTv,
    extras: { uri: "content://android.media.tv/passthrough/com.mediatek.tis/.HdmiInputService/HW2" },
  });
  assert.deepEqual(inputIntent(id, "view-extra"), {
    action: "android.intent.action.VIEW", component: playTv,
    extras: { uri: "content://android.media.tv/passthrough/com.mediatek.tis%2F.HdmiInputService%2FHW2" },
  });
  assert.equal(isInputMethod("adb"), true);
  assert.equal(isInputMethod("other"), false);
});

test("input choices follow the HDMI port, so a scan keeps them", () => {
  const values = (scheme: "tis" | "tvinput") => inputChoices(defaultInputs(scheme)).map((c) => c.value);
  assert.deepEqual(values("tis"), ["hdmi_1", "hdmi_2", "hdmi_3", "hdmi_4"]);
  assert.deepEqual(values("tvinput"), values("tis"));
});

test("input choices are unique, also for inputs without a port", () => {
  const choices = inputChoices([
    { id: "com.a/.Hdmi/HW5", label: "HDMI 1", kind: "hdmi", port: 1 },
    { id: "com.b/.Hdmi/HW2", label: "HDMI 1 too", kind: "hdmi", port: 1 },
    { id: "com.a/.Tuner/HW0", label: "TV", kind: "tuner" },
    { id: "ypbpr", label: "Component" },
  ]);
  assert.deepEqual(choices.map((c) => c.value), ["hdmi_1", "hdmi_1_2", "com_a_tuner_hw0", "ypbpr"]);
});

test("an input fits what the TV reports it's showing", () => {
  assert.equal(inputFitsWatchMode("hdmi", "external"), true);
  assert.equal(inputFitsWatchMode("hdmi", "app"), false);
  assert.equal(inputFitsWatchMode("hdmi", "tv"), false);
  assert.equal(inputFitsWatchMode("tuner", "tv"), true);
  assert.equal(inputFitsWatchMode("tuner", "external"), false);
});
