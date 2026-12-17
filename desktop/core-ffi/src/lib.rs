//! Swift bindings (UniFFI) for the Cloudy desktop core: one `CloudyCore` object with the same surface every shell
//! uses (`call` with the window's call names and a JSON array of arguments, `subscribe`, `shutdown`), and the
//! `PlatformCallback` the Mac app implements (Keychain, Trash, notifications, dialogs, Finder extension, Sparkle).

use std::sync::{Arc, Mutex};

use cloudy_core::app::{Config, Core, Platform};

uniffi::setup_scaffolding!();

/// What went wrong in a call: the core's message ("bad argument", "unknown account", "unknown call", …).
#[derive(Debug, uniffi::Error)]
pub enum CoreError {
    Failed { message: String },
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CoreError::Failed { message } => f.write_str(message),
        }
    }
}

impl std::error::Error for CoreError {}

fn failed(message: impl Into<String>) -> CoreError {
    CoreError::Failed {
        message: message.into(),
    }
}

/// See `cloudy_core::app::Config`.
#[derive(Debug, Clone, uniffi::Record)]
pub struct CoreConfig {
    pub data_dir: String,
    pub home_dir: String,
    pub app_version: String,
    pub dev: bool,
    pub resources_dir: Option<String>,
    pub badge_port_file: Option<String>,
    pub at_login: bool,
}

/// What only the Mac app can do; see `cloudy_core::app::Platform` for each method. Calls may block (dialogs): the
/// core never makes them on the main thread's behalf, so implementations may hop to the main thread and wait.
#[uniffi::export(with_foreign)]
pub trait PlatformCallback: Send + Sync {
    fn secret_get(&self, key: String) -> Option<String>;
    fn secret_set(&self, key: String, value: String) -> bool;
    fn secret_delete(&self, key: String);
    fn secure_storage(&self) -> bool;
    /// true: moved to the Trash.
    fn trash(&self, path: String) -> bool;
    fn notify(&self, title: String, body: String, page: Option<String>, account: Option<String>);
    fn confirm(&self, message: String, detail: String, ok: String, cancel: String) -> bool;
    fn choose_folder(
        &self,
        title: String,
        message: String,
        button: String,
        default_path: String,
    ) -> Option<String>;
    fn open_url(&self, url: String);
    fn show_in_file_manager(&self, path: String);
    fn open_path(&self, path: String);
    fn copy_text(&self, text: String);
    fn set_open_at_login(&self, on: bool);
    fn set_theme(&self, theme: String);
    fn computer_name(&self) -> String;
    fn start_badges(&self, wanted: bool) -> String;
    fn set_badges(&self, on: bool) -> String;
    fn update(&self, action: String) -> String;
}

/// Pushes from the core: `kind` "update" (window state), "menu" (tray menu model) or "open" (a page to show).
#[uniffi::export(with_foreign)]
pub trait CoreListener: Send + Sync {
    fn on_event(&self, kind: String, json: String);
}

struct Bridge(Arc<dyn PlatformCallback>);

impl Platform for Bridge {
    fn secret_get(&self, key: String) -> Option<String> {
        self.0.secret_get(key)
    }
    fn secret_set(&self, key: String, value: String) -> bool {
        self.0.secret_set(key, value)
    }
    fn secret_delete(&self, key: String) {
        self.0.secret_delete(key)
    }
    fn secure_storage(&self) -> bool {
        self.0.secure_storage()
    }
    fn trash(&self, path: String) -> Result<(), String> {
        if self.0.trash(path) {
            Ok(())
        } else {
            Err("Could not move to the Trash".into())
        }
    }
    fn notify(&self, title: String, body: String, page: Option<String>, account: Option<String>) {
        self.0.notify(title, body, page, account)
    }
    fn confirm(&self, message: String, detail: String, ok: String, cancel: String) -> bool {
        self.0.confirm(message, detail, ok, cancel)
    }
    fn choose_folder(
        &self,
        title: String,
        message: String,
        button: String,
        default_path: String,
    ) -> Option<String> {
        self.0.choose_folder(title, message, button, default_path)
    }
    fn open_url(&self, url: String) {
        self.0.open_url(url)
    }
    fn show_in_file_manager(&self, path: String) {
        self.0.show_in_file_manager(path)
    }
    fn open_path(&self, path: String) {
        self.0.open_path(path)
    }
    fn copy_text(&self, text: String) {
        self.0.copy_text(text)
    }
    fn set_open_at_login(&self, on: bool) {
        self.0.set_open_at_login(on)
    }
    fn set_theme(&self, theme: String) {
        self.0.set_theme(theme)
    }
    fn computer_name(&self) -> String {
        self.0.computer_name()
    }
    fn start_badges(&self, wanted: bool) -> String {
        self.0.start_badges(wanted)
    }
    fn set_badges(&self, on: bool) -> String {
        self.0.set_badges(on)
    }
    fn update(&self, action: String) -> String {
        self.0.update(action)
    }
}

/// The core for the Mac app. Every method blocks until the core answers: call them off the main thread.
#[derive(uniffi::Object)]
pub struct CloudyCore {
    core: Mutex<Option<Arc<Core>>>,
}

impl CloudyCore {
    fn core(&self) -> Result<Arc<Core>, CoreError> {
        self.core
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| failed("Cloudy is shutting down"))
    }
}

#[uniffi::export]
impl CloudyCore {
    /// Loads the settings and starts syncing every configured account.
    #[uniffi::constructor]
    pub fn new(
        config: CoreConfig,
        platform: Arc<dyn PlatformCallback>,
    ) -> Result<Arc<Self>, CoreError> {
        let cfg = Config {
            data_dir: config.data_dir.into(),
            home_dir: config.home_dir.into(),
            app_version: config.app_version,
            dev: config.dev,
            resources_dir: config.resources_dir.map(Into::into),
            badge_port_file: config.badge_port_file.map(Into::into),
            at_login: config.at_login,
        };
        let core = Core::new(cfg, Arc::new(Bridge(platform))).map_err(|e| failed(e.to_string()))?;
        Ok(Arc::new(CloudyCore {
            core: Mutex::new(Some(Arc::new(core))),
        }))
    }

    /// One call by name (the Electron window's `cloudy` IPC names); `args_json` is a JSON array. Answers JSON.
    pub fn call(&self, name: String, args_json: String) -> Result<String, CoreError> {
        self.core()?.call(&name, &args_json).map_err(failed)
    }

    pub fn subscribe(&self, listener: Arc<dyn CoreListener>) -> Result<(), CoreError> {
        self.core()?
            .subscribe(Arc::new(move |kind: &str, json: &str| {
                listener.on_event(kind.to_string(), json.to_string())
            }));
        Ok(())
    }

    /// Stops every engine (saving what finished), closes the badge server; later calls fail.
    pub fn shutdown(&self) {
        let core = self.core.lock().unwrap().take();
        if let Some(core) = core {
            core.shutdown();
        }
    }
}
