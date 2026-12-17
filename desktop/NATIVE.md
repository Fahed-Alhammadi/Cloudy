# Cloudy desktop 3.0: native rewrite (work plan)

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
- **Badge server:** byte-compatible with finder.ts (`{"port","secret","app"}` file, proof line first, hello within 10 s,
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
