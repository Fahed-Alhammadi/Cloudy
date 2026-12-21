# Plan: the Mac app moves from SwiftUI to Tauri

Status (2026-12-21): **done**. Built on branch `proto/tauri-mac`, released as 3.1.0. Tested on this Mac with test
copies (`io.cloudy.desktop.bridgetest`, Developer ID signed, own data folder): the bridge (SwiftUI 3.0.6 → Sparkle →
Tauri 3.1.0: the Keychain sign-in read without a prompt, sync state kept, files kept syncing, the app starting again
without test settings), a Tauri-to-Tauri update (3.1.0 → 3.1.1 through latest.json, extension and signature intact),
the window, Dock icon, Finder extension switch, a universal build. GitHub CI green on every system. The SwiftUI app
(`macos/`) and the Swift bindings (`core-ffi/`) are removed; the Finder extension lives in `app/macos/Finder`. 3.1.1:
the login item switch and quitting at logout checked on a test copy; clicking a notification opens its page (Mac
through UNUserNotificationCenter in `src-tauri/src/mac.rs`, Windows and Linux through the plugin's click event). The Sparkle
bridge (`Cloudy-X.Y.Z-mac.zip` + `appcast.xml`, step 8) shipped in 3.1.0 and 3.1.1 only, then was removed with
`scripts/appcast.sh` and `SUPublicEDKey` (owner: the only Mac user, reinstalls by hand).

## Why

One desktop app for all three systems. Today every window feature is built twice: SwiftUI on the Mac, HTML in the
Tauri app on Windows and Linux. The sync engine is already shared (Rust core), so syncing does not change.

## What stays the same for the user

- Same app name, same bundle id `io.cloudy.desktop`, same Developer ID signing and notarization.
- Same data folder `~/Library/Application Support/Cloudy` (settings, sync state, activity): nothing is synced again.
- Same saved sign-in in the Keychain: no new sign-in.
- Finder badges, menu bar icon, start at login, notifications, automatic updates.

## What goes away when done

- `desktop/macos/` (the SwiftUI app; its `Finder/` extension moves, see step 3)
- `desktop/core-ffi/` (UniFFI bindings for Swift)
- Sparkle 2 and `scripts/appcast.sh`, after the bridge period (step 8)

## Steps

### 1. The Tauri app on macOS (code)
- Window: keep the prototype's touches; add the see-through sidebar if it looks right (window effect "sidebar" and a
  transparent sidebar background), else leave it opaque.
- Menu bar app: no Dock icon (`LSUIElement` in the app's Info.plist, as the SwiftUI app has), the template tray icon
  (already in tray.rs).
- **Data folder:** on macOS use `~/Library/Application Support/Cloudy` (Tauri's default would be
  `…/io.cloudy.desktop`). This is what keeps settings and sync state.
- **Sign-in:** the SwiftUI app stores one generic password per account: service `io.cloudy.desktop`, account = the
  account id. The Tauri app's keyring store (apple-native) uses the same service and account, so it reads the same
  item. The Keychain lets the new app read it because it has the same bundle id and team. To prove in step 6.
- **Start at login:** the SwiftUI app registers itself with SMAppService (Login Items). The Tauri autostart plugin
  would add a second, separate LaunchAgent, and Cloudy would start twice. Use SMAppService on macOS too (the same
  registration, through `objc2-service-management`), and tell a login start apart the way the SwiftUI app does (the
  "launched as login item" Apple event), not by `--hidden`.
- Finder badges switch in Settings: turn the Finder extension on and off through `pluginkit`, as Badges.swift does.
- Notifications: Tauri's notification plugin; check they show with the app's name and icon.

### 2. What the SwiftUI app has that the Tauri app must match on the Mac
Go through every SwiftUI screen and the menu bar menu against the Tauri ones, and list differences before step 7
(both draw from the same core models, so most are the same already). Known: About shows "Sparkle" in third-party
licenses today; the Tauri app lists its own.

### 3. Finder extension
- Done: moved to `app/macos/Finder/`, its own small Xcode target (`app/macos/project.yml`).
- Build it, put `CloudyFinder.appex` into `Cloudy.app/Contents/PlugIns/`, then sign inside out (the extension with its
  entitlements first, then the app): reuse `macos/sign.sh`.
- The protocol is already the shared one (finder.json `{port, key}` in the data folder, challenge and answer).

### 4. Packaging in CI (`desktop.yml`, mac job)
- `tauri build --target universal-apple-darwin --bundles app` (one app for Apple chips and Intel), unsigned.
- Add the Finder extension, sign with Developer ID (inside out), the existing start check, dmg, notarize and staple.
- Update files:
  - for the Tauri updater: `Cloudy-X.Y.Z-mac.app.tar.gz` + `.sig`, listed in `latest.json` as `darwin-aarch64` and
    `darwin-x86_64` (the same universal file). `latest-json.mjs` and its test get the two keys.
  - for the bridge (step 8): `Cloudy-X.Y.Z-mac.zip` + `appcast.xml`, as today, now holding the Tauri app.
- Same update key for everything (`UPDATE_SIGNING_KEY`), as today.

### 5. Development builds on the Mac
`io.cloudy.desktop.dev` ("Cloudy Dev"), own data folder and Keychain service, no badges, login item or updates (as
the Tauri dev build already does). The SwiftUI Debug hooks are replaced by the same kind of `debug-command` file for
screenshots (development builds only).

### 6. Tests before any release (none touch the installed Cloudy)
- **Bridge test, isolated:** build the SwiftUI app 3.0.6 and the Tauri app 3.1.0 both with a test bundle id
  (`io.cloudy.desktop.bridgetest`), a throwaway update key and a local feed, signed with the Developer ID (the Mac
  holds it). Start the SwiftUI test app signed in to a test server on the Linux VM, let Sparkle install the Tauri
  test app, then check: same account signed in without a prompt, same sync folder without downloading again,
  start at login registered once, Finder badges, later a Tauri-to-Tauri update.
- Sparkle's checks on the new app (EdDSA signature with the old key, same team, higher version; whether it wants
  `SUPublicEDKey` in the new app's Info.plist) are confirmed in this test. If it does, add the key there.
- Windows and Linux: the existing CI tests and the Windows updater test (`app/scripts/windows-update-test.mjs`).

### 7. Release 3.1.0
- Version 3.1.0: the same features, a new Mac app.
- README, website, privacy policy (Sparkle line), `desktop/README.md`, `NATIVE.md`, the Mac screenshots.
- Global CLAUDE.md §15 says Mac apps use Sparkle: change it for Cloudy (your word needed; other projects keep Sparkle
  unless you decide otherwise).

### 8. Bridge period, then clean-up
- Macs on 3.0.x update through Sparkle to 3.1.0 (the Tauri app). From then on they use `latest.json`.
- Keep shipping `Cloudy-X.Y.Z-mac.zip` and `appcast.xml` with the next releases (global rule: old versions must still
  reach the new one), then stop once no 3.0.x is left (you are the only Mac user; your Mac shows when).
- Then delete `macos/` (except the Finder extension), `core-ffi/`, Sparkle and `appcast.sh`.

## Risks and what happens if something goes wrong

- **The bridge update fails on a Mac:** Sparkle leaves the old app in place; nothing is lost. Fix and release again,
  or install 3.1.0 by hand from the release page.
- **The new app asks for the Keychain or shows signed out:** sign in again once. Step 6 is there to catch it first.
- **Looks less Mac-like than SwiftUI:** that is the trade for one app; the prototype sheet shows how close it is.
- **macOS changes:** a web view follows new macOS looks less closely than SwiftUI; small CSS updates now and then.

## Order and size

Steps 1 to 5 on a branch (a few days of work in all), step 6 before anything is pushed as a release, then 7 and 8.
Your Mac is the real bridge test after the release: your installed Cloudy updates itself to 3.1.0.
