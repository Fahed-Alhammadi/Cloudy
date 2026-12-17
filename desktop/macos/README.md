# Cloudy for macOS (native)

The Mac app of Cloudy desktop 3: SwiftUI and AppKit on top of the Rust core (`../core`, through the UniFFI bindings in
`../core-ffi`). It lives in the menu bar; the window opens from the menu, the Dock (while the window is open) or a
notification. The sync engine, accounts, settings and every rule of the app are in the core. This app draws the
window and the menu, and does what only macOS can: Keychain, Trash, notifications, dialogs, login item, Finder
extension and Sparkle updates.

## Build

Needs Xcode 16 or later, Rust with `aarch64-apple-darwin` and `x86_64-apple-darwin`, `xcodegen` and `cargo-about`
(`cargo install cargo-about`).

```sh
desktop/macos/build.sh            # Debug: io.cloudy.desktop.dev, signed ad hoc
desktop/macos/build.sh release    # Release: io.cloudy.desktop, universal (arm64 + x86_64), signed ad hoc
SIGN_IDENTITY="Developer ID Application: …" desktop/macos/build.sh release   # signed for notarization
```

What the script does, in order:

1. `../core-ffi/build-swift.sh` builds the core (release core for a Release app, `PROFILE=debug` for Debug) into
   `../core-ffi/out/` (`CloudyCoreFFI.xcframework`, `Sources/CloudyCore.swift`). `SKIP_CORE=1` skips it.
2. `xcodegen generate` writes `Cloudy.xcodeproj` from `project.yml` (the project is git-ignored).
3. Resolves the Swift packages (Sparkle 2) into `build/SourcePackages`.
4. `legal/notices.sh` writes `build/legal/third-party.txt`: every Rust crate linked into the app (cargo-about,
   `legal/about.toml` + `about.hbs`) and Sparkle's license.
5. `xcodebuild`, then copies the app to `build/<Config>/Cloudy.app`.

The version is the workspace version in `../Cargo.toml`; `BUILD_NUMBER` sets `CFBundleVersion` (default: the same).
Everything the script writes is under `build/` (git-ignored) and `../core-ffi/out/`.

## Run a development build

A Debug build never touches the installed Cloudy (global rule §16):

| | Debug | Release |
|---|---|---|
| Bundle id | `io.cloudy.desktop.dev` (Finder extension `io.cloudy.desktop.dev.finder`) | `io.cloudy.desktop` (`io.cloudy.desktop.finder`) |
| Name | Cloudy Dev | Cloudy |
| Data folder | `~/Library/Application Support/Cloudy Dev`, or `CLOUDY_USER_DATA` | `~/Library/Application Support/Cloudy` |
| Home for default sync folders | `CLOUDY_HOME`, else your home folder | your home folder |
| Keychain service | `io.cloudy.desktop.dev` | `io.cloudy.desktop` |
| Badge port file (`finder.json`) | none: no badge server | `<data>/finder.json` |
| Login item | never registered | SMAppService main app |
| Finder extension | never registered with pluginkit | registered from the app bundle |
| Updates | none (no feed, no key) | Sparkle 2, daily |

Run it with its own folders, outside the real ones:

```sh
CLOUDY_USER_DATA=/tmp/cloudy-dev/data CLOUDY_HOME=/tmp/cloudy-dev/home CLOUDY_TEST_SECRETS=file \
  desktop/macos/build/Debug/Cloudy.app/Contents/MacOS/Cloudy
```

Never start or quit `/Applications/Cloudy.app` while testing, and stop a test copy by its process id.

A local **Release** build has the installed app's identifiers. Do not start it on a Mac where Cloudy is installed (it
would use the real data folder, Keychain items and login item). macOS also registers its Finder extension
(`io.cloudy.desktop.finder`) next to the installed one as soon as the build exists; check with
`pluginkit -m -A -v -i io.cloudy.desktop.finder`, and remove the extra one with
`pluginkit -r <path>/Cloudy.app/Contents/PlugIns/CloudyFinder.appex` before deleting the build.

## Debug-only hooks

All of these exist only in Debug builds (`#if DEBUG`).

Environment:

| Variable | Effect |
|---|---|
| `CLOUDY_USER_DATA`, `CLOUDY_HOME` | data folder and home folder (also honoured by the core) |
| `CLOUDY_TEST_SECRETS=file` | sign-in tokens in `<data>/test-secrets.json` (0600) instead of the Keychain |
| `CLOUDY_TEST_TRASH=<folder>` | "move to the Trash" moves into this folder instead of your own Trash |
| `CLOUDY_TEST_SERVER=<url>` | fills the server address on the sign-in page |
| `CLOUDY_SHOW_WINDOW=1` | opens the window at start even when every account is set up |
| `CLOUDY_PAGE`, `CLOUDY_TAB`, `CLOUDY_LEGAL`, `CLOUDY_THEME` | open a page (`overview`, `folders`, `transfers`, `activity`, `conflicts`, `accounts`, `settings`), a Settings tab (`general`, `sync`, `about`), a license page (`license`, `third-party`), a look (`light`, `dark`) |

Commands: the app reads `<data>/debug-command` every half second (also while a menu or dialog is open), runs each
line, deletes the file and logs results to `<data>/debug-log`. It writes its window number to `<data>/debug-window`,
so `screencapture -l "$(cat <data>/debug-window)" shot.png` captures only this window.

| Line | Effect |
|---|---|
| `page=<page>`, `tab=<tab>`, `legal=<which>`, `theme=<light\|dark\|system>` | as the variables above |
| `add=1` / `add=0` | show or leave the "Add an account" steps |
| `open=<folder path>` | open a row in the Sync folders tree |
| `size=<w>x<h>`, `show=1` | window size; show the window |
| `signin=<server>\|<user>\|<password file>` | sign in without typing (the password is read from the file) |
| `setup=1` | start syncing the account on the Folders step with its offered folder |
| `call=<name> <JSON array>` | any core call, e.g. `call=pause ["<account id>"]`; the answer goes to the log |
| `menu=1` / `menu=0` | open the menu bar menu (its window numbers go to `<data>/debug-menu-window`) / close it |
| `modal=window` / `modal=ok` / `modal=cancel` | write an open dialog's window number to `<data>/debug-modal-window` / answer its first button / close it |

## Layout

```
macos/
  project.yml            XcodeGen: targets Cloudy (app) and CloudyFinder (Finder Sync extension), Sparkle package
  build.sh               the build (Debug or Release), used by CI
  sign.sh                signs a built app inside out (Developer ID for a release, ad hoc in CI checks)
  Cloudy/
    Assets.xcassets      file-type and sync-state icons (from ../src/ui/icons), the cloud symbol, the app tile
    Cloudy.entitlements  empty: not sandboxed (the core reads and writes the sync folders), hardened runtime
    Sources/
      Main.swift         entry point, app delegate, window, data folders (Places), dev/release split
      CoreHost.swift     the core off the main thread: async calls, JSON in and out, pushes
      Models.swift       Decodable models of the core's JSON
      AppModel.swift     observable state for the window, merges the core's pushes, page navigation
      Platform.swift     PlatformCallback: Keychain, Trash, dialogs, open, login item, theme, computer name,
                         Finder extension, updates; notifications (UNUserNotificationCenter)
      Keychain.swift     generic passwords per account (service from Info.plist), Debug file store
      Updater.swift      Sparkle 2 (SPUStandardUpdaterController), "Restart to update"
      Badges.swift       the Finder extension switch through pluginkit
      StatusMenu.swift   the menu bar item and its menu (the core's `menu` model)
      RootView.swift     window shell: sidebar, first-run panel, pages
      SignInView.swift   Server, Sign in and Folders steps (first run and "Add account")
      OverviewPage.swift, FoldersPage.swift, TransfersPage.swift, ActivityPage.swift (also Conflicts),
      AccountsPage.swift, SettingsPage.swift (General, Sync, About, license pages)
      Theme.swift, Format.swift  design tokens (../src/ui/tokens.css), shared views, number and date texts
      Debug.swift        the hooks above (Debug only)
  Finder/                the Finder Sync extension (moved from ../finder), same loopback protocol as before
  legal/                 cargo-about config + template, notices.sh
```

The app icon is `../assets/Cloudy.icon` (Icon Composer), the menu bar icon `../assets/icons/trayMacTemplate*.png`.
License texts in the bundle: `Resources/legal/LICENSE.txt` (the repository's LICENSE) and `third-party.txt`.

## Updates

Sparkle 2 reads `https://github.com/Fahed-Alhammadi/Cloudy/releases/latest/download/appcast.xml` (never the GitHub
API) and checks every download against `SUPublicEDKey` (the public half of `UPDATE_SIGNING_KEY`, the project's one
update key). With "Look for a new version once a day and download it" on (the default) it checks daily, downloads in
the background and offers "Restart to update" in the menu and in Settings; the app never restarts by itself. "Check
for Updates…" always works. The release workflow (`.github/workflows/desktop.yml`, job `mac`) signs the app inside out
with `sign.sh` (Developer ID, hardened runtime, timestamp), notarizes and staples it, and writes `appcast.xml` with
Sparkle's `generate_appcast` and the same key (`scripts/appcast.sh`, which refuses a key that does not match
`SUPublicEDKey`); the release carries `Cloudy-X.Y.Z-mac.dmg`, `Cloudy-X.Y.Z-mac.zip` (the update) and `appcast.xml`.
