//! The shell: starts the core, keeps its window and tray up to date from the core's pushes, and is the core's
//! `Platform` (secret store, trash, notifications, dialogs, opening things, login item, theme, badges, updater).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use cloudy_core::app::{App, Config, Platform};
use serde_json::{Value, json};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIcon;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(not(target_os = "macos"))]
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt as _;
use tauri_plugin_notification::NotificationExt as _;
use tauri_plugin_opener::OpenerExt as _;
use tokio::sync::watch;

use crate::secrets::Secrets;
use crate::updater::Updater;
use crate::{badges, dialogs, flyout, power, tray};

pub const MAIN: &str = "main";

pub struct Shell {
    pub app: AppHandle,
    core: watch::Sender<Option<Arc<App>>>,
    at_login: bool,
    secrets: Secrets,
    pub updater: Arc<Updater>,
    pub flyout: flyout::Flyout,
    pub tray: Mutex<Option<TrayIcon>>,
    /// Bundled files: legal/, explorer/CloudyBadges.dll (Windows), linux/ (Linux).
    resources: Option<PathBuf>,
    pub version: String,
    quitting: AtomicBool,
    /// Set right before the app exits: an exit asked for now goes through.
    exiting: AtomicBool,
    me: Weak<Shell>,
}

/// Development builds only: an environment switch (never read by installed builds).
pub fn dev_env(name: &str) -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var(name).ok().filter(|v| !v.is_empty())
    } else {
        None
    }
}

impl Shell {
    pub fn new(app: AppHandle, at_login: bool) -> Result<Arc<Shell>, Box<dyn std::error::Error>> {
        let identifier = app.config().identifier.clone();
        let version = app.package_info().version.to_string();
        let resources = app.path().resource_dir().ok();
        let weak_test = dev_env("CLOUDY_TEST_WEAK_STORE").as_deref() == Some("1");
        let secrets = Secrets::new(&identifier, weak_test);
        Ok(Arc::new_cyclic(|me| Shell {
            updater: Updater::new(app.clone(), me.clone()),
            flyout: flyout::Flyout::default(),
            app,
            core: watch::channel(None).0,
            at_login,
            secrets,
            tray: Mutex::default(),
            resources,
            version,
            quitting: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            me: me.clone(),
        }))
    }

    fn me(&self) -> Arc<Shell> {
        self.me.upgrade().expect("shell")
    }

    /// The core, once it has started (window calls made earlier wait for it).
    pub async fn core(&self) -> Arc<App> {
        let mut rx = self.core.subscribe();
        let v = rx.wait_for(|c| c.is_some()).await.expect("core");
        v.clone().expect("core")
    }

    pub fn core_now(&self) -> Option<Arc<App>> {
        self.core.borrow().clone()
    }

    /// One call into the core from the shell itself (menus, the updater); errors only go to the log.
    pub fn spawn_call(&self, name: &'static str, args: Vec<Value>) {
        let me = self.me();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = me.core().await.call(name, args).await {
                eprintln!("Cloudy: {name}: {e}");
            }
        });
    }

    /// Like `spawn_call`, for an action the user chose in a menu: an `{error}` answer is shown in a message.
    pub fn spawn_call_shown(&self, name: &'static str, args: Vec<Value>) {
        let me = self.me();
        tauri::async_runtime::spawn(async move {
            match me.core().await.call(name, args).await {
                Ok(v) => {
                    if let Some(e) = v["error"].as_str() {
                        let _ =
                            crate::dialogs::ask(&me.app, e.to_string(), "OK".into(), None, true)
                                .await;
                    }
                }
                Err(e) => eprintln!("Cloudy: {name}: {e}"),
            }
        });
    }

    /// A click on one of Cloudy's notifications opens the page it is about (`openPage` in the core), else the
    /// window. Set up once, before the first notification: earlier ones report no click.
    fn listen_for_notification_clicks(&self) {
        let shell = Arc::downgrade(&self.me());
        let clicked = move |page: Option<String>, account: Option<String>| {
            let Some(s) = shell.upgrade() else { return };
            match page {
                Some(page) => s.spawn_call(
                    "openPage",
                    vec![page.into(), account.map_or(Value::Null, Value::from)],
                ),
                None => s.show_window(),
            }
        };
        #[cfg(target_os = "macos")]
        if crate::mac::notifications::notifications_available() {
            crate::mac::notifications::set_up(Box::new(clicked));
            return;
        }
        let _ = self.app.notification().on_action(move |a| {
            if a.action_id() != "tap" {
                return;
            }
            let extra = |k: &str| {
                a.notification()
                    .and_then(|n| n.extra().get(k))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            };
            clicked(extra("page"), extra("account"));
        });
    }

    pub fn start(&self) {
        let me = self.me();
        #[cfg(target_os = "macos")]
        let _ = self
            .app
            .set_activation_policy(tauri::ActivationPolicy::Accessory);
        match tray::create(&me) {
            Ok(t) => *self.tray.lock().unwrap() = Some(t),
            Err(e) => eprintln!("Cloudy: tray: {e}"),
        }
        power::watch(Arc::downgrade(&me));
        self.listen_for_notification_clicks();
        tauri::async_runtime::spawn(async move {
            let cfg = me.config();
            let platform: Arc<dyn Platform> = me.clone();
            let core = App::start(cfg, platform).await;
            let weak = Arc::downgrade(&me);
            core.subscribe(Arc::new(move |kind: &str, data: &str| {
                if let Some(me) = weak.upgrade() {
                    me.pushed(kind, data);
                }
            }));
            me.core.send_replace(Some(core.clone()));
            // First run, signed out, or an account still to set up: the window (also when started at login).
            let show = core
                .call("shouldShowWindow", vec![])
                .await
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            // macOS: also when the user opened Cloudy (not the login item), as Mac apps do.
            if show || (cfg!(target_os = "macos") && !me.at_login) {
                me.show_window();
            }
            me.updater.start_schedule();
            if dev_env("CLOUDY_DEV_FLYOUT").as_deref() == Some("open") {
                flyout::toggle(&me, None);
            }
        });
    }

    fn config(&self) -> Config {
        let dev = cfg!(debug_assertions);
        let home_dir = std::env::var_os("CLOUDY_HOME")
            .map(PathBuf::from)
            .or_else(|| self.app.path().home_dir().ok())
            .unwrap_or_else(|| PathBuf::from("."));
        // macOS: the folder the SwiftUI app used (an updated install keeps its settings and sync state).
        #[cfg(target_os = "macos")]
        let default_data = self
            .app
            .path()
            .home_dir()
            .ok()
            .map(|h| crate::mac::data_dir(&h, dev, &self.app.config().identifier));
        #[cfg(not(target_os = "macos"))]
        let default_data = self.app.path().app_data_dir().ok();
        let data_dir = std::env::var_os("CLOUDY_USER_DATA")
            .map(PathBuf::from)
            .or(default_data)
            .unwrap_or_else(|| PathBuf::from("."));
        Config {
            data_dir: data_dir.clone(),
            home_dir,
            app_version: self.version.clone(),
            dev,
            resources_dir: self.resources.clone(),
            // Development builds leave the badges to the installed Cloudy (its finder.json stays its own).
            badge_port_file: if dev {
                None
            } else if cfg!(target_os = "macos") {
                // As the SwiftUI app: in the data folder (a test copy with its own CLOUDY_USER_DATA never writes the
                // installed Cloudy's file; the Finder extension reads ~/Library/Application Support/Cloudy/finder.json).
                Some(data_dir.join("finder.json"))
            } else {
                badge_port_file(&self.app)
            },
            at_login: self.at_login,
        }
    }

    /// The core's pushes: the window state, the tray model, a page to show.
    fn pushed(&self, kind: &str, data: &str) {
        let value: Value = serde_json::from_str(data).unwrap_or(Value::Null);
        match kind {
            "update" => {
                let _ = self.app.emit_to(MAIN, "cloudy:update", value);
            }
            "menu" => tray::apply(&self.me(), &value),
            "open" => self.show_window(),
            _ => {}
        }
    }

    /// Shows the window (made the first time; closing it only hides it).
    pub fn show_window(&self) {
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || {
            // macOS: the Dock icon shows while the window is open (a menu bar app otherwise).
            #[cfg(target_os = "macos")]
            let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
            if let Some(w) = app.get_webview_window(MAIN) {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
                return;
            }
            if let Err(e) = build_main(&app) {
                eprintln!("Cloudy: window: {e}");
            }
        });
    }

    /// "Quit Cloudy": the core stops its engines (bounded) and saves what they finished, then the app exits.
    pub fn quit(&self) {
        if self.quitting.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.me();
        tauri::async_runtime::spawn(async move {
            if let Some(core) = me.core_now() {
                let _ = tokio::time::timeout(Duration::from_secs(6), core.shutdown()).await;
            }
            me.exiting.store(true, Ordering::SeqCst);
            me.app.exit(0);
        });
    }

    /// The process ends now (macOS: the system quit Cloudy): the engines stop first, unless Quit Cloudy did that.
    pub fn stop_before_exit(&self) {
        if self.exiting.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(core) = self.core_now() {
            tauri::async_runtime::block_on(async move {
                let _ = tokio::time::timeout(Duration::from_secs(6), core.shutdown()).await;
            });
        }
    }

    /// The app menu (macOS, mac.rs `app_menu`).
    pub fn app_menu(&self, id: &str) {
        match id {
            "app:about" => self.spawn_call("flyoutDo", vec!["about".into()]),
            "app:check" => {
                self.spawn_call("flyoutDo", vec!["about".into()]);
                self.spawn_call("checkUpdates", vec![]);
            }
            "app:settings" => self.spawn_call("flyoutDo", vec!["settings".into()]),
            "app:quit" => self.quit(),
            _ => {}
        }
    }

    /// An exit asked for by someone else (the system logging out, `app.exit` elsewhere): false while the engines
    /// still have to stop first (`quit` then exits).
    pub fn may_exit(&self) -> bool {
        self.exiting.load(Ordering::SeqCst)
    }

    /// The updater installs and exits by itself (Windows): the core has already stopped its engines.
    pub fn exiting_now(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        self.exiting.store(true, Ordering::SeqCst);
    }

    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn resource(&self, rel: &str) -> Option<PathBuf> {
        self.resources.as_ref().map(|r| r.join(rel))
    }
}

/// The window (`ui/index.html`), 1100 × 720, at least 760 × 560; shown once its page has loaded.
fn build_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let w = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Cloudy")
        .inner_size(1100.0, 720.0)
        .min_inner_size(760.0, 560.0)
        .visible(false)
        .initialization_script(platform_script())
        .on_navigation(app_page)
        .on_page_load(|w, p| {
            if p.event() == PageLoadEvent::Finished {
                let _ = w.show();
                let _ = w.set_focus();
            }
        });
    // macOS: the title bar is part of the window, as in Mac apps (the page leaves room for the window buttons).
    #[cfg(target_os = "macos")]
    let w = w
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let w = w.build()?;
    let hide = w.clone();
    w.on_window_event(move |e| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = hide.hide();
            // macOS: back to a menu bar app without a Dock icon.
            #[cfg(target_os = "macos")]
            let _ = hide
                .app_handle()
                .set_activation_policy(tauri::ActivationPolicy::Accessory);
        }
    });
    Ok(w)
}

/// `window.cloudy.platform` in the pages ("darwin", "win32", "linux", as Electron's `process.platform` was).
pub fn platform_script() -> String {
    let p = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(windows) {
        "win32"
    } else {
        "linux"
    };
    format!("window.__CLOUDY_PLATFORM__ = {p:?};")
}

/// The pages never navigate: only the app's own files load in its windows (links open in the browser).
pub fn app_page(url: &url::Url) -> bool {
    // Only the app's own origin: `tauri://localhost` (macOS, Linux) or `http(s)://tauri.localhost` (Windows), with no
    // port. A page of another local server (a dev server, a Cloudy web app on localhost) must never load here: it
    // could call the `cloudy` command with this window's rights.
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" | "https" => url.host_str() == Some("tauri.localhost") && url.port().is_none(),
        _ => false,
    }
}

/// Where the file manager extensions find the badge server: a fixed place in the real home folder, the same as
/// the Electron app's (finder.ts), so the existing DLL and Linux plugins keep working.
fn badge_port_file(app: &AppHandle) -> Option<PathBuf> {
    let home = app.path().home_dir().ok()?;
    let dir = if cfg!(windows) {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Roaming"))
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support")
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
    };
    Some(dir.join("Cloudy").join("finder.json"))
}

impl Platform for Shell {
    fn secret_get(&self, key: String) -> Option<String> {
        self.secrets.get(&key)
    }

    fn secret_set(&self, key: String, value: String) -> bool {
        self.secrets.set(&key, &value)
    }

    fn secret_delete(&self, key: String) {
        self.secrets.delete(&key)
    }

    fn secure_storage(&self) -> bool {
        self.secrets.available()
    }

    fn trash(&self, path: String) -> Result<(), String> {
        // macOS: the system's own move to the Trash (NSFileManager), as the SwiftUI app did; the crate's default asks
        // Finder through AppleScript, which makes macOS ask the user to let Cloudy control Finder.
        #[cfg(target_os = "macos")]
        let ctx = {
            use trash::macos::{DeleteMethod, TrashContextExtMacos as _};
            let mut c = trash::TrashContext::default();
            c.set_delete_method(DeleteMethod::NsFileManager);
            c
        };
        #[cfg(not(target_os = "macos"))]
        let ctx = trash::TrashContext::default();
        ctx.delete(Path::new(&path)).map_err(|e| e.to_string())
    }

    fn notify(&self, title: String, body: String, page: Option<String>, account: Option<String>) {
        #[cfg(target_os = "macos")]
        if crate::mac::notifications::notifications_available() {
            crate::mac::notifications::post(&title, &body, page.as_deref(), account.as_deref());
            return;
        }
        // Windows and Linux (and a Mac development run): the plugin; a click comes back through `on_action` with
        // these extras (`listen_for_notification_clicks`).
        let mut n = self
            .app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .extra("page", page)
            .extra("account", account);
        if cfg!(target_os = "linux") {
            n = n.icon("cloudy");
        }
        if let Err(e) = n.show() {
            eprintln!("Cloudy: notification: {e}");
        }
    }

    fn confirm(&self, message: String, detail: String, ok: String, cancel: String) -> bool {
        let text = if detail.is_empty() {
            message
        } else {
            format!("{message}\n\n{detail}")
        };
        dialogs::ask(&self.app, text, ok, Some(cancel), true)
            .blocking_recv()
            .unwrap_or(false)
    }

    fn choose_folder(
        &self,
        title: String,
        _message: String,
        _button: String,
        default_path: String,
    ) -> Option<String> {
        dialogs::pick_folder(&self.app, title, Some(default_path))
            .blocking_recv()
            .ok()
            .flatten()
            .map(|p| p.to_string_lossy().into_owned())
    }

    fn open_url(&self, url: String) {
        let ok = url.starts_with("https://")
            || url.starts_with("http://")
            || url.starts_with("ms-settings:")
            || url.starts_with("x-apple.systempreferences:");
        if ok && let Err(e) = self.app.opener().open_url(url, None::<&str>) {
            eprintln!("Cloudy: open: {e}");
        }
    }

    fn show_in_file_manager(&self, path: String) {
        if let Err(e) = self.app.opener().reveal_item_in_dir(&path) {
            eprintln!("Cloudy: show: {e}");
        }
    }

    fn open_path(&self, path: String) {
        if let Err(e) = self.app.opener().open_path(path, None::<&str>) {
            eprintln!("Cloudy: open: {e}");
        }
    }

    fn copy_text(&self, text: String) {
        let _ = self.app.clipboard().write_text(text);
    }

    fn set_open_at_login(&self, on: bool) {
        // The core never asks in development builds (their login item would start the wrong app).
        #[cfg(target_os = "macos")]
        crate::mac::set_login_item(on);
        #[cfg(not(target_os = "macos"))]
        {
            let a = self.app.autolaunch();
            let r = if on { a.enable() } else { a.disable() };
            if let Err(e) = r {
                eprintln!("Cloudy: open at login: {e}");
            }
        }
    }

    fn set_theme(&self, theme: String) {
        self.app.set_theme(match theme.as_str() {
            "light" => Some(Theme::Light),
            "dark" => Some(Theme::Dark),
            _ => None,
        });
    }

    fn computer_name(&self) -> String {
        // Windows: the name in Settings → System → About; macOS: the one in Settings → General → About (as the
        // SwiftUI app); elsewhere the core asks the host name.
        if cfg!(windows) {
            std::env::var("COMPUTERNAME").unwrap_or_default()
        } else if cfg!(target_os = "macos") {
            std::process::Command::new("/usr/sbin/scutil")
                .args(["--get", "ComputerName"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default()
        } else {
            String::new()
        }
    }

    fn start_badges(&self, wanted: bool) -> String {
        badges::start(self, wanted)
    }

    fn set_badges(&self, on: bool) -> String {
        badges::set(self, on)
    }

    fn update(&self, action: String) -> String {
        self.updater.action(&action)
    }
}

/// A simple tray menu used until the core's first model arrives.
pub fn starting_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let starting = MenuItem::with_id(app, "none", "Starting…", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Cloudy", true, Some("CmdOrCtrl+Q"))?;
    Menu::with_items(app, &[&starting, &quit])
}

/// What a push asks the flyout to do: reload (sent when it is shown again).
pub fn poke_flyout(app: &AppHandle) {
    let _ = app.emit_to(flyout::LABEL, "cloudy:update", json!({}));
}

#[cfg(test)]
mod app_page_tests {
    use super::app_page;

    fn ok(u: &str) -> bool {
        app_page(&url::Url::parse(u).unwrap())
    }

    #[test]
    fn only_the_apps_own_origin_loads() {
        assert!(ok("tauri://localhost/index.html"));
        assert!(ok("http://tauri.localhost/flyout.html"));
        assert!(ok("https://tauri.localhost/index.html"));
        assert!(!ok("http://localhost:8080/"));
        assert!(!ok("http://localhost/"));
        assert!(!ok("http://tauri.localhost:3000/"));
        assert!(!ok("tauri://localhost:5173/"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("file:///etc/passwd"));
    }
}
