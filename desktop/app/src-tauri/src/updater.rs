//! Updates from GitHub releases (global rule 15), with Tauri's updater plugin. The newest version comes from
//! `releases/latest/download/latest.json` (endpoint and public key in tauri.conf.json `plugins.updater`); nothing
//! here calls the GitHub API. Every package is signed with the project's update key (`UPDATE_SIGNING_KEY`, turned
//! into Tauri's form by scripts/tauri-update-key.mjs); the plugin checks the signature, and the version it was made
//! for (`requireSignedVersion`), before anything is installed.
//!
//! A check a minute after the start, then once a day while "Look for a new version once
//! a day" is on; the update downloads in the background; then "Restart to update" (menu, panel, Settings) installs
//! it. The app never restarts by itself. "Check for updates" always works. Builds that cannot replace themselves
//! (development runs, an AppImage the user may not write) only link to the release page. The state is the window's
//! `update` object: idle, checking, none (checkedAt), downloading (version, percent), ready (version), available
//! (version, url), error (message).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::AppHandle;
use tauri::utils::config::BundleType;
#[cfg(not(target_os = "linux"))]
use tauri_plugin_opener::OpenerExt as _;
use tauri_plugin_updater::{Error, Update, UpdaterExt as _};

use crate::shell::Shell;

const RELEASES: &str = "https://github.com/Fahed-Alhammadi/Cloudy/releases";
const FIRST_CHECK: Duration = Duration::from_secs(60);
const DAY: Duration = Duration::from_secs(24 * 3600);

pub struct Updater {
    app: AppHandle,
    shell: Weak<Shell>,
    state: Mutex<Value>,
    /// Downloaded and verified, waiting for "Restart to update".
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    busy: AtomicBool,
    /// The last answer (the newer version, or none), reused for 30 s so repeated clicks don't each ask again.
    last: Mutex<Option<(Instant, Option<Update>)>>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Can this build replace itself? Installed packages (NSIS, .deb, an AppImage the user may write, the Mac app), not
/// development runs.
fn can_install() -> bool {
    if cfg!(debug_assertions) {
        return false;
    }
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::Nsis | BundleType::Deb) => true,
        // macOS: an app the user may replace; not one macOS runs from a read-only copy (App Translocation, an app
        // opened straight from the disk image).
        Some(BundleType::App) => std::env::current_exe().is_ok_and(|p| {
            let p = p.to_string_lossy();
            !p.contains("/AppTranslocation/") && !p.starts_with("/Volumes/")
        }),
        Some(BundleType::AppImage) => {
            std::env::var_os("APPIMAGE").is_some_and(|p| replaceable(std::path::Path::new(&p)))
        }
        _ => false,
    }
}

/// Whether the user may put another file in this one's place, as the updater does: that takes a folder they may write.
/// (The file itself is no use to ask: while it runs, Linux refuses to open it for writing.)
fn replaceable(file: &std::path::Path) -> bool {
    let Some(folder) = file.parent().filter(|_| file.is_file()) else {
        return false;
    };
    let probe = folder.join(format!(".cloudy-update-{}", std::process::id()));
    let ok = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .is_ok();
    if ok {
        let _ = std::fs::remove_file(&probe);
    }
    ok
}

impl Updater {
    pub fn new(app: AppHandle, shell: Weak<Shell>) -> Arc<Updater> {
        Arc::new(Updater {
            app,
            shell,
            state: Mutex::new(json!({ "state": "idle" })),
            ready: Mutex::default(),
            busy: AtomicBool::new(false),
            last: Mutex::default(),
        })
    }

    /// `Platform::update`: "state" answers the state; "check", "install" and "open" act.
    pub fn action(self: &Arc<Self>, what: &str) -> String {
        match what {
            "state" => return self.state.lock().unwrap().to_string(),
            "check" => {
                let me = self.clone();
                tauri::async_runtime::spawn(async move { me.check().await });
            }
            "install" => {
                // off the core's threads: the .deb asks for the administrator password (pkexec)
                let me = self.clone();
                tauri::async_runtime::spawn_blocking(move || me.install());
            }
            "open" => {
                let s = self.state.lock().unwrap().clone();
                let url = s["url"]
                    .as_str()
                    .filter(|u| u.starts_with("https://github.com/"))
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("{RELEASES}/latest"));
                #[cfg(target_os = "linux")]
                crate::linux_session::open(url);
                #[cfg(not(target_os = "linux"))]
                let _ = self.app.opener().open_url(url, None::<&str>);
            }
            _ => {}
        }
        "null".into()
    }

    fn set(&self, state: Value) {
        let ready = (state["state"] == "ready").then(|| state["version"].clone());
        *self.state.lock().unwrap() = state;
        if let Some(shell) = self.shell.upgrade() {
            shell.spawn_call("updateChanged", vec![ready.unwrap_or(Value::Null)]);
        }
    }

    /// Installed builds: a minute after the start, then once a day, while automatic updates are on.
    pub fn start_schedule(self: &Arc<Self>) {
        if cfg!(debug_assertions) {
            return;
        }
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FIRST_CHECK).await;
            loop {
                if me.automatic().await {
                    me.check().await;
                }
                tokio::time::sleep(DAY).await;
            }
        });
    }

    async fn automatic(&self) -> bool {
        let Some(shell) = self.shell.upgrade() else {
            return false;
        };
        let state = shell.core().await.call("state", vec![]).await;
        state.map(|s| s["autoUpdate"] != false).unwrap_or(true)
    }

    pub async fn check(&self) {
        if self.busy.swap(true, Ordering::SeqCst) {
            return;
        }
        if self.state.lock().unwrap()["state"] != "ready" {
            self.set(json!({ "state": "checking" }));
            // "Checking…" stays on screen a moment: a check that answers in 100 ms looks like a dead button.
            let visible = tokio::time::sleep(Duration::from_millis(700));
            let result = self.check_inner().await;
            visible.await;
            if let Err(message) = result {
                self.set(json!({ "state": "error", "message": message }));
            }
        }
        self.busy.store(false, Ordering::SeqCst);
        let ready = self.state.lock().unwrap()["state"] == "ready";
        if ready
            && self.installs_at_once()
            && let Some(s) = self.shell.upgrade()
        {
            s.spawn_call("installUpdate", vec![]);
        }
    }

    /// Update tests on a Mac (desktop/app/README.md): a test copy (another identifier than the release's, made by
    /// `app/macos/build.sh` with CLOUDY_IDENTIFIER) started with CLOUDY_TEST_INSTALL_UPDATE=1 installs a downloaded
    /// update at once, as if "Restart to update" had been clicked. The released app never does.
    fn installs_at_once(&self) -> bool {
        self.app.config().identifier != "io.cloudy.desktop"
            && std::env::var_os("CLOUDY_TEST_INSTALL_UPDATE").is_some_and(|v| v == "1")
    }

    async fn latest(&self) -> Result<Option<Update>, String> {
        if let Some((at, found)) = self.last.lock().unwrap().as_ref()
            && at.elapsed() < Duration::from_secs(30)
        {
            return Ok(found.clone());
        }
        let shell = self.shell.clone();
        let updater = self
            .app
            .updater_builder()
            .on_before_exit(move || {
                // Windows: the installer takes over now (the engines were stopped by `installUpdate`).
                if let Some(s) = shell.upgrade() {
                    s.exiting_now();
                }
            })
            .build()
            .map_err(|e| e.to_string())?;
        let found = match updater.check().await {
            Ok(u) => u,
            // No release with a latest.json yet (or none for this system): nothing newer.
            Err(Error::ReleaseNotFound) => None,
            Err(e) => return Err(e.to_string()),
        };
        *self.last.lock().unwrap() = Some((Instant::now(), found.clone()));
        Ok(found)
    }

    async fn check_inner(&self) -> Result<(), String> {
        let Some(update) = self.latest().await? else {
            self.set(json!({ "state": "none", "checkedAt": now_ms() }));
            return Ok(());
        };
        let version = update.version.clone();
        if !can_install() {
            let url = format!("{RELEASES}/tag/desktop-{version}");
            self.set(json!({ "state": "available", "version": version, "url": url }));
            return Ok(());
        }
        self.set(json!({ "state": "downloading", "version": version, "percent": 0 }));
        let mut got = 0usize;
        let mut shown = 0u64;
        let bytes = update
            .download(
                |chunk, total| {
                    got += chunk;
                    if let Some(t) = total.filter(|t| *t > 0) {
                        let percent = (got as u64 * 100 / t).min(100);
                        if percent != shown {
                            shown = percent;
                            self.set(json!({ "state": "downloading", "version": version, "percent": percent }));
                        }
                    }
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())?;
        *self.ready.lock().unwrap() = Some((update, bytes));
        self.set(json!({ "state": "ready", "version": version }));
        Ok(())
    }

    /// "Restart to update": installs what was downloaded, then starts the new version. Windows: the installer
    /// closes Cloudy and starts it again itself.
    fn install(&self) {
        let Some((update, bytes)) = self.ready.lock().unwrap().take() else {
            // Nothing ready (a second click on "Restart to update"): `installUpdate` already stopped the engines
            // and the badge server, so start them again instead of leaving syncing stopped until the next start.
            if let Some(s) = self.shell.upgrade() {
                s.spawn_call("installFailed", vec![]);
            }
            return;
        };
        let version = update.version.clone();
        match update.install(bytes) {
            Ok(()) => {
                if let Some(s) = self.shell.upgrade() {
                    s.exiting_now();
                }
                // macOS: Tauri's own restart opens the new copy before this one has ended, and the Dock then shows a
                // second icon. A small shell waits for the end instead (mac.rs).
                #[cfg(target_os = "macos")]
                if crate::mac::open_when_ended() {
                    self.app.exit(0);
                    return;
                }
                #[cfg(target_os = "linux")]
                crate::linux_session::give_up_name();
                self.app.restart();
            }
            Err(e) => {
                eprintln!("Cloudy: the update to {version} was not installed: {e}");
                self.set(json!({ "state": "error", "message": e.to_string() }));
                // `installUpdate` stopped the engines and the badge server before installing: start them again.
                if let Some(s) = self.shell.upgrade() {
                    s.spawn_call("installFailed", vec![]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::replaceable;

    #[test]
    fn a_file_in_a_folder_the_user_may_write_can_be_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("Cloudy.AppImage");
        assert!(!replaceable(&file), "not there");
        std::fs::write(&file, "x").unwrap();
        assert!(replaceable(&file));
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    /// The case that kept every AppImage from updating itself: the program is running.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_running_program_can_be_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("running");
        std::fs::copy("/bin/sleep", &file).unwrap();
        let mut child = std::process::Command::new(&file).arg("30").spawn().unwrap();
        let busy = std::fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .is_err();
        let ok = replaceable(&file);
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(busy && ok);
    }
}
