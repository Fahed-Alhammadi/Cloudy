# Cloudy desktop: design notes

One sync app for macOS, Windows and Linux: a **Rust core** that does all the work and one **Tauri 2 app** that gives it
the system and draws the window.

## Layout (all under `desktop/`)

```
desktop/
  Cargo.toml            workspace: core, app/src-tauri
  core/                 crate cloudy-core (no UI, no platform code)
    src/api.rs          HTTP client (reqwest + rustls), chunked + batch uploads, SSE, progress, cancel
    src/sync.rs         the sync engine
    src/app.rs          the app layer: runs per account, overview, transfers, conflicts, activity, settings,
                        notifications; everything the window shows
    src/ignore.rs, throttle.rs, accounts.rs, store.rs, finder.rs (badge server), ...
    tests/              integration tests against a real server
  app/                  the Tauri app (crate cloudy-desktop, binary `cloudy`): ui/ (window and tray panel),
                        src-tauri/ (the shell; src/mac.rs = what only the Mac needs), macos/ (Finder extension,
                        build.sh, sign.sh)
  explorer/, linux/, badges/, assets/, legal/
```

## The core

- **What it keeps:** the sync behaviour (3-way base/local/remote, folder-etag listing cache, inode/node-id move
  detection, conflicted copies, deletes to the trash, the mass-delete question, batch and chunked uploads with resume,
  `sha256` compare, ignore rules, speed limits, excluded folders incl. subfolder paths, cancelled transfers held,
  unreadable paths left alone, NFC/case-insensitive names, `.cloudy-tmp-*`), the default folder `~/Cloudy/<username>`
  (an existing folder is adopted through the first-sync compare), the server API contract and the badge protocol.
- **Surface:** `App::call(name, args)` takes a call name and its positional arguments as a JSON array (`state`,
  `login`, `setup`, `setExcluded`, `pause`, `transfers`, `resolveConflict`, ...; the shell's own surfaces add `menu`,
  `flyout`, `flyoutDo`, `openPage`, `wake`, `watcherFailed`, `shouldShowWindow`, `updateChanged`).
- **Pushes:** `subscribe(listener(kind, json))`: `update` (window state, at most 4 a second, large parts only when
  changed), `menu` (tray model, at most once a second, only when changed), `open` (`{page, id}`).
- **Platform:** what only the shell can do goes through the `Platform` trait: secret store get/set/delete, trash,
  notify (title, body, page), open a link or path, show in the file manager, dialogs (`confirm`, `choose_folder`), the
  badge switch, the updater (`update(action)`), the login item, the computer's name.
- **Tokens:** in the system secret store (`tokenStored: true` in settings.json, no token in the file). Without a store
  the sign-in lasts the session only, unless "Stay signed in" is ticked (then Base64 in settings.json, 0600).
- **Data files** in the app's data folder: `settings.json`, `sync-state-<id>.json`, `activity-<id>.json`,
  `conflicts-<id>.json`. Writes are atomic (temp, fsync, rename, 0600) and ordered per file; serde_json keeps key order.
- **Engine:** one `Arc<SyncEngine>` per account; its state lock is never held across an await or while listeners run,
  and the app never calls an engine method that may emit an event while holding its own lock.
- **Speed limits:** two process-wide limiters (`throttle::UPLOAD_LIMIT`, `DOWNLOAD_LIMIT`) shared by every account.
- **Badge server** (`finder.rs`): loopback port + key in `finder.json`, challenge and answer with HMAC-SHA256 both
  ways (comment at the top of finder.rs). Limits: hello within 10 s, 512 bytes before hello, 4 MiB per line, 10,000
  asks, 8 MiB unread; batches every 250 ms. `badge_port_file = None` (development builds) means no server.
- **Tests:** the sync tests need a server (`CLOUDY_TEST_URL/USER/PASSWORD`), skip when unset and run one at a time
  (they share one account). `tests/app.rs` tests the app layer with a fake `Platform`. `tests/finder.rs` also drives
  the Windows DLL (`CLOUDY_TEST_EXPLORER`) and the Linux plugin through its harness.
- **cargo audit:** `chrono` carries an "unmaintained" notice (local-time formatting, no known flaw); move to `jiff` if
  it turns into an advisory.

## The Tauri app

- **Window:** plain HTML, CSS and JS in `app/ui` (no build step). `ui/bridge.js` gives the pages `window.cloudy` over
  `invoke('cloudy', {name, args})` and the window's `cloudy:update` events. One command, `cloudy`: the main window may
  make every core call, the tray panel only `flyout`, `flyoutHeight`, `flyoutDo` (checked by window label).
- **Look** (`ui/tokens.css`, kept by hand): clear panels on a still field of colour, light and dark; what opens over
  content (menus, dialogs) and the tray panel are solid, and nothing is blurred. A list is one panel with rows. Menu icons are white
  on a coloured tile (`TILES` in `ui/ui.js`): one meaning, one colour, the same in every Cloudy app. Text at least 4.5:1,
  outlines of fields, boxes and switches 3:1. On Linux without soft shadows (`:root.flat`): drawn without a graphics card they
  cost 20 ms of every full repaint. The windows' own colour is the page's (`GROUND`, `PANEL` in `shell.rs`; a test compares them),
  so nothing white flashes at the start or while a window grows.
- **CSP** in tauri.conf.json (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
  font-src 'self'; connect-src ipc: http://ipc.localhost`, nothing inline). Pages never navigate away.
- **No dialog plugin:** it makes `confirm` asynchronous, so `if (!confirm(…))` would never stop anything. Dialogs come
  from `rfd` in `dialogs.rs`; the pages call `cloudy.ask()` / `cloudy.tell()`.
- **Start-up:** the core starts asynchronously; window calls made earlier wait for it. The window is made on first
  show and hidden on close; `--hidden` = started at login (the core waits 15 s). Quitting stops the engines first
  (at most 6 s); closing the window never quits.
- **Data folder:** macOS `~/Library/Application Support/Cloudy`; Windows `%APPDATA%\io.cloudy.desktop`; Linux
  `~/.local/share/io.cloudy.desktop`; or `CLOUDY_USER_DATA`. Home = `CLOUDY_HOME` or the real home.
- **Development builds** (debug): identifier `io.cloudy.desktop.dev`, name "Cloudy Dev": their own single instance,
  data folder, secret-store entries; no badge server, no login item, no updates. They never touch an installed Cloudy.
  Mac test copies with the Finder extension: `CLOUDY_IDENTIFIER=io.cloudy.desktop.test app/macos/build.sh`.
- **Secrets:** keyring-core with the system's own store (macOS Keychain, Windows Credential Manager, Linux Secret
  Service), service = the identifier, user = the account id. Linux probes the store at start; no store →
  session-only sign-in. `CLOUDY_TEST_WEAK_STORE=1` (debug) acts like such a desktop.
- **Tray:** a left or right click opens the tray panel at once, a second click with the same button within the system's
  double-click time closes it and opens the window (`tray.rs` `Clicks`; the time spent making the panel does not count).
  Windows: the icon follows the taskbar's light/dark. macOS: a menu bar app (`LSUIElement`); the Dock icon shows only
  while the window is open; the app menu has About, Check for Updates…, Settings…, Edit and Window.
- **Tray on Linux** (`linux_tray.rs`): Tauri's icon hears no clicks there, so Cloudy has its own over D-Bus.

  | Desktop | Left | Right | Double |
  |---|---|---|---|
  | KDE, Cinnamon, MATE | panel | panel | window |
  | XFCE, LXQt, others with such a tray | panel | short menu | window |
  | GNOME | short menu | short menu | window |
  | Only the old X11 tray (Tauri's icon) | short menu | short menu | |

  XFCE and LXQt never pass a right click on; GNOME hides an icon without a menu and draws the menu itself. The short
  menu is built from the core's `menu` model. The icon is a drawing the desktop paints in its bar's text colour.
- **Panel on Wayland** (`layer.rs`): an app may not place its windows there, so the panel is a layer surface, through
  GTK's layer-shell library (the copy in the packages, `linux/layer-shell/build.sh`, before the system's: older ones crash
  when a tooltip appears just after the panel closed). It must never become a `depends` of the .deb:
  the updater installs with `dpkg -i`, which fails when a new requirement is missing.
- **Tray panel** (`flyout.rs`): 380 px wide, height from the page (200–640), frameless, on top, hidden on blur; placed
  beside the icon inside the work area for any taskbar edge or the Mac's menu bar. It may cover the icon (Windows' hidden
  icons): a click on it right after it opened counts as the second one of a double click, never as a button.
- **Notifications:** on macOS Apple's User Notifications framework (`mac::notifications`; the page and account travel
  in the request identifier); on Windows the notification plugin's click event; on Linux `linux_session.rs`. A click
  opens the page the notification is about (Conflicts), else the window.
- **One copy, notifications, opening things on Linux** (`linux_session.rs`): own code over D-Bus instead of Tauri's
  plugins, which use an old zbus (RUSTSEC-2026-0724). The names on the bus are the plugins' own, so older copies are
  still found. A program opened from the AppImage gets the desktop's paths back, or it loads the AppImage's libraries
  and does not start.
- **Login item:** macOS registers the app itself with Login Items (SMAppService); a login start is told apart by the
  login Apple event. Windows and Linux use the autostart entry.
- **Sleep/wake:** Tauri has no power events; a thread notices the wall clock jumping and calls the core's `wake`.
- **Updates** (global CLAUDE.md §15): tauri-plugin-updater on every system, endpoint
  `releases/latest/download/latest.json`, public key in tauri.conf.json from `Keys/UPDATE_SIGNING_PUBLIC_KEY.pem`
  (`scripts/tauri-update-key.mjs --public`), `requireSignedVersion` (sign with `--app-version`). First check a minute
  after start, then daily while the switch is on; download in the background, then "Restart to update"; never
  restarts by itself; a check the user starts always runs. Builds that cannot replace themselves get a link to the
  release page. A 404 from the endpoint counts as up to date. `app/scripts/latest-json.mjs` (+ test) writes
  latest.json in the release workflow.
- **Packages:** macOS universal `.app` (Developer ID, notarized) in a `.dmg`, plus `Cloudy-X.Y.Z-mac.app.tar.gz` for
  the updater; Windows NSIS (x64, per-user, WebView2 bootstrapper); Linux AppImage and .deb (x64, arm64). Updater
  artifacts are signed at build time with the key the release workflow derives from `UPDATE_SIGNING_KEY`. Platform
  resources are package-time overlays (`packaging/windows.json`, `linux-x64.json`, `linux-arm64.json`), so `cargo
  check` and dev runs need no DLL or .so. Uninstall hooks: `packaging/windows/hooks.nsh` (skipped on updates) and the
  .deb's `packaging/linux/postinst.sh` / postrm. Legal texts: `app/scripts/notices.mjs` writes `src-tauri/legal/`.
- **Badges:** `badges/windows.rs` (per-user DLL copy, HKCU handlers, the three names in HKLM through one elevated
  `cmd.exe` with constant `reg add` commands; at start they are served only when the names are still there) and `badges/linux.rs` (Python extensions and emblems in `~/.local/share`); macOS turns the Finder
  extension on or off with pluginkit. finder.json lives in `~/Library/Application Support/Cloudy` (macOS),
  `%APPDATA%\Cloudy` (Windows) and `~/.config/Cloudy` (Linux), where the extensions look for it.
