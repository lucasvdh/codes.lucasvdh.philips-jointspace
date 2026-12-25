# AGENTS.md

Rules for AI coding agents (Claude Code, Codex, Cursor, …) working in this repository.
Helping a user whose TV or app doesn't work, without changing code? See [DIAGNOSE.md](DIAGNOSE.md).

---

## About this app

- **App:** Philips TV (`codes.lucasvdh.philips-jointspace`), Homey SDK v3, TypeScript, Node 22.
- **What it does:** controls and monitors Philips TVs on the local network: power, volume, channels, inputs, apps, Ambilight, picture style and remote keys.
- **Platforms:** `local`. Connectivity: `lan`. One driver: `philips-jointspace`.
- **Minimum Homey version:** `>=12.9.0`.
- **Languages:** the manifest and Flow cards are in `en, nl, de, fr, it, sv, no, es, da, pl`. The settings page is in `en` and `nl`; other languages fall back to English.
- **Protocol:** Philips' undocumented JointSpace API, on HTTP/1925 or HTTPS/1926 with digest auth. ADB on TCP 5555 is optional, for what JointSpace can't do on Android TVs.
- **Community topic:** https://community.homey.app/t/14064
- **Docs:** `docs/` is the user-facing GitBook, except `docs/development/`.

Three firmware families behave differently: Android (`os_type` starts with `MSAF_`), Saphi/Linux, and older TVs on API v1 or v5. A fix for one can break another.

App-specific traps (keep this list current):

- **Read `docs/development/restlet-quirks.md` before changing `jointspace-api.ts`, `http-client.ts` or `cached-digest.ts`.** The TV ties the digest challenge to the socket. HTTPS needs keep-alive, `maxSockets: 1` and one request at a time; anything else can make the TV unreachable until it's rebooted.
- **Read `docs/development/poller-design.md` before changing `state-poller.ts` or a `handle…Change` method.** `notifyChange` misses most state changes, so polling stays on. An idle long-poll that ends in a connection reset is normal.
- On `MSAF_` firmware HTTP/1925 only serves `/system` and `/notifychange`. Don't fall back to it when HTTPS fails.
- A 200 doesn't prove the TV did anything: some Google TVs accept `activities/launch` and ignore it.
- A muted TV reports volume 0. Keep the last volume, it's needed to unmute.
- One failed request doesn't mean the TV is off, although `onoff` says so. The playback status only becomes "stopped" when the TV reports standby, or when the API and ADB are both silent.
- `data.id` is the device identity and must not change. Ids from older versions have several formats; compare them through the helpers in `quirks.ts`.
- `setSettings` and `setStoreValue` from the driver don't reach `onSettings`. After a Repair, call `applyRepair()`.
- `setCapabilityOptions` is expensive; only call it when the options change.
- HDMI input ids differ per TV model. Don't hard-code new ones without a scan or report from that model.

---

## Golden rules

1. **Never hand-edit `app.json`.** It is generated from `.homeycompose/**` and `drivers/*/driver.*.compose.json`. Edit those, run `npm run homey-validate` and commit the regenerated `app.json` with them.
2. **No breaking changes for users.** Existing devices, Flow cards, capability ids and values, setting keys and the driver id are a contract. Migrate, don't rename; deprecate old Flow cards and keep them working.
3. **Every bug fix gets a regression test** that fails without the fix.
4. **No unhandled promise rejections.** Every promise is awaited, returned, or ends in `.catch(this.error.bind(this))`.
5. **Homey timers only** in Homey classes (`this.homey.setTimeout`), cleared in `teardown()`.
6. **Flow actions and capability listeners throw on failure,** so the user sees it.
7. **Never log or report credentials.** The diagnostic report is posted publicly; redact anything secret you add to it.
8. **No user data in the repo.** Sanitize IP addresses, MAC addresses and serial numbers in tests and fixtures.
9. **Never publish, release or post publicly, and don't run `homey app run` or `homey app install`, unless asked for that specific action.**

---

## Where things live

| What | Where |
| --- | --- |
| Manifest source | `.homeycompose/app.json` |
| Capabilities, Flow cards, discovery | `.homeycompose/{capabilities,flow,discovery}/` |
| Driver manifest and device settings | `drivers/philips-jointspace/driver.compose.json`, `driver.settings.compose.json` |
| Driver and pairing | `driver.ts`, `pairing-logic.ts`, `pair/*.html`, `repair/*.html` |
| Device | `device.ts` |
| Talking to the TV | `jointspace-api.ts`, `http-client.ts`, `cached-digest.ts` |
| State updates | `state-poller.ts` |
| Differences per firmware | `quirks.ts` |
| Optional capabilities, the TV's settings menu | `capabilities.ts`, `menu.ts` |
| Inputs and ADB | `tv-inputs.ts`, `input-scan.ts`, `adb-*.ts` |
| Wake-on-LAN | `wake.ts` |
| Diagnostic report | `diagnostic.ts`, `diagnostic-analysis.ts`, `activity-log.ts` |
| Flow card listeners | `app.ts` |
| Settings page and its API | `settings/index.html`, `api.ts`, `locales/*.json` |
| Changelogs | `.homeychangelog.json` (App Store), `docs/overview/changelog.md` (detailed) |

Files without a folder are in `drivers/philips-jointspace/`.

---

## Code

- TypeScript `strict`. Prefer Node built-ins; a new runtime dependency needs a good reason.
- Keep decisions, parsing and protocol code free of `homey` imports, in their own module, so they can be tested. Don't add more logic to `device.ts` than needed.
- **Code documents itself.** Only comment what would otherwise be lost: a TV quirk, an issue number, a choice that looks wrong. One or two lines.
- User-facing text is short and plain. New settings page text goes in `locales/en.json` and `locales/nl.json`.

---

## Commands

```bash
npm ci
npm run typecheck
npm test                # compiles to .test-build and runs node --test
npm run homey-validate  # also regenerates app.json
```

Before you say a change is done, `typecheck` and `test` pass. Run `homey-validate` too if you touched compose files, `locales/`, `assets/` or `README*.txt`.

Tests use `node:test` and `node:assert/strict`. Fake the TV with a local server on port `0`; never contact a real TV.

---

## Bugs

1. **Start from the app's own diagnostic report** in the issue. It shows what the TV answered, which Homey's built-in report doesn't. If it's missing, draft a request for it that links to [DIAGNOSE.md](DIAGNOSE.md).
2. Treat the reporter's theory about the cause as a lead, not a fact. Check it against the report and the code.
3. Check whether the latest version still has the problem.
4. If the report didn't show the cause, consider adding what was missing to the report or its analysis (`diagnostic-analysis.ts`).
5. Post replies only after the maintainer approves the text. Keep them short and matter-of-fact.

---

## Commits, pull requests and releases

- Conventional Commits in English, for PR titles too: `feat(scope): …`, `fix(scope): …`, `docs:`, `test:`, `refactor:`, `chore:`. Reference issues as `(#123)`.
- No AI attribution in commits or PR descriptions.
- One topic per PR.
- A version bump is its own commit, `chore: release X.Y.Z`. It updates `.homeycompose/app.json`, `app.json`, `package.json`, `package-lock.json`, `.homeychangelog.json` (all ten languages) and `docs/overview/changelog.md`.
