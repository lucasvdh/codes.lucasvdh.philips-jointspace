import { test } from "node:test";
import assert from "node:assert/strict";

import {
  defaultHdmiInputId,
  hdmiInputScheme,
  hdmiPortFromLabel,
  isExternalInput,
  passthroughUri,
  selectInputIntent,
} from "../drivers/philips-jointspace/hdmi-inputs";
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

// Measured on a TPM171E: HDMI and the TV app (which resumes the last input) give
// WatchExtension; YouTube and the launcher give NA.
test("only WatchExtension counts as an external input", () => {
  assert.equal(isExternalInput({ level1: "WatchExtension", level2: "Playstate" }), true);
  assert.equal(isExternalInput({ level1: "NA", level2: "NA" }), false);
  assert.equal(isExternalInput({}), false);
  assert.equal(isExternalInput(null), false);
});
