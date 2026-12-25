---
description: How the app switches inputs on Android Philips TVs, and how to set it up for your TV.
---

# Switching inputs

On most Philips TVs the **Switch to input** card works without any setup. On Android Philips TVs it works best after you let Homey read the TV's inputs once, on the app's settings page. This page explains why, and how.

{% hint style="info" %}
**Short version:** turn on USB debugging on the TV, then in the Homey app go to **Apps → Philips TV → Configure → Inputs → Scan inputs** and confirm on the TV. Afterwards you can turn debugging off again.
{% endhint %}

## Which TVs need this

| TV | How inputs are switched | Setup |
| --- | --- | --- |
| Older Philips TVs (Saphi/Linux, pre-Android) | Through the Philips API (`/sources`) | None. The card lists the TV's own sources. |
| Android Philips TVs (2016 and later) | Through the TV's own TV app, see below | Works for HDMI 1-4 on most models out of the box. Scan the inputs for the rest, or when it picks the wrong input. |

The device settings show the TV's **OS type**: Android TVs start with `MSAF_`.

## How it works

The Philips API ("JointSpace") that the app talks to has an endpoint to list and select sources, but Android Philips TVs don't offer it: they answer `404 Not Found`. Those TVs do let the app start Android activities. When you pick an input in the TV's own menu, the TV's built-in TV app (PlayTv) receives a request to show that input. The app sends the TV the same request:

```json
{
  "action": "org.droidtv.playtv.SELECTURI",
  "component": { "packageName": "org.droidtv.playtv", "className": "org.droidtv.playtv.PlayTvActivity" },
  "extras": { "uri": "content://android.media.tv/passthrough/com.mediatek.tvinput%2F.hdmi.HDMIInputService%2FHW5" }
}
```

The last part of that URI is the **input id**: the name under which Android knows the input. Because this goes around the regular Philips API, the app also has to know things that API doesn't provide, and the input ids are the main one. The API can't list them, and they differ per TV model:

| TV software | HDMI 1 … HDMI 4 |
| --- | --- |
| TPM171E up to at least TPM191E (2017-2019) | `com.mediatek.tvinput/.hdmi.HDMIInputService/HW5` … `HW8` |
| TPM231WW (2023) | `com.mediatek.tis/.HdmiInputService/HW2` … `HW5` |
| TPM21x / TPM22x (2021-2022) | Unknown; please [report them](#help-improve-the-defaults) |

Other inputs (the tuner, component, ...) have ids of their own. The TV software version is in the diagnostic report.

If the app sends an id the TV doesn't know, the TV does not give an error. It switches to an input called **Other**, or stays where it is. **If you see "Other" on the TV after switching, the id is wrong for your TV.**

## Where the input ids come from

The app uses one of three lists, shown at the top of the **Inputs** section of the settings page:

* **Default**: HDMI 1-4, with the ids that belong to the TV's software version (table above). Nothing to set up, but only the HDMI ports, and only right for the models we know.
* **Read from the TV**: the TV's own list of inputs, read over ADB (below). This is the reliable option, and it includes the tuner and component inputs if the TV has them.
* **Edited**: a list you changed by hand: renamed, removed, or added inputs by id.

## Reading the inputs from the TV

ADB (Android Debug Bridge) is how developers connect a computer to an Android device. Homey can connect to the TV the same way and ask it for its inputs (`dumpsys tv_input`). This needs debugging turned on, which takes a minute:

1. **Turn on developer mode.** On the TV, open **Settings → All settings → About** (on some models **Settings → Device preferences → About**). Select **Build** seven times, until the TV says you are a developer.
2. **Turn on debugging.** Go back to the settings, open **Developer options** and turn on **USB debugging**. If there is a **Network debugging** option, turn that on too. Homey connects over the network, on port 5555.
3. **Scan.** In the Homey app, go to **Apps → Philips TV → Configure** (pick the TV first if you have more than one), then **Inputs → Scan inputs**, and press **Scan inputs**.
4. **Confirm on the TV.** The TV asks whether to allow USB debugging. Tick **Always allow from this computer** and choose **OK**. You have two minutes.
5. **Check and save.** The page shows the inputs it found. HDMI ports with a device that announces itself over HDMI-CEC get its name, such as "HDMI 1 (SHIELD)". Rename them if you like ("Apple TV" instead of "HDMI 2"), press **Test** to see that each one switches the TV, and press **Save**.

After saving, the **Switch to input** card lists these inputs, under the names you gave them.

Once Homey is connected, diagnostic reports also include the Android details of the TV, as long as debugging is on. You can connect from the report page too, under **Diagnostic report → Android details (ADB)**.

{% hint style="warning" %}
While debugging is on, any device on your network that the TV trusts can control the TV. Once the inputs are saved, Homey doesn't need it any more: turn **USB debugging** off again in **Developer options**. The input ids don't change. To make the TV forget Homey's key as well, choose **Revoke USB debugging authorisations**.
{% endhint %}

### When the scan fails

| Message | What to do |
| --- | --- |
| The TV refused the connection: debugging is off | USB debugging (and network debugging, if the TV has it) is off, or the TV restarted since. Turn it on and scan again. |
| Homey can't reach the TV | The TV is off or has another IP address. Check the IP address in the device settings. |
| Nobody confirmed the request on the TV in time | The question on the TV wasn't answered within two minutes. Scan again; the question can take a few seconds to appear. |
| The TV refused the request | **Cancel** was chosen on the TV, or the TV is set to refuse. Scan again and choose **OK**. |
| This TV only offers wireless debugging with a pairing code | Some newer TVs only offer **Wireless debugging**, which works with a pairing code. The app doesn't support that yet; add the ids by hand (below). |

### Adding input ids by hand

If scanning isn't possible, you can read the ids with ADB on a computer and add them on the settings page with **Add an input by id**.

1. Install the [Android platform tools](https://developer.android.com/tools/releases/platform-tools) on a computer and turn on debugging on the TV as above.
2. Run `adb connect <TV IP address>` and confirm on the TV.
3. Run `adb shell dumpsys tv_input`.

Two parts of the output matter. Under `inputMap`, each selectable input has a line with `TvInputInfo{id=…}`; only ids that end in `/HW<number>` can be selected. Further down, `TvInputHardwareInfo {id=<number>, type=<type>, …, hdmi_port=<port>}` says what input `HW<number>` is. Type 9 is HDMI, 2 the tuner, 6 component and 3 composite. For example:

```
TvInputInfo{id=com.mediatek.tvinput/.hdmi.HDMIInputService/HW6, …}
TvInputHardwareInfo {id=6, type=9, …, hdmi_port=2, …}
```

means that `com.mediatek.tvinput/.hdmi.HDMIInputService/HW6` is HDMI 2.

## If the TV doesn't switch

Newer Philips Google TVs (2023 and later) accept the request but don't switch: the TV app on those models doesn't act on the intent that works on older TVs. On the **Inputs** page, **How to switch** offers other ways; pick one and press **Test** on an input:

* **Philips API (standard):** what works on 2019-2022 TVs.
* **Philips API, variant 2 and 3:** the same request in other forms, to find out what newer TVs take.
* **ADB:** the way that works on 2023 Google TVs. The Philips API can't send it, so it goes over Android's debugging connection. USB debugging has to stay on, and the inputs need to be scanned first so the TV trusts Homey.

If one works on your TV, please say so in [issue #105](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/105), with your TV's model.

## On the device

The device has an **Input** list, next to Ambilight and picture style. It offers the same inputs as the **Switch to input** card, with the names from the settings page.

Android TVs don't report which input is on. The list shows the one last chosen in Homey, and is cleared when the TV goes to an app or switches off. If you change from one HDMI port to another with the remote, the list doesn't follow.

## Flow cards

* **Switch to input** (action): switches to one of the TV's inputs. It lists the inputs from the settings page, or the TV's own sources on older TVs.
* **Started watching TV / External input / App** (trigger) and **Is watching ...** (condition): on Android TVs, whether the TV shows the tuner, an external input (HDMI, component, ...) or an app.
* **Select a source** (action, HDMI 1-4) is the earlier version of **Switch to input**. Existing Flows keep working and use the same input list; new Flows offer the new card.

## What isn't possible

* **Knowing which input is on.** Android Philips TVs only report that an external input is on, not which one. The **Watching** capability shows that much.
* **Selecting a device by its HDMI-CEC name.** The TV lists connected CEC devices (such as a SHIELD) as separate inputs, but selecting one leaves the TV on "Other". Select the HDMI port the device is on instead.
* **Wireless debugging with a pairing code**, see above.

## Help improve the defaults

If the default ids are wrong for your TV, please open a [GitHub issue](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues) with your TV model, the software version from the diagnostic report, and the inputs the scan found. That lets the app pick the right ids for everyone with that model.
