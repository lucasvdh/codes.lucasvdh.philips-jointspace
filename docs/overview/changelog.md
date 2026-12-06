---
description: Welcome to the changelog overview for the Homey Philips TV app!
---

# Changelog

Here, you'll find a list of meaningful changes made to the app, with the most recent at the top. For the short user-facing summaries that show in the Homey App Store, see [`.homeychangelog.json`](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/blob/beta/.homeychangelog.json) in the repo.

<details>

<summary>v3.10.2 - 2026-12</summary>

#### Changes

* **How to switch** on the Inputs page (issue [#105](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/105)). 2023 Philips Google TVs accept `SELECTURI` over JointSpace but don't switch; what works there is `VIEW` with the passthrough URI as intent data, and JointSpace doesn't pass intent data on. The page offers the standard `SELECTURI`, two other JointSpace forms (the URI not encoded, `VIEW` with the URI as extra) and ADB with the `VIEW` intent. **Test** and the Flow cards use the chosen method.
* Switching over ADB is no longer tried automatically, as it was in 3.10.1. The ADB route now sends the `VIEW` intent; `SELECTURI` over ADB was accepted by `am start` even where PlayTv ignores it.

</details>

<details>

<summary>v3.10.1 - 2026-12</summary>

#### Fixes

* **Switching inputs on newer Philips Google TVs** (issue [#105](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/105)). A 2023 Google TV (TPM231, Android 14) answers `activities/launch` with 200 but doesn't switch. Once the inputs are scanned, the app now switches over ADB with `am start`: PlayTv's `SELECTURI` intent, then Android's standard `VIEW` intent on the passthrough URI. What the TV answers goes into the report. USB debugging has to stay on for this; without ADB the app uses `activities/launch` as before.
* After the TV closed an idle keep-alive connection, digest auth could keep failing, because the retry reused a nonce the TV ties to the old connection. The app now gets a fresh challenge.
* The ADB part of the diagnostic report lists which activities take the input-switching intents.

#### Changes

* **About a quarter less memory.** axios and its dependencies are replaced by a small client on Node's own `http`/`https`, and the diagnostic and ADB code loads when it's first used. On a Homey Pro the app's PSS went from about 22 MB to about 17 MB.
* Tests for how the app talks HTTP(S) to the TV: parsing, errors, timeouts, redirects, serialised HTTPS and digest auth.

</details>

<details>

<summary>v3.10.0 - 2026-12</summary>

#### Features

* **Switch to input on Android TVs.** Android Philips TVs don't offer the API's `/sources`, so the app now asks the TV's own TV app (PlayTv) to show an input, the way the TV's menu does. The new **Switch to input** action covers HDMI, the TV tuner, component and other inputs; on older TVs it lists the TV's own sources. **Select a source** (HDMI 1-4) is deprecated: existing Flows keep working, new Flows offer the new card. See [Switching inputs](../guides/switching-inputs.md).
* **Reading the inputs over ADB.** The input ids differ per TV model and the Philips API can't list them. The settings page can read them from the TV over ADB (`dumpsys tv_input`) after you turn on debugging and confirm once on the TV. You can rename the inputs, test each one and add ids by hand. HDMI ports are named after the devices on them over HDMI-CEC, such as "HDMI 1 (SHIELD)". Without a scan the app uses the known HDMI 1-4 ids for the TV's software version.
* **Watching.** On Android TVs a **Watching** capability shows whether the TV shows the tuner, an external input or an app, with a **Started watching …** trigger and an **Is watching …** condition.
* **New settings page,** built on the Homey Style Library: an overview with subpages for the inputs, the ADB connection and the diagnostic report, in English and Dutch. With more than one TV you choose the TV first; without one it opens the report by IP address.
* **Android details in the diagnostic report.** When Homey is connected over ADB, the report includes the TV's model and Android version, the input hardware with the input id mapped to each, HDMI-CEC devices, the app on screen and the full `dumpsys tv_input`. The TV filters out the serial number and MAC addresses, and the report never asks anything on the TV.
* **Highlighted Flow cards:** Switch to input, Source changed and Started watching … are highlighted; Send a key no longer is.

#### Fixes

* **Source changed** and **The source is …** now only show for TVs that report their source, instead of also on Android TVs where they never fired.
* Copying the diagnostic report works in the Homey web app (my.homey.app), not only on mobile.

</details>

<details>

<summary>v3.9.0 - 2026-11</summary>

#### Features

* **Picture style** (issue [#83](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/83)). TVs that share their settings menu (`menuitems/settings`) get a `picture_style` capability, a "Set picture style" Flow action and a "Picture style changed" trigger. The options come from the TV itself, so each TV shows its own styles.
* **Ambilight styles per TV.** On those TVs the Ambilight mode list only shows the styles that TV offers, and they are set through the same menu. TVs without the menu keep the fixed list.
* **Ambilight brightness and saturation** as sliders, with the range the TV reports, plus Flow actions to set them.
* The poller reads the menu values too, so picture style, Ambilight style, brightness and saturation follow changes made with the remote.
* The diagnostic report shows the TV's settings menu: the options the app derives from it, the current values and the full menu tree.
* Every action sent to the TV is logged with a `Sent:` line, without needing debug logging.

#### Fixes

* A TV that was already paired was offered as a new device, and its stored id changed on every restart. Some TVs encrypt their serial with a random IV per response; the app now decrypts it, so the id is stable. Repair no longer says the TV was already added.
* New devices only keep the TV's id in their device data; credentials and MAC addresses moved to the store. Homey then recognises paired TVs itself.
* Adding a device that Homey rejects now shows the error instead of a spinner, and logs it for the diagnostic report.
* Ambilight modes whose display name differs per firmware (such as "Party" or `SPECTRUM_ANALYSER`) are recognised again, "Off" switches Ambilight off, and the "Football" style is available as `video_immersive`.
* An idle `notifychange` long-poll that the TV closes is no longer logged as an error and no longer retried.

</details>

<details>

<summary>v3.8.3 - 2026-11</summary>

#### Fixes

* Turning the TV on from Homey now uses Wake-on-LAN (issue [#81](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/81)). Since v2.0.0 the app never stored the TV's MAC address, so no Wake-on-LAN packet was ever sent and only TVs that stay reachable in standby could be switched on.
  * The MAC address is collected at pairing and repair, and for existing devices whenever the TV is on (ARP plus the TV's `network/devices` list, covering both wired and Wi-Fi).
  * Turning on now repeats Wake-on-LAN (to the limited and subnet broadcast, ports 9 and 7) until the TV answers and then sends `powerstate On`, instead of sending both at the same moment while the TV is still asleep.
* The diagnostic report says when the app doesn't know the MAC address yet, or when the TV reports Wake-on-LAN as switched off.

</details>

<details>

<summary>v3.8.2 - 2026-11</summary>

#### Fixes

* TVs that don't use PIN pairing (`pairing_type: none`) got stuck on an endless loading screen while being added. The pairing flow navigated to a view that doesn't exist; it now continues to the add-device step (issue [#67](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/67)).
* Repairing such a TV hit the same dead end. It now applies the new connection settings and clears any stored credentials.

</details>

<details>

<summary>v3.8.1 - 2026-11</summary>

#### Improvements

* The IP diagnostic report now tests pairing itself, so one report shows where pairing breaks (issue [#67](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/67)):
  * TCP checks for ports 1925, 1926, 8008 and 8009.
  * The transport decision the pairing flow makes, using the same code, with a request log.
  * Real `pair/request` calls on the app's transport first, then the alternatives, stopping at the first that is accepted. The analysis says whether pairing works, whether the app uses the wrong transport, or why every attempt was rejected.
  * The full `/system` response.
  * A log of the last pairing or repair attempts, including the message the user saw.
* Paired-device reports include recent device errors and failed requests, and probe `sources/current`.

</details>

<details>

<summary>v3.8.0 - 2026-11</summary>

#### Fixes

* The port now follows the transport instead of the API version: HTTPS uses 1926, HTTP uses 1925. 2016 Android TVs (API 5 with secured transport) were paired against `https://<ip>:1925` (issue [#63](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/63)). Paired devices pick up the corrected settings on their next metadata refresh.
* TVs that advertise HTTPS but refuse port 1926 are now paired over HTTP/1925 before the app falls back to the power-cycle message (issues [#61](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/61), [#67](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/67)). Android XTV (MSAF) keeps requiring HTTPS.
* Only one `pair/request` can run at a time, so a duplicate view event can no longer invalidate the PIN on screen. An expired PIN (`TIMEOUT`) now explains that a new PIN is shown, and other rejections show the TV's `error_id`/`error_text` instead of a generic error (issues [#66](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/66), [#62](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/62)).
* A TV that stops responding (switched off or in standby) gets a warning instead of being marked unavailable, which blocked switching it back on via Wake-on-LAN (issue [#64](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/64)).
* Source switching no longer falls back to Google Assistant on Saphi/Linux TVs, which don't have it, and shows a clear error instead. A 403 on `sources/current` now marks the `current_source` capability as unsupported (issue [#69](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/69)).

#### Improvements

* The diagnostic report has an **Analysis** section that explains known failure patterns, such as the API service not running, HTTPS closed, TV off or sources locked (issues [#65](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/65), [#68](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/68)).
* IP reports also probe `http://<ip>:1925/6/system`, and duplicate mDNS results are collapsed per IP address.
* Unit tests and a GitHub Actions CI workflow.

</details>

<details>

<summary>v3.7.2 - 2026-05</summary>

#### Fixes

* Pairing now works on TVs that reject the unversioned `/system` path with HTTP 403 (issue [#60](https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace/issues/60)). `getSystem()` falls back to the version-prefixed paths (`/1/system`, `/5/system`, `/6/system`) on HTTP/1925 and HTTPS/1926, and no longer short-circuits the HTTPS fallback when the first probe throws.
* A 403 from the TV now maps to a dedicated, actionable error message instead of a generic failure.
* Diagnostic IP reports probe the version-prefixed `/system` paths too, so the asymmetry is visible at a glance.

</details>

<details>

<summary>v3.7.0 - 2026-05</summary>

#### Improvements

* Diagnostic report now runs in the background. Progress streams to the settings page over realtime events, slow TVs no longer cause the report to time out, and the `notifyChange` long-poll gets a real 30 s window to confirm whether the TV supports it.

</details>

<details>

<summary>v3.6.0</summary>

#### Features

* App icons now show up next to each app in the **Open an application** Flow card autocomplete.
* New Flow cards: **Turn screen on**, **Turn screen off**, **A specific app was opened** (pre-filtered), **Screen turned on or off**, **Source changed**.
* `current_source` capability and **Source changed** trigger for TVs that expose `/sources/current`.

</details>

<details>

<summary>v3.5.2</summary>

#### Fixes

* Added missing argument labels to Flow actions so each field in the editor now shows a translated name (App, Source, Channel, …) instead of its internal id.

</details>

<details>

<summary>v3.5.0</summary>

#### Stability

* Major stability work on TVs running Philips' Restlet-based HTTPS server (mostly Android-XTV / MSAF firmware). The TV's HTTPS service used to "saturate and die" after a handful of requests; now it stays healthy through sustained polling. Background details for developers in [`docs/development/restlet-quirks.md`](../development/restlet-quirks.md).
* Devices stay marked **available** in Homey more consistently - explicit availability signals replace the previous heuristic that flipped on every transient `notifyChange` reset.

#### Features

* Verbose per-request and per-poll-cycle logging, gated by `env.DEBUG`. Bug reports can be diagnosed from the logs alone.
* Canonical device IDs: new pairings now use a TV-stable identifier (hardware serial or its encrypted form) instead of the SSDP USN or IP. Existing devices are migrated transparently in the background.

#### Fixes

* `screenstate` set requests use the correct `On`/`Off` values (some firmwares previously got `screenOn`/`screenOff`, which silently no-op'd).

</details>

<details>

<summary>v3.4.0</summary>

#### Features

* **Repair** flow: re-link an existing paired device to a TV at a new IP or with new credentials, without losing the device's identity in Homey (so Flows that reference the device keep working).
* Transport self-correction: if a TV advertises HTTPS support but its HTTPS server stops responding mid-session, the app falls back to HTTP/1925 within a minute instead of waiting for the hourly probe.
* **Probe by IP** mode added to the in-app diagnostic report, for "my TV won't pair" issues where there isn't a paired device yet.
* New developer scripts for authenticated probing from a workstation (`scripts/diagnose-auth.mjs`, `scripts/diagnose-curl.sh`).

</details>

<details>

<summary>v3.3.0</summary>

#### Features

* Diagnostic report generator in the app settings page. Probes every Jointspace endpoint the app uses, looks up the TV's MAC via ARP, and produces a Markdown report you can paste into a GitHub issue.

</details>

<details>

<summary>v3.2.0</summary>

#### Features

* Optional **screen on/off** toggle on TVs that support `/screenstate`. Lets you turn the screen off while audio keeps playing. Conditionally added per device - TVs that don't support it never see the toggle.

</details>

<details>

<summary>v3.1.1</summary>

#### Fixes

* Pairing on TVs that only expose the `/system` endpoint over HTTPS (some 8546-series models): `getSystem()` retries on HTTPS/1926 when the HTTP/1925 response is empty.
* `current_application` capability is cleared when the TV powers off, so Flow conditions like "current app is Netflix" don't keep matching after the TV is in standby.

</details>

<details>

<summary>v3.1.0</summary>

#### Features

* Channel switching: new **Switch to channel** Flow action with autocomplete from the TV's actual channel list.
* Proper source switching on legacy TVs: **Select a source** uses the real `/sources/current` endpoint first and only falls back to a Google Assistant search if that fails (Android TVs).
* Persistent per-device store caches `osType`, `notifyChange` support and the last-set Ambilight mode across restarts.
* Hourly system re-probe picks up firmware-level endpoint changes without a re-pair.

#### Stability

* New `CachedDigestAuth` cuts authenticated request volume roughly in half by caching the digest challenge between requests.
* Quieter offline logging: one line on the reachable → unreachable transition, one on recovery, silent in between.
* Ambilight-mode quirk on MSAF/Linux firmware: the locally-set mode is preferred over the TV-reported mode until the TV catches up.

</details>

<details>

<summary>v3.0.0 - major rewrite</summary>

#### Highlights

* Fixes the long-standing "app stops responding after a while" cluster. The pre-3.0 version imported `setTimeout` from `timers/promises` (the Promise variant) and then called it callback-style at three sites - all three silently no-op'd, which killed the `notifyChange` retry loop on the first non-`ECONNRESET` error and never restarted it.
* **mDNS discovery** added for modern Android Philips TVs (`_philipstv_s_rpc._tcp.local.`), merged with existing SSDP results.
* Working `channel_up` / `channel_down` keys (declared but never wired up in earlier versions).
* More reliable power-on: hits the standard `powerstate` endpoint first; the ChromeCast trick is reserved as fallback.
* More reliable Ambilight-off: sends an `OFF`-style configuration as a backstop for MSAF firmwares that ignore `ambilight/power`.
* Pairing UX: specific error messages instead of generic failures, with the IP-entry view as the right return view after a manual-IP failure.

#### Removed

* `speaker_playing` capability removed - it never reflected real TV state.

#### Requirements

* Requires Homey firmware **v12.2** or newer. (Internally bumped to v12.9 in 3.7 to align with Node 22.)

#### Under the hood

* Full TypeScript rewrite of the driver and supporting code.
* Self-signed HTTPS certificates handled via `httpsAgent { rejectUnauthorized: false }`.
* Pairing body shape switched to `{ access: { scope }, device }` (matches ha-philipsjs / pylips; some firmwares reject the previous shape).
* JSON sanitisation for known broken Philips responses (`{,`, `,,`, `,}`).
* Defensive try/catch on the six remaining command paths (cluster B in the v2.x crash logs).

</details>

<details>

<summary>v2.5.0 - 2023-02-19</summary>

#### Features

* Added more translations to the pairing process (`de`, `fr`, `it`, `sv`, `no`, `es`, `da`, `pl`)
* Improved feedback in the pairing process and handling of more edge-cases
* Added a new "Open Google Assistant with \[input]" action

</details>

<details>

<summary>v2.4.2 - 2023-02-15</summary>

#### Fixes

* Fix getting the installed apps from the device for some already installed devices

</details>

<details>

<summary>v2.4.1 - 2023-02-14</summary>

#### Features

* Refactor pairing and settings to homey compose

#### Fixes

* Fix flow card actions
* Fix flow card triggers
* Fix flow card actions autocomplete

</details>

<details>

<summary>v2.4.0 - 2023-02-13</summary>

#### Features

* Homey SDK v3 upgrade to support the latest Homey models
* New pairing views that follow Homey design standard
* Automatically resolve TV settings such as Jointspace version and authentication method
* Manually add device by ip
* Add device discovery to pairing
* Add translations for `de`, `fr`, `it`, `sv`, `no`, `es`, `da` and `pl`
* Add new `set_ambilight_mode` capability

#### Fixes

* Fix (some) pincode submit errors

</details>
