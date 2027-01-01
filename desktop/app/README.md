# Cloudy for macOS, Windows and Linux (Tauri)

The desktop sync app: a Tauri 2 shell around the Rust core (`../core`, crate `cloudy-core`). The core syncs, keeps the
accounts and decides what the window shows; this app gives it the system and draws the window, on macOS, Windows
and Linux. `src-tauri/src/mac.rs` holds what only the Mac needs (data folder, Keychain, Login Items, Finder extension,
notifications, app menu); `macos/` holds the Finder Sync extension (Swift) and `build.sh` / `sign.sh`, which build the
Mac app with the extension inside and sign it inside out. Design notes: `../DESIGN.md`.

```
app/
  ui/                 the window and the tray panel (plain HTML, CSS and JS; no build step)
    bridge.js         window.cloudy: call(name, ...args), onUpdate(fn), platform, ask(), tell()
  src-tauri/          crate cloudy-desktop (binary `cloudy`)
    src/main.rs       start-up, plugins, exit handling
    src/shell.rs      the core's Platform: secrets, trash, notifications, dialogs, opening things, login item, theme
    src/commands.rs   the one `cloudy` command (the tray panel may use only its own three calls)
    src/tray.rs       tray icon, its clicks, and the short menu of some Linux desktops (from the core's `menu` model)
    src/linux_tray.rs Cloudy's own tray icon on Linux (D-Bus)
    src/layer.rs      the panel's place on Wayland
    src/linux_session.rs  one copy, notifications and opening things on Linux (D-Bus)
    src/flyout.rs     the tray panel (placement beside the icon)
    src/updater.rs    updates from GitHub releases (tauri-plugin-updater)
    src/badges/       File Explorer overlay handlers (Windows), file manager extensions (Linux)
    src/power.rs      wake from sleep → full rescan
    src/dialogs.rs    native questions and the folder picker (rfd)
    tauri.conf.json   identifier io.cloudy.desktop, CSP, bundle targets, updater endpoint and public key
    packaging/        per-platform resources and installer scripts (used with `tauri build --config`)
    about.toml        accepted licenses for the third-party list
  package.json        the Tauri CLI (build tool only; CI installs it with --ignore-scripts)
  scripts/
    notices.mjs       writes src-tauri/legal/ (LICENSE.txt, third-party.txt) for Settings → About
    latest-json.mjs   writes latest.json (the update manifest) for a release
    check-package.mjs installs and opens a package as a user does, new and over the version before (CI)
    check-window.mjs  runs the packaged app's window for it (Windows, Linux); check-desktop.sh: a small Linux desktop
    check-feed.mjs    checks latest.json, the signatures and, once public, the downloads (update-signature.mjs)
```

## Build and run (development)

From `desktop/`:

```sh
cargo run -p cloudy-desktop
```

A debug build is its own app: identifier `io.cloudy.desktop.dev` ("Cloudy Dev"), its own data folder and secret
store entries, no login item, no file manager badges, no update checks. It never touches an installed Cloudy.
Keep a test run away from your real files too:

```sh
CLOUDY_USER_DATA=/tmp/cloudy-test/data CLOUDY_HOME=/tmp/cloudy-test/home cargo run -p cloudy-desktop
```

It runs on a Mac as well (menu bar icon, the same window), which is handy for working on the window and the core.
Tests: `cargo test -p cloudy-desktop` (panel placement, badge install/uninstall, registry command, DLL copies) and
`node --test app/scripts/latest-json.test.mjs app/scripts/check-feed.test.mjs app/scripts/names.test.mjs`. Lint: `cargo clippy --workspace --all-targets -- -D warnings`.

### Debug switches (debug builds only)

| Variable | Effect |
| --- | --- |
| `CLOUDY_USER_DATA` | data folder (settings, sync state, activity); also honoured by installed builds |
| `CLOUDY_HOME` | the home folder the default sync folder `~/Cloudy/<username>` is made in; also honoured by installed builds |
| `CLOUDY_DEV_FLYOUT=open` | opens the tray panel at start |
| `CLOUDY_FLYOUT_STAY=1` | the tray panel stays open when it loses the focus (screenshots) |
| `CLOUDY_TEST_WEAK_STORE=1` | acts as a Linux desktop without a secret store (sign-ins are kept for the session only unless "Stay signed in" is ticked) |

## Packages

Needs the Tauri CLI (pinned in `app/package.json`: `cd app && npm ci --ignore-scripts`, then `npx tauri …`; or
`cargo install tauri-cli --version "^2" --locked`), and on the
build machine the system's own tools: Windows the MSVC build tools and Windows SDK; Linux
`libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libsecret-1-dev`.

```sh
cd desktop
node app/scripts/notices.mjs                       # legal texts (needs cargo-about); a release build fails without them
# Windows (x64): first build the Explorer DLL (node explorer/build.mjs)
cargo tauri build --config app/src-tauri/packaging/windows.json
# Linux x64 / arm64: first build Dolphin's plugin (linux/dolphin/build.sh) and the layer-shell library
# (linux/layer-shell/build.sh) for that architecture
cargo tauri build --config app/src-tauri/packaging/linux-x64.json
cargo tauri build --config app/src-tauri/packaging/linux-arm64.json
```

Output: `Cloudy_X.Y.Z_x64-setup.exe` (NSIS, per-user install), `Cloudy_X.Y.Z_amd64.AppImage` / `_aarch64.AppImage`,
`Cloudy_X.Y.Z_amd64.deb` / `_arm64.deb`, each with a `.sig` updater signature. Signing needs
`TAURI_SIGNING_PRIVATE_KEY` (the project's update key `UPDATE_SIGNING_KEY` in Tauri's form:
`node scripts/tauri-update-key.mjs --out FILE < Keys/UPDATE_SIGNING_KEY.pem` from the repository root, which
refuses a key that does not match the public key in tauri.conf.json; never commit it). The release then gets latest.json:

```sh
node desktop/app/scripts/latest-json.mjs --dir <folder with the packages> --version X.Y.Z --changelog CHANGELOG.md --out latest.json
```

The Windows installer's uninstall step removes the Explorer handlers (asks for administrator permission when they
were turned on) and the installer's own registry key (`HKCU\Software\Fahed Alhammadi\Cloudy`, its folder and language;
`check-package.mjs` looks for it); the .deb installs Dolphin's plugin and removes it again.

## Release

Push the tag `desktop-X.Y.Z` on a commit of `main` whose files have that version. `.github/workflows/desktop.yml` then does
the rest, and nothing is public before its exact files were installed and opened:

1. **Build and sign, once.** All tests, unless a pull request passed them with the same files, then the
   packages from nothing (the Mac app signed, notarized and stapled), then the updater signatures and `latest.json`.
2. **Draft.** All files go into a draft release `vX.Y.Z`. Installed apps read the latest public release and do not see it.
3. **Check.** On clean runners (Windows, Linux x64 and arm64, macOS) `check-package.mjs` installs each package, signs in to a
   throwaway Cloudy server, syncs a file in both directions, looks at the version and that Cloudy keeps running. Then it does
   the same with the public version before, installs the new one over it, and looks that the sign-in, the folder, the settings
   and the files are still there. On the Mac also the signature, notarization and stapling. What passed is written down
   with its SHA-256.
4. **Publish.** When the dependency audit passed and the files in the draft are exactly the checked ones, that draft becomes public and Latest. Nothing is
   built or uploaded again.
5. **Look.** `check-feed.mjs --public` reads `latest.json` where installed apps read it, downloads every file and checks it
   against the checked files and the public key in `tauri.conf.json`.

**If something fails,** nothing is published and the draft is deleted. A fault in Cloudy or its packages: fix it and release the
next version number, a tag is never moved. Only a runner or a service failed: "Re-run failed jobs"; the same files are
checked and the draft is made again. A release that is public is never changed: a run that is started again leaves it alone and
only looks at it (`scripts/github-release.sh`, tested by `scripts/github-release-test.sh`). The text of the release can be
edited on GitHub at any time, its files not.

Pull requests run the same checks on the packages built there (a throwaway update key, an ad-hoc signature on the Mac).

Not covered by these checks: signing in through the window and the Keychain on the Mac (its web view cannot be driven, so the
sign-in is put into the settings file), an AppImage started through FUSE (runners unpack it), File Explorer, Finder and
file manager badges, the tray, SmartScreen, and the updater's own download and restart. The last one is tried by hand with
test builds when the updater changed, and on Windows after a release (below).

To run a check by hand, on a machine **without** Cloudy (it refuses to touch an installed one, and on a Mac to open the real
app at all):

```sh
CLOUDY_TEST_URL=http://localhost:8080 CLOUDY_TEST_USER=admin CLOUDY_TEST_PASSWORD=... \
  desktop/app/scripts/check-desktop.sh node desktop/app/scripts/check-package.mjs --kind deb --version X.Y.Z --dir packages
```

(`check-desktop.sh` only on Linux; the kinds and options are at the top of `check-package.mjs`.)

## Updates

The installed app reads `https://github.com/Fahed-Alhammadi/Cloudy/releases/latest/download/latest.json` (never the
GitHub API) a minute after it starts and then once a day while Settings → "Look for a new version once a day" is on,
downloads the new version in the background and offers "Restart to update" (menu, tray panel, Settings). It never
restarts by itself. Every package is checked against the public key in `tauri.conf.json` before it is installed.
An AppImage the user may not write, and development builds, only link to the release page.

### Testing an update on Windows

`scripts/windows-update-test.mjs` runs on the owner's Windows test VM (it needs that VM's GUI helper and Playwright
setup, so it does not run anywhere else). It installs an older release from GitHub, signs in to a test server, waits
for the app to download the newest release by itself, presses "Restart and update", and checks that the restarted
app is the new version, is still signed in and uploads a new file. Then it removes the app, its data, the sync folder
and the saved sign-in. Run it after a desktop release is out; the comment at its top shows the command.

### Website pictures from Windows

`scripts/windows-screenshots.mjs` also runs only on that VM. It installs the newest release, signs in to a test server
(use the demo account from `ios/appstore/seed.py`), switches to the light theme and saves Overview, Settings → Sync,
Settings → General, Sync folders, Activity and Transfers as 1100×760 at 2× in `C:\work\Cloudy\_vm\shots\`. Then it
removes the app, its data and the saved sign-in. The comment at its top shows the command; `Website/screenshots/README.md`
says which of them the website and README use.

### Testing an update on a Mac

Test copies keep away from the installed Cloudy: their own identifier, so their own data folder, Keychain items,
login item and Finder extension. With a throwaway key (`npx tauri signer generate --ci -w key -p ""`) and a local feed:

```sh
pub=$(cat key.pub); feed=http://127.0.0.1:18099/latest.json
for v in 3.9.1 3.9.0; do   # the newer one first: build.sh replaces macos/build each time
  CLOUDY_IDENTIFIER=io.cloudy.desktop.test CLOUDY_VERSION=$v CLOUDY_UPDATE_FEED=$feed CLOUDY_UPDATE_PUBKEY="$pub" \
    SIGN_IDENTITY="Developer ID Application: …" app/macos/build.sh
  ditto "app/macos/build/Cloudy Test.app" "v$v/Cloudy.app"
done
COPYFILE_DISABLE=1 tar -czf feed/Cloudy-3.9.1-mac.app.tar.gz -C v3.9.1 Cloudy.app
npx tauri signer sign --private-key-path key --password "" --app-version 3.9.1 feed/Cloudy-3.9.1-mac.app.tar.gz
# feed/latest.json: version 3.9.1, darwin-aarch64 / darwin-x86_64 (+ -app) with that url and the .sig contents
(cd feed && python3 -m http.server 18099 --bind 127.0.0.1) &
open -n v3.9.0/Cloudy.app --env CLOUDY_TEST_INSTALL_UPDATE=1 --env CLOUDY_HOME=/tmp/cloudy-home
```

A minute later the copy downloads 3.9.1 and, because of `CLOUDY_TEST_INSTALL_UPDATE=1` (test copies only), installs
it at once and starts again as 3.9.1. The signature must carry the version (`--app-version`): the app requires it.
Afterwards: stop it by its process id, `pluginkit -r` its extension, and remove
`~/Library/{Application Support,Caches,WebKit,Preferences}/io.cloudy.desktop.test*`. Seen working 2026-12-21
(3.1.0 → 3.1.1, extension and signature intact).
