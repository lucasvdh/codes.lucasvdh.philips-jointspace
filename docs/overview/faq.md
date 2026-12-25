---
description: Common questions about the Philips TV app.
---

# FAQ

* [Is this an official app?](faq.md#is-this-an-official-app)
* [How does the app work?](faq.md#how-does-the-app-work)
* [Will this app work with my TV?](faq.md#will-this-app-work-with-my-tv)
* [Why am I getting an incorrect pincode error?](faq.md#why-am-i-getting-an-incorrect-pincode-error)
* [Why is my TV not turning on?](faq.md#why-is-my-tv-not-turning-on)
* [My TV's IP changed and the device shows as unavailable](faq.md#my-tvs-ip-changed-and-the-device-shows-as-unavailable)
* [Switching inputs picks the wrong input, or the TV shows "Other"](faq.md#switching-inputs-picks-the-wrong-input-or-the-tv-shows-other)
* [How do I report a problem?](faq.md#how-do-i-report-a-problem)

### Is this an official app?

No. It isn't made, endorsed or supported by Philips or TP Vision.

### How does the app work?

Philips TVs have a local HTTP API, called JointSpace, on port 1925 (or 1926 over HTTPS). The app uses it to read the TV's state and send commands. Newer TVs require pairing with a PIN first. Philips doesn't document the API publicly; what the app knows about it comes from reverse engineering by the community.

On Android TVs some things aren't in the API, such as switching inputs. For those the app uses the TV's Android side; see [Switching inputs](../guides/switching-inputs.md).

### Will this app work with my TV?

Most Philips TVs from about 2014 to 2025 work, both the Linux (Saphi) models and the Android TVs. To check yours, open this address in a browser on the same network, with your TV's IP address:

```
http://192.168.1.10:1925/system
```

If you get JSON back, the API is on and the app should work.

{% hint style="info" %}
Some TVs answer **403 Forbidden** on that address but work fine. Try `http://192.168.1.10:1925/1/system` and `http://192.168.1.10:1925/6/system`; if either returns JSON, your TV is supported. The app tries these itself.
{% endhint %}

<details>

<summary>Example response</summary>

```json
{
  "notifyChange": "http",
  "menulanguage": "English",
  "name": "Philips TV",
  "country": "Netherlands",
  "serialnumber_encrypted": "eW91IGZvdW5kIG1lIQ==\n",
  "softwareversion_encrypted": "cXVpdGUgdGhlIG5vc2V5IG9uZSBhcmVuJ3QgeW91Pw==\n",
  "model_encrypted": "b2sgYWxtb3N0IGRvbmU=\n",
  "deviceid_encrypted": "ZmluYWwgb25lIQ==\n",
  "nettvversion": "8.0.2",
  "epgsource": "one",
  "api_version": {
    "Major": 6,
    "Minor": 1,
    "Patch": 0
  },
  ...
}
```

</details>

### Why am I getting an incorrect pincode error?

First check the PIN; the TV shows it for 60 seconds. If the PIN is right and it's still refused, the TV probably handles pairing differently from the models the app knows. Make a [diagnostic report](faq.md#how-do-i-report-a-problem) for the TV's IP address and open a [GitHub issue](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues); the report shows where pairing goes wrong.

### Why is my TV not turning on?

If the TV still answers on the network in standby, the app switches it on directly. If it doesn't, the app sends Wake-on-LAN until the TV answers (up to about 30 seconds), then switches it on. For that:

* **Turn on Wake-on-LAN on the TV.** In the network settings it's called **Switch on with Wi-Fi (WoWLAN)** or **Wake on LAN**, depending on the model.
* **The app needs the TV's MAC address.** It learns it automatically while the TV is on.

The diagnostic report says whether the MAC address is known and whether the TV reports Wake-on-LAN as off.

Some TVs drop off the network completely in deep sleep and ignore Wake-on-LAN. Two workarounds:

* **Turn the screen off instead of the TV** (supported TVs). The TV stays reachable and uses much less power than with the screen on. Use the **Turn the screen off** card where you'd otherwise switch the TV off.
* **Wakelock** (Android TVs). The [Wakelock Revamp](https://github.com/d4rken-org/wakelock-revamp/releases/) app keeps the TV from deep sleep. Without adb: put the `.apk` on a USB stick, plug it into the TV and open it with a file manager app.

{% hint style="warning" %}
Wakelock keeps the TV reachable, but it uses more power in standby.
{% endhint %}

### My TV's IP changed and the device shows as unavailable

Don't remove the device: your Flows would lose it. Open the device in the Homey app, tap the three dots and choose **Repair**. Repair finds the TV again (or takes its new IP address), pairs if needed, and updates the existing device. Your Flows keep working.

### Switching inputs picks the wrong input, or the TV shows "Other"

Android Philips TVs use input ids that differ per model. Let Homey read the right ones from the TV under **Apps → Philips TV → Configure → Inputs**. See [Switching inputs](../guides/switching-inputs.md).

### How do I report a problem?

Make a diagnostic report under **Apps → Philips TV → Configure → Diagnostic report** and paste it into a new [GitHub issue](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues).

* **TV not paired yet?** Try pairing once, then choose **TV that isn't paired yet** and enter its IP address. The report shows what happened during pairing. It sends a pairing request, so a PIN may appear on the TV; you can ignore it.
* **Android TV?** If Homey is connected over ADB, the report also includes the TV's Android details: model, Android version, its inputs and the app on screen. You can connect from the report page, under **Android details (ADB)**.

Paste the full report, not a summary. This is the app's own report; Homey's built-in diagnostic report only contains the app's log output and doesn't show what the TV answered. If you use an AI assistant to find the problem or write the issue, give it the full report and have it include the report unchanged.

The report leaves out passwords and other credentials. It does contain the TV's IP address, MAC address and serial number; remove them if you prefer.
