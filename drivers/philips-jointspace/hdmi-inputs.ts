// Kept free of Homey imports so it can be unit-tested.
import type { ApplicationIntent, TvContext } from "./types";

/**
 * Android Philips TVs have no /sources endpoint. PlayTv switches inputs on an
 * org.droidtv.playtv.SELECTURI intent with the input's passthrough URI, but
 * JointSpace can't list the inputs, so the ids are derived from the chassis.
 */
export type HdmiInputScheme = "tvinput" | "tis";

export const HDMI_PORTS = [1, 2, 3, 4] as const;

/**
 * TPM171E (2017) up to at least TPM191E: com.mediatek.tvinput, HDMI n = HWn+4.
 * TPM231WW (2023): com.mediatek.tis, HDMI n = HWn+1 (OLED818 report; HW5-8 leaves
 * 85PUS8808 and 77OLED808 on "Other"). TPM21x/TPM22x are unconfirmed.
 */
export function hdmiInputScheme(softwareVersion: string | null): HdmiInputScheme {
  const year = /^TPM(\d{2})/.exec(softwareVersion ?? "")?.[1];
  return year !== undefined && Number(year) >= 23 ? "tis" : "tvinput";
}

export function defaultHdmiInputId(port: number, scheme: HdmiInputScheme): string {
  return scheme === "tis"
    ? `com.mediatek.tis/.HdmiInputService/HW${port + 1}`
    : `com.mediatek.tvinput/.hdmi.HDMIInputService/HW${port + 4}`;
}

/** "HDMI 2" -> 2; anything else -> null. */
export function hdmiPortFromLabel(label: string): number | null {
  const port = Number(/^hdmi\s*(\d)$/i.exec(label.trim())?.[1]);
  return (HDMI_PORTS as readonly number[]).includes(port) ? port : null;
}

/** /context reports "WatchExtension" while an HDMI input plays; it doesn't say which. */
export function isExternalInput(context: TvContext | null | undefined): boolean {
  return context?.level1 === "WatchExtension";
}

export function passthroughUri(inputId: string): string {
  return `content://android.media.tv/passthrough/${encodeURIComponent(inputId)}`;
}

export function selectInputIntent(inputId: string): ApplicationIntent {
  return {
    action: "org.droidtv.playtv.SELECTURI",
    component: { packageName: "org.droidtv.playtv", className: "org.droidtv.playtv.PlayTvActivity" },
    extras: { uri: passthroughUri(inputId) },
  };
}
