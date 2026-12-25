---
description: Everything the app can do, as Flow cards and device controls.
---

# Features

Not every TV supports everything. The app asks the TV what it supports and only shows those controls; cards marked _supported TVs_ depend on that.

## Flow cards

### When (triggers)

<table data-view="cards"><thead><tr><th></th><th></th></tr></thead><tbody><tr><td><strong>An app was opened</strong></td><td>An app came to the foreground. The app's name is a token.</td></tr><tr><td><strong>A specific app was opened</strong></td><td>The app you chose came to the foreground.</td></tr><tr><td><strong>Started watching …</strong></td><td>The TV switched to the tuner, an external input (HDMI, component, …) or an app. Android TVs.</td></tr><tr><td><strong>Playback changed to …</strong></td><td>An app started playing, paused or stopped. Android TVs, over ADB: see <a href="../guides/playback-status.md">Playback status</a>.</td></tr><tr><td><strong>Source changed</strong></td><td>The input changed (HDMI 1, HDMI 2, …). Only on TVs that report their source, mostly pre-Android models.</td></tr><tr><td><strong>Ambilight changed</strong></td><td>Ambilight was switched on or off.</td></tr><tr><td><strong>Ambilight mode changed</strong></td><td>The Ambilight style changed (Standard, Lounge, Game, …).</td></tr><tr><td><strong>AmbiHue changed</strong></td><td>Ambilight + Hue was switched on or off.</td></tr><tr><td><strong>Picture style changed</strong></td><td>The picture style changed, also with the remote. The style's name is a token. Supported TVs.</td></tr><tr><td><strong>Screen turned on or off</strong></td><td>The screen went on or off while the TV stayed on. Supported TVs.</td></tr></tbody></table>

### And (conditions)

<table data-view="cards"><thead><tr><th></th><th></th></tr></thead><tbody><tr><td><strong>The app is open</strong></td><td>The chosen app is in the foreground.</td></tr><tr><td><strong>Is watching …</strong></td><td>The TV shows the tuner, an external input or an app. Android TVs.</td></tr><tr><td><strong>Playback is …</strong></td><td>An app is playing, paused or not playing. Android TVs, over ADB: see <a href="../guides/playback-status.md">Playback status</a>.</td></tr><tr><td><strong>The source is active</strong></td><td>The chosen input is on. Only on TVs that report their source.</td></tr><tr><td><strong>Screen is on</strong></td><td>The screen is on. Supported TVs.</td></tr></tbody></table>

Homey adds its own conditions for the device's state as well, such as whether the TV is on.

### Then (actions)

<table data-view="cards"><thead><tr><th></th><th></th></tr></thead><tbody><tr><td><strong>Open an application</strong></td><td>Opens an app. The list comes from the TV.</td></tr><tr><td><strong>Switch to input</strong></td><td>Switches to an input: HDMI, the tuner, component, …. On Android TVs, see <a href="../guides/switching-inputs.md">Switching inputs</a>.</td></tr><tr><td><strong>Switch to channel</strong></td><td>Switches to a channel. The list comes from the TV.</td></tr><tr><td><strong>Send a key</strong></td><td>Presses any key on the remote.</td></tr><tr><td><strong>Open Google Assistant</strong></td><td>Opens Google Assistant with a question or command. Android TVs.</td></tr><tr><td><strong>Turn Ambilight on/off</strong></td><td>Switches Ambilight on or off.</td></tr><tr><td><strong>Set Ambilight style</strong></td><td>Sets the Ambilight style. Supported TVs list their own styles.</td></tr><tr><td><strong>Set Ambilight brightness / saturation</strong></td><td>Brightness 0 to 10, saturation −2 to 2. Supported TVs.</td></tr><tr><td><strong>Set AmbiHue state</strong></td><td>Switches Ambilight + Hue on or off.</td></tr><tr><td><strong>Set picture style</strong></td><td>Sets the picture style (Vivid, Movie, Game, …). The list comes from the TV. Supported TVs.</td></tr><tr><td><strong>Turn the screen on / off</strong></td><td>Switches the screen while the TV and its audio stay on. Supported TVs.</td></tr></tbody></table>

Power, volume, mute, channel up/down and the media keys don't need their own cards: they're device controls, so Homey's own cards cover them.

## Device controls

<table data-view="cards"><thead><tr><th></th><th></th></tr></thead><tbody><tr><td><strong>On / off</strong></td><td>Switching on uses Wake-on-LAN for TVs that sleep deeply. See <a href="faq.md#why-is-my-tv-not-turning-on">Why is my TV not turning on?</a></td></tr><tr><td><strong>Volume</strong></td><td>Slider, up/down and mute. With <strong>Volume as a percentage</strong> in the device settings, which Google Home needs, the slider runs from 0 to 100% of the TV's range. It's on for newly paired TVs; TVs paired before 3.10.3 keep the TV's own scale until you turn it on. Check your volume Flows after changing it.</td></tr><tr><td><strong>Ambilight</strong></td><td>On/off, style, and on supported TVs brightness and saturation.</td></tr><tr><td><strong>AmbiHue</strong></td><td>On/off.</td></tr><tr><td><strong>Picture style</strong></td><td>Supported TVs.</td></tr><tr><td><strong>Screen on/off</strong></td><td>Supported TVs.</td></tr><tr><td><strong>Current app</strong></td><td>The app in the foreground. Empty in standby.</td></tr><tr><td><strong>Current source</strong></td><td>The input that's on. Only on TVs that report it.</td></tr><tr><td><strong>Input</strong></td><td>Choose the input: the TV's own list, or HDMI 1-4 on an Android TV until you <a href="../guides/switching-inputs.md">scan its inputs</a>. Android TVs don't report which input is on, so there it shows the one last chosen in Homey.</td></tr><tr><td><strong>Watching</strong></td><td>TV, external input or app. Android TVs; they don't report which input.</td></tr><tr><td><strong>Remote keys</strong></td><td>Every key on the remote: arrows, digits, colour keys, home, back, options, play, pause, ….</td></tr></tbody></table>

## Pairing

The app finds TVs on your network by itself (SSDP for older models, mDNS for Android TVs), or you enter the IP address. Newer TVs show a PIN to confirm. The device is linked to the TV's hardware id, not its IP address, so after an IP change you use **Repair** instead of pairing again. See [Pairing](../guides/pairing.md).

## Settings page

Under **Apps → Philips TV → Configure** in the Homey app:

* **Inputs:** read the inputs from an Android TV, rename and test them. See [Switching inputs](../guides/switching-inputs.md).
* **Diagnostic report:** a report of what the app sees on the TV, to paste into a bug report. It also works for a TV that won't pair, by IP address. See [How do I report a problem?](faq.md#how-do-i-report-a-problem)
