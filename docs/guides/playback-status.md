---
description: Let Homey see whether an app on an Android Philips TV is playing something.
---

# Playback status

With this option on, Homey knows whether an app on the TV (Netflix, YouTube, ...) is playing. You can use it to dim the lights when a film starts, for example. The Philips API doesn't offer this, so the app reads it from Android over ADB.

It only works on Android Philips TVs. The device settings show the TV's **OS type**: Android TVs start with `MSAF_`.

## Turning it on

1. **Turn on debugging on the TV and connect Homey once**, by [scanning the inputs](switching-inputs.md#reading-the-inputs-from-the-tv). If you did that before, only check that debugging is still on.
2. With the TV on, open the TV's device settings in Homey and turn on **Playback status over ADB**. The app checks the connection first and tells you what to do if it doesn't work.

Unlike for scanning inputs, **USB debugging has to stay on**. TVs that only offer wireless debugging with a pairing code aren't supported.

## What you get

* **Playback** on the device: playing, paused or nothing playing.
* A **play/pause button** in the media controls. It sends Play or Pause to the TV. If nothing changes on the TV, the button goes back after a few seconds.
* The Flow card **Playback changed to …**, with the app's package name as a token, and the condition **Playback is …**.

Changes arrive within a few seconds.

## Good to know

* Previews that play by themselves on the home screen don't count as playing.
* The app reads what other apps report to Android. An app that doesn't report a pause shows as nothing playing.
* HDMI devices, such as a game console or a set-top box, aren't covered: Android doesn't know what they are playing.
* When the TV turns off, the status becomes nothing playing. If ADB stops working while the TV is on, for example because debugging was turned off, the status becomes empty.
* The app keeps one ADB connection open while the TV is on, and reads the status every two seconds.
