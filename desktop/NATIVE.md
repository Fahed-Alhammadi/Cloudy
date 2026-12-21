# Cloudy desktop 3.0: native rewrite (work plan)

> Since 3.1 (2026-12-21) the Mac app is the Tauri app too: the SwiftUI app and `core-ffi/` described below are
> gone (`MAC-TAURI-PLAN.md`). The notes on them stay as the record of 3.0.

Owner decision 2026-12-17: replace the Electron app with
- a **Rust core** (sync engine, server API, accounts, app logic) shared by every desktop app,
- a **native SwiftUI Mac app** that links the core through UniFFI,
- a **Tauri 2 app** for Windows and Linux on the same core.

The owner is the only user, so there is **no transition phase**: no settings migration from Electron, no bridge
release, old installs are deleted and the new app installed by hand. Release = `desktop-3.0.0`, GitHub release
`v3.0.0`, Latest. The whole Electron app (`src/`, `package.json`, `electron-builder.json`, `scripts/*.mjs` that only
serve Electron) is removed at the end.

What must not change for users: the sync behaviour of today's engine (`src/main/sync.ts`, read it fully: 3-way
base/local/remote, folder-etag listing cache, inode/node-id move detection, conflicted copies, deletes to trash,
mass-delete question, batch uploads, chunked uploads with resume, `sha256` compare, ignore rules, speed limits,
excluded folders incl. subfolder paths, `held` cancelled transfers, `unknown` unreadable paths left alone,
NFC/case-insensitive names, `.cloudy-tmp-*`), the default folder `~/Cloudy/<username>` (an existing folder there is
adopted through the first-sync compare: nothing is downloaded twice), the server API and its contract, the
file-manager badge protocol (`src/main/finder.ts`: loopback port + secret in `finder.json`) so the existing Windows
DLL (`explorer/`), Linux plugins (`linux/`) and the Finder extension (`finder/`) keep working.

## Layout (all under `desktop/`)

```
desktop/
  Cargo.toml            workspace: core, core-ffi, app/src-tauri
  core/                 crate cloudy-core (no UI, no platform code)
    src/api.rs          HTTP client (reqwest + rustls), chunked + batch uploads, SSE, progress, cancel
    src/sync.rs         the engine (port of sync.ts)
    src/ignore.rs, throttle.rs, accounts.rs, store.rs, finder.rs (badge server), activity.rs, ...
    src/app.rs          the app layer: port of main.ts minus Electron (runs per account, overview, transfers,
                        conflicts, activity, settings, notifications decided here and handed to the platform)
    tests/              integration tests vs a real server (port of test/*.test.ts)
  core-ffi/             UniFFI 0.33 bindings (Swift); PassAuth crates/core-ffi is the reference
  macos/                SwiftUI app (XcodeGen project.yml), Finder Sync extension (moved from finder/)
  app/                  Tauri 2 app for Windows + Linux: src-tauri/ + ui/ (today's src/ui adapted)
  explorer/, linux/, badges/, assets/, legal/  kept
```

## Core interface (both shells use the same surface)

- `Core::new(config, platform: Arc<dyn Platform>)` — config = data dir, home dir, app version, dev flag.
- `call(name: String, args_json: String) -> Result<String>` — the same calls the Electron window makes today through
  the `cloudy` IPC channel (`state`, `login`, `setup`, `setExcluded`, `pause`, `transfers`, `resolveConflict`, ...,
  see `handlers` in `src/main/main.ts`), JSON in and out, so the Tauri UI keeps today's `src/ui` almost as is.
  Swift may wrap the JSON in typed models.
- `subscribe(listener)` — "state changed" pushes (coalesced to ≤ 4 per second like today).
- `Platform` (implemented by each shell): secret store get/set/delete (Mac Keychain, Windows Credential Manager,
  Linux Secret Service via `keyring`; session-only fallback as today), `trash(path)`, `notify(title, body, page)`,
  `open_url`, `show_in_file_manager`, `open_path`, power events (sleep/wake → rescan).

## Rules
- Tests against a real server: brew postgresql@17 scratch cluster on TCP + `node server/src/server.ts`
  (see CLAUDE.md "Commands"); never the owner's server.
- Global ~/.claude/CLAUDE.md §15 (updates: Sparkle 2 on Mac with appcast.xml, Tauri updater on Win/Linux, feeds read
  from `releases/latest/download/...`, never the GitHub API, daily background download + "Restart to update",
  Settings switch on by default, one update key `UPDATE_SIGNING_KEY` in Keys/ and env `desktop-release`) and §16
  (dev builds never touch the installed Cloudy: own bundle id / data dir / no login item / no finder.json in the real
  place). §11 About screen. English only.
- Each stage commits on its branch; nothing is pushed by a subagent.

## Decisions (stage 1, the Rust core)

- **Workspace:** `desktop/Cargo.toml` with `core` (cloudy-core) and `core-ffi` (cloudy-core-ffi, UniFFI 0.33, crate types
  staticlib + cdylib + lib). `app/src-tauri` can join `members` later. Edition 2024, default rustfmt.
- **Same names as Electron:** `App::call(name, args)` takes the `cloudy` IPC channel's call names and its positional
  arguments as a JSON array (`Core::call(name, args_json)` for the FFI), so the existing `src/ui/` pages can be reused
  as they are. Extra calls for the shells' own surfaces: `menu` (tray model), `flyout`, `flyoutDo`, `openPage`, `wake`
  (rescan all after 5 s), `watcherFailed`, `shouldShowWindow`.
- **Pushes:** `subscribe(listener(kind, json))`: `update` (the window state, at most 4 a second, large parts only when
  changed, as in main.ts), `menu` (the tray model, at most once a second and only when it changed), `open` (`{page, id}`).
- **What stays in the shells:** windows, the tray and its panel, the updater (Sparkle / Tauri updater), the login item,
  the Finder/Explorer/Linux extension switch, dialogs, notifications. The core reaches them through `Platform`
  (`update(action)`, `start_badges`, `set_badges`, `confirm`, `choose_folder`, …). Logout's "Sign out of …?" question
  goes through `Platform::confirm` too, so `logout` keeps one call.
- **Tokens:** kept in the system secret store through `Platform::secret_*` (`tokenStored: true` in settings.json, no
  token in the file). Without a secret store the Electron rule stays: session only, unless "Stay signed in" is ticked
  (then Base64 in settings.json, 0600). Tokens that Electron encrypted with safeStorage cannot be read: such an account
  shows as signed out (sign in again keeps its folder and history).
- **Data files:** the same names in the app's data folder (`settings.json`, `sync-state-<id>.json` in the packed v2 form,
  `activity-<id>.json`, `conflicts-<id>.json`); no migration from Electron's folder. Writes are atomic (temp, fsync,
  rename, 0600) and ordered per file. serde_json uses `preserve_order` so files and pushes keep their key order.
- **Engine:** one `Arc<SyncEngine>` per account; its state lock is never held across an await or while listeners run.
  The app never calls an engine method that may emit an event (pause, resume, start, set_excluded) while holding its
  own lock.
- **Speed limits:** two process-wide limiters (`throttle::UPLOAD_LIMIT`, `DOWNLOAD_LIMIT`) shared by every account, as before.
- **Badge server:** was byte-compatible with finder.ts up to 3.0.4 (`{"port","secret","app"}` file, proof line first);
  since 3.0.5 `{"port","key"}` and challenge-response with HMAC-SHA256 (comment at the top of finder.rs). Hello within 10 s,
  limits 512 bytes before hello / 4 MiB per line / 10,000 asks / 8 MiB unread, batches every 250 ms). The pre-hello limit
  counts bytes (Node counted UTF-16 units); no client sends non-ASCII there. `Config.badge_port_file = None` means no
  server (development builds), so a test run never touches the installed app's finder.json.
- **Tests:** the sync tests run against a real server (`CLOUDY_TEST_URL/USER/PASSWORD`), skipped when unset, serialized
  by one lock (they share one account). Every case of `test/sync.test.ts` (61), `accounts.test.ts`, `ignore.test.ts` and
  `finder.test.ts` was ported; `tests/app.rs` adds 2 end-to-end tests of the app layer with a fake `Platform`. The
  Linux-only NFD case skips itself on macOS's folding file system, as in the TypeScript suite.
- **Not ported:** the window, tray, flyout window, updater and update-signature check (`updater.ts`,
  `updateSignature.ts`, `latestVersion.ts`: the shells use Sparkle and the Tauri updater), the Electron login item, and
  `explorer.test.ts` / `badges-linux.test.ts` (they test the Windows DLL and the Linux extension installers, which
  stay shell-side).
- **cargo audit:** no vulnerabilities. Two "unmaintained" notices: `basic-toml` (only in the `cli` feature of
  core-ffi, through UniFFI's bindings generator; never linked into the app) and `chrono` (local-time formatting in the
  engine and app; no known flaw). Replace chrono with `jiff` if the notice turns into an advisory.
- **Swift:** `core-ffi/build-swift.sh` builds arm64 + x86_64 (macOS 14), lipo, `CloudyCoreFFI.xcframework` and
  `Sources/CloudyCore.swift` into `core-ffi/out/` (git-ignored). Checked with a small Swift program: `CloudyCore(config:
  platform:)`, `call("state")`, an error from an unknown call, pushes, `shutdown()`. The core's calls block: the Mac app
  calls them off the main thread.

## Decisions (stage 3, Tauri app)

- **Crate `cloudy-desktop`** (`app/src-tauri`, binary `cloudy`) links `cloudy-core` directly (no FFI). Version
  2.2.0 for now (from `Cargo.toml`; tauri.conf.json has none), 3.0.0 at the release. Tauri 2.13.
- **The window is today's UI**, copied (not moved) to `app/ui` so the Electron app keeps building until it is
  removed. `ui/bridge.js` (a classic script before the page's modules) gives the pages `window.cloudy` over
  `__TAURI__.core.invoke('cloudy', {name, args})` and the window's own `cloudy:update` events; typed arrays (the
  profile picture) are sent as plain number lists. One command, `cloudy`: the main window may make every core call,
  the tray panel only `flyout`, `flyoutHeight`, `flyoutDo` (as Electron's `FLYOUT_CALLS`; checked by window label).
- **CSP in tauri.conf.json**, not in the pages (`default-src 'none'; script-src 'self'; style-src 'self'; img-src
  'self' data:; font-src 'self'; connect-src ipc: http://ipc.localhost`, no inline anything). `withGlobalTauri` on.
  Pages never navigate (`on_navigation` allows only the app's own origin).
- **No dialog plugin.** It replaces `window.confirm` with an async one, so `if (!confirm(…))` would never stop
  anything ("Stop syncing" and "Remove picture" would run without asking). Dialogs come from `rfd` (the library
  under the plugin, same features) in `dialogs.rs`; the pages call `cloudy.ask()` / `cloudy.tell()` (two shell
  commands) instead of `confirm`/`alert` (the only change to `app.js`). Made on the main thread, awaited elsewhere.
- **Start-up:** the core starts asynchronously in `setup` (no blocking of the main thread); window calls made earlier
  wait for it (`watch` channel). The window is made on first show, hidden on close, and gets every `update` push;
  `shouldShowWindow` decides whether it opens at start (also at login). `--hidden` = started at login (the core waits
  15 s). Quit (menu, panel, or any exit request with a code) stops the engines first (bounded 6 s) and then exits;
  closing the window never quits.
- **Data folder:** Tauri's app data folder of the identifier (`%APPDATA%\io.cloudy.desktop`,
  `~/.local/share/io.cloudy.desktop`), or `CLOUDY_USER_DATA`; home = `CLOUDY_HOME` or the real home. No migration
  from Electron's folder (no transition phase).
- **Development builds** (debug): identifier `io.cloudy.desktop.dev` and name "Cloudy Dev" set through
  `Context::config_mut()` before the app runs, so single instance, data folder, secret-store service and autostart
  name are all their own; `badge_port_file = None` (finder.json stays the installed app's) and the core never sets
  the login item when `dev`. The updater never checks in debug builds (they link to the release page).
- **Secrets:** `keyring` 3 (Credential Manager, Secret Service, Keychain in dev runs), service = the identifier,
  user = the core's key. Linux probes the store once at start (a missing entry answers "no entry" when it works);
  no store → `secure_storage = false`, so the core's session-only rule applies. `CLOUDY_TEST_WEAK_STORE=1` (debug)
  acts as such a desktop.
- **Tray:** the menu is rebuilt from the core's `menu` model (same layout as Electron's: first account inline,
  others as submenus, Settings…, update item, Quit). Windows: left click = tray panel, right click = menu; the icon
  follows the taskbar's light/dark (`SystemUsesLightTheme`, looked at every 10 s). Linux: menu only (most tray hosts
  report no clicks) with an extra "Open Cloudy". Menu "Settings…" = the panel's Settings button (`flyoutDo settings`).
- **Tray panel** (`flyout.rs`): 380 px wide, height from the page (200–640), frameless, no taskbar entry, on top,
  hidden on blur (unless `CLOUDY_FLYOUT_STAY`), a click within 250 ms of hiding does not reopen it; placed above the
  icon inside the monitor's work area for any taskbar edge, as main.ts did (unit tests for the placement). Hide,
  quit and the update are the shell's; the other buttons are the core's `flyoutDo`.
- **Notifications:** tauri-plugin-notification. It reports no clicks on Windows/Linux, so a notification cannot
  open its page (Electron could); the page is one click away in the tray. Linux notifications get the app icon.
- **Sleep/wake:** Tauri has no power events; a thread notices the wall clock jumping (> 2 min over a 30 s sleep)
  and calls the core's `wake` (full rescan).
- **Updates** (§15): tauri-plugin-updater, endpoint `releases/latest/download/latest.json`, public key in
  tauri.conf.json from `Keys/UPDATE_SIGNING_PUBLIC_KEY.pem` through `scripts/tauri-update-key.mjs --public` (key id
  0323B73346BD5445, the project's one update key in Tauri's minisign form), `requireSignedVersion`. First check a
  minute after start, then daily while the switch is on; download in the background, then "Restart to update"; never
  restarts by itself; checks the user starts always run (the 30 s answer cache and the 700 ms "Checking…" as in
  Electron). The shell pushes each state change with the new core call **`updateChanged`** (one core commit), which
  also sends the "Cloudy X is ready" notification. Builds that cannot replace themselves (debug, unknown bundle
  type, an AppImage the user may not write) get `available` with the release page link. NSIS installs in passive
  mode; `.deb` installs through pkexec (asks for the administrator password). A 404 from the endpoint (no release
  with latest.json yet) counts as "up to date". `app/scripts/latest-json.mjs` (+ test) writes latest.json for the
  release workflow (Windows x64 NSIS; Linux x64 + arm64 AppImage and .deb with installer-specific keys).
- **Packages:** NSIS (x64, per-user install, WebView2 bootstrapper), AppImage and .deb (x64, arm64), updater
  artifacts signed at build time with `TAURI_SIGNING_PRIVATE_KEY` (the release workflow converts
  `UPDATE_SIGNING_KEY` with `scripts/tauri-update-key.mjs`). Platform resources are package-time overlays
  (`tauri build --config app/src-tauri/packaging/windows.json` / `linux-x64.json` / `linux-arm64.json`), so
  `cargo check` and dev runs need no DLL or .so: Windows ships `explorer/CloudyBadges.dll`, Linux
  `linux/cloudy-badges.py`, the emblem icons and (.deb only, as a `deb.files` entry: linuxdeploy would try to
  bundle KF6 into the AppImage) Dolphin's `cloudyoverlay.so`. The NSIS uninstall hook
  (`packaging/windows/hooks.nsh`, skipped on updates) and the .deb postinst/postrm do what `explorer/installer.nsh`
  and `linux/deb/after-*.sh` did. Legal texts: `app/scripts/notices.mjs` (cargo-about with `about.toml`, fonts,
  Lucide) writes `src-tauri/legal/` (git-ignored); a release build without them fails in build.rs, a debug build
  writes stubs.
- **Badges:** `badges/windows.rs` and `badges/linux.rs` are ports of badges-win.ts / badges-linux.ts (same CLSIDs,
  names, per-user DLL copy `%LOCALAPPDATA%\Cloudy\Explorer\<version>-<size>`, elevated `reg import` of a UTF-16 .reg
  for the HKLM list, Python extensions + emblems in `~/.local/share`), with their tests. finder.json stays in the
  Electron app's place (`%APPDATA%\Cloudy`, `~/.config/Cloudy`) so the DLL and plugins find it unchanged.
- **Checked on this Mac only.** Windows: the crate type-checks and passes clippy for `x86_64-pc-windows-msvc` only
  in a scratch copy with reqwest on native-tls and a stand-in resource compiler: the real build needs the Windows SDK
  (aws-lc-sys's C code includes `windows.h`; tauri-build needs `llvm-rc`/`rc.exe`), which only a Windows runner has.
  Linux was not compiled (GTK/WebKitGTK system libraries); Docker/Colima were not running.

## Decisions (stage 2, Mac app)

- **Project:** `macos/project.yml` (XcodeGen; the `.xcodeproj` and `macos/build/` are git-ignored), macOS 14+, Swift 6
  with complete strict concurrency for the app (module `CloudyMac`, so it does not clash with the core's `CloudyCore`);
  the Finder extension stays Swift 5 (the old file, unchanged). Version 3.0.0 comes from `Cargo.toml` through
  `macos/build.sh`. Details, hooks and layout: `macos/README.md`.
- **Debug vs Release:** Debug is `io.cloudy.desktop.dev` ("Cloudy Dev"), data in `~/Library/Application Support/Cloudy Dev`
  (or `CLOUDY_USER_DATA`), Keychain service `io.cloudy.desktop.dev`, no badge port file, no login item, never registers
  the Finder extension, no Sparkle feed or key (no updater at all). Release is `io.cloudy.desktop`, data in
  `~/Library/Application Support/Cloudy` (the same folder Electron used: the core writes the same file names, but there
  is no migration, per stage 1), `finder.json` there.
- **Threads:** every core call runs on a background queue (`CoreHost`); arguments cross as pre-encoded JSON strings.
  Platform callbacks that need AppKit (dialogs, theme, open) hop to the main thread with `DispatchQueue.main.sync`;
  the core never calls them from the main thread because the app never calls the core there.
- **Window and menu:** an accessory app (`LSUIElement`): the Dock icon shows only while the window is open. The menu
  bar menu is built from the core's `menu` push (first account flat, others as submenus). A login-item start opens no
  window when every account is set up (as Electron). The window is 1100 x 720, min 760 x 560, its own fixed sidebar
  (not NavigationSplitView: its toolbar and collapse button did not fit the design).
- **Pages:** the same pages, texts and order as the Electron window (`src/ui/app.js`), drawn natively with the tokens of
  `src/ui/tokens.css` (the `Cloudy-redesign/` boards were not in the repository; the tokens are the same values).
  Electron's Sync folders "Change…" called a function that did not exist; here it is chooseFolder, a confirm, then
  `setup` with the new folder (the core starts that folder fresh).
- **Secrets:** Keychain generic passwords, service from Info.plist (`CloudyKeychainService`), account = the account id,
  `kSecAttrAccessibleAfterFirstUnlock`. Debug can keep them in a 0600 file instead (`CLOUDY_TEST_SECRETS=file`) so tests
  never touch the Keychain.
- **Updates (§15):** Sparkle 2 (SwiftPM, from 2.10.1), `SUFeedURL` = `releases/latest/download/appcast.xml`,
  `SUPublicEDKey` = the public half of `UPDATE_SIGNING_KEY` (WQH2D+1CRUAjQSSHPYahIgF+ptcPUHEGCvWAcvBGjf8=, derived from
  `Keys/UPDATE_SIGNING_PUBLIC_KEY.pem`), daily check, automatic background download when the Settings switch is on
  (default on), "Restart to update" in the menu and Settings; installs only when asked or at quit. Writing
  `appcast.xml` with `generate_appcast` in the release workflow is stage 3 work.
- **Finder extension:** moved from `finder/` into `macos/Finder/` (the same Swift file and entitlements, Info.plist now
  from the project). `finder/build.sh` is gone. **Still pointing at the old place:** Electron's `npm run dist:mac`
  (package.json) and `scripts/after-pack.cjs`, which the CI mac job uses; they fail on this branch until the Electron app
  and its workflow steps are removed in the next stage.
- **Login item:** `SMAppService.mainApp` (register/unregister), skipped in Debug.
- **Notifications:** `UNUserNotificationCenter`; the click opens the page the core named (`page`, `account` in userInfo).
- **Licenses:** `Resources/legal/LICENSE.txt` (the repository LICENSE) and `third-party.txt` (cargo-about over the
  crates linked into the app, plus Sparkle's license), both written at build time.
- **Seen working** (Debug build against a scratch server 2.9.1): first sign-in (server, sign in, folders), downloads and
  uploads (batch and chunked), excluded folders and a subfolder (partly synced), pause and resume, a conflict and
  "keep this computer's", transfers under a speed limit with cancel and retry, ignore rules, a second account with a
  profile picture, stop syncing with "remove the copies" (edited and new files kept), sign out through the confirm
  dialog, the menu bar menu, every page in light and dark, and the Keychain (item written at sign-in, still signed in
  after a restart, item gone after sign-out). Not seen: Sparkle updating a real install, the Finder extension, login
  item and notifications of a Release build (a Release build would use the installed app's data folder, so it was
  built and inspected, not started).
