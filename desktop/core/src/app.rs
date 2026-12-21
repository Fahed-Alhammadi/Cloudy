//! The app layer: everything src/main/main.ts did apart from windows, the tray and the updater. One sync engine per
//! account, sign-in, setup, the window's calls (`call(name, args)` with the same names and positional arguments as the
//! Electron `cloudy` IPC channel), coalesced state pushes (`subscribe`), notifications, conflicts, activity, the file
//! manager badge server. What only the shell can do goes through [`Platform`].

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use base64::Engine as _;
use chrono::{Datelike, Local, TimeZone};
use serde_json::{Map, Value, json};
use tokio::runtime::Handle;

use crate::accounts::{
    Account, MoveResult, NOTIFY_KINDS, Settings, canonical, default_folder, folder_in, folder_name,
    inside, needs_move, notify_default, overlaps, run_move, speed_of, this_platform,
};
use crate::api::{Api, BoxFut, normalize_server};
use crate::error::Error;
use crate::finder::FinderBadges;
use crate::ignore::clean_rule_str;
use crate::store::{Conflict, Store};
use crate::sync::{
    Activity, Badge, EngineEvent, EngineOptions, Phase, Problem, Status, SyncEngine, SyncState,
    state_fits_server,
};
use crate::throttle::{DOWNLOAD_LIMIT, UPLOAD_LIMIT};

/// What the shell gives the core.
#[derive(Debug, Clone)]
pub struct Config {
    /// Settings, sync states, activity and conflicts (the app's own data folder).
    pub data_dir: PathBuf,
    /// Where default sync folders go (~ normally; a temp folder for tests).
    pub home_dir: PathBuf,
    pub app_version: String,
    /// A development build: no badge server unless `badge_port_file` is set, no login item.
    pub dev: bool,
    /// Bundled files (`legal/LICENSE.txt`, `legal/third-party.txt`).
    pub resources_dir: Option<PathBuf>,
    /// Where finder.json goes; None: no badge server (development runs leave the badges to the installed app).
    pub badge_port_file: Option<PathBuf>,
    /// Started by the login item: the first sync waits until the login rush is over.
    pub at_login: bool,
}

/// What only the shell (SwiftUI on the Mac, Tauri on Windows and Linux) can do. Calls may block (a dialog): the core
/// makes them off its async threads.
pub trait Platform: Send + Sync {
    /// The device token of an account, from the system's secret store (Keychain, Credential Manager, Secret Service).
    fn secret_get(&self, key: String) -> Option<String>;
    /// Stores it; false: no secret store here (or it refused).
    fn secret_set(&self, key: String, value: String) -> bool;
    fn secret_delete(&self, key: String);
    /// Whether tokens can be kept protected on this computer (false: Linux without a keyring).
    fn secure_storage(&self) -> bool;
    /// Puts a file or folder in the system's trash; Err: there is none, or the item could not be moved.
    fn trash(&self, path: String) -> Result<(), String>;
    /// A system notification; clicked, the shell calls `openPage` with `page` and `account` when given.
    fn notify(&self, title: String, body: String, page: Option<String>, account: Option<String>);
    /// A question with two buttons; true: the first (`ok`).
    fn confirm(&self, message: String, detail: String, ok: String, cancel: String) -> bool;
    /// A folder chooser; None: cancelled.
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
    /// "system", "light" or "dark".
    fn set_theme(&self, theme: String);
    /// This computer's name as people know it ("Fahed's MacBook Pro").
    fn computer_name(&self) -> String;
    /// At start: puts this copy's file manager extension in place (`wanted`: the user's choice on Windows/Linux).
    /// Answers "on", "off", "unset" (macOS: never chosen) or "missing" (not in this copy).
    fn start_badges(&self, wanted: bool) -> String;
    /// The Settings switch (Windows may ask for administrator permission); answers the state as `start_badges`.
    fn set_badges(&self, on: bool) -> String;
    /// The updater (Sparkle, Tauri): "state" answers its state as JSON ("null": none); "check", "install", "open".
    fn update(&self, action: String) -> String;
}

/// Pushes to the shell: `("update", state)` at most 4 a second, `("menu", tray model)` at most once a second and
/// only when it changed, `("open", {page, id})` when a page should be shown.
pub type EventListener = Arc<dyn Fn(&str, &str) + Send + Sync>;

const ACTIVITY_MAX: usize = 500;
/// Offline this long: "syncing stopped" (once until it is back).
const OFFLINE_NOTIFY_MS: i64 = 30 * 60_000;
const SEND_MS: u64 = 250;
const MENU_MS: u64 = 1000;
const LOGIN_DELAY: Duration = Duration::from_secs(15);

const LINKS: [(&str, &str); 6] = [
    ("website", "https://fahed-alhammadi.github.io/Cloudy/"),
    (
        "help",
        "https://fahed-alhammadi.github.io/Cloudy/support.html",
    ),
    (
        "feedback",
        "https://github.com/Fahed-Alhammadi/Cloudy/issues",
    ),
    (
        "privacy",
        "https://fahed-alhammadi.github.io/Cloudy/privacy-policy.html",
    ),
    ("source", "https://github.com/Fahed-Alhammadi/Cloudy"),
    (
        "install",
        "https://github.com/Fahed-Alhammadi/Cloudy#install",
    ),
];

/// What runs for one account.
#[derive(Default)]
struct Run {
    engine: Option<Arc<SyncEngine>>,
    problems: Vec<Problem>,
    activity_changed: bool,
    /// Suggested folder while the account has none yet (setup).
    default_folder: Option<String>,
    /// Folders this process offered (suggested or chosen in its dialog): `setup` takes no other folder.
    offered: HashSet<String>,
    /// The profile picture as a data: address (its version, the address).
    avatar: Option<(String, String)>,
    me_at: Option<Instant>,
    /// What the listeners already have of the large parts.
    sent_problems: Option<Vec<Problem>>,
    sent_engine: Option<usize>,
    sent_avatar: Option<Option<String>>,
    activity: Vec<Activity>,
    conflicts: Vec<Conflict>,
    storage: Option<(f64, Option<f64>)>,
    server_version: Option<String>,
    offline_since: Option<i64>,
    offline_told: bool,
    last_phase: Option<Phase>,
    last_code: String,
    activity_timer: bool,
}

#[derive(Default)]
struct St {
    settings: Settings,
    runs: HashMap<String, Run>,
    /// Device tokens in memory (from the secret store, or this session only).
    tokens: HashMap<String, String>,
    weak_store: bool,
    go_to: Option<Value>,
    badge_state: Option<String>,
    computer: Option<String>,
    menu_key: String,
    send_pending: bool,
    last_send: Option<Instant>,
    menu_pending: bool,
    last_menu: Option<Instant>,
    started: bool,
}

pub struct App {
    cfg: Config,
    platform: Arc<dyn Platform>,
    store: Arc<Store>,
    st: Mutex<St>,
    /// Changes to accounts (sign in, setup, sign out, folders, the delayed start) run one at a time.
    changing: tokio::sync::Mutex<()>,
    listeners: Mutex<Vec<EventListener>>,
    finder: Mutex<Option<Arc<FinderBadges>>>,
    /// Badge switches, one at a time in the order asked.
    badge_turn: tokio::sync::Mutex<()>,
    me: Weak<App>,
    rt: Handle,
}

type R<T> = std::result::Result<T, String>;

fn bad() -> String {
    "bad argument".into()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn host_of(server: &str) -> String {
    url::Url::parse(server)
        .ok()
        .and_then(|u| {
            u.host_str().map(|h| match u.port() {
                Some(p) => format!("{h}:{p}"),
                None => h.to_string(),
            })
        })
        .unwrap_or_else(|| server.to_string())
}

fn hex6() -> String {
    let mut b = [0u8; 6];
    rand::Rng::fill_bytes(&mut rand::rng(), &mut b);
    hex::encode(b)
}

fn messages() -> HashMap<String, String> {
    [
        (
            "incomplete",
            "The download was incomplete. It is tried again.",
        ),
        (
            "outside",
            "Its folder links to a place outside the sync folder",
        ),
        (
            "case",
            "Another item has the same name with different upper/lower case",
        ),
        ("windowsName", "The name is not allowed on Windows"),
        ("badName", "The name is not allowed"),
        ("spaces", "Names cannot start or end with a space"),
        ("noParent", "Its folder is not on the server yet"),
        ("locked", "The file is in use by another program"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect()
}

fn not_synced(n: usize) -> String {
    if n == 1 {
        "1 item could not be synced".into()
    } else {
        format!("{n} items could not be synced")
    }
}

/// "11:20" today, "Yesterday" / "5 Dec" before.
fn clock_of(ms: i64) -> String {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.format("%H:%M").to_string())
        .unwrap_or_default()
}
fn short_when(ms: i64) -> String {
    let Some(d) = Local.timestamp_millis_opt(ms).single() else {
        return String::new();
    };
    let today = Local::now().date_naive();
    if d.date_naive() == today {
        return clock_of(ms);
    }
    if today.pred_opt() == Some(d.date_naive()) {
        return "Yesterday".into();
    }
    format!("{} {}", d.day(), d.format("%b"))
}

// ---------------------------------------------------------------- argument checks (whatever the window sends)

fn arg(args: &[Value], i: usize) -> &Value {
    args.get(i).unwrap_or(&Value::Null)
}
fn str_arg(v: &Value, max: usize) -> R<String> {
    match v.as_str() {
        Some(s) if s.chars().count() <= max => Ok(s.to_string()),
        _ => Err(bad()),
    }
}
fn is_abs(p: &str) -> bool {
    Path::new(p).is_absolute()
}
fn abs_path(v: &Value) -> R<PathBuf> {
    let p = str_arg(v, 4096)?;
    if !is_abs(&p) || p.contains('\0') {
        return Err(bad());
    }
    Ok(crate::accounts::resolve(Path::new(&p)))
}
/// A folder inside the sync folder, as the window names it: "Projects" or "Projects/Archive 2024" ('' = the top).
fn rel_path(v: &Value, top: bool) -> R<String> {
    let s = str_arg(v, 4096)?;
    if top && s.is_empty() {
        return Ok(s);
    }
    let parts: Vec<&str> = s.split('/').collect();
    if parts.len() > 64
        || parts
            .iter()
            .any(|n| n.is_empty() || *n == "." || *n == ".." || n.contains(['\\', '\0']))
    {
        return Err(bad());
    }
    Ok(s)
}
/// The folders not synced: top-level folders, or folders deeper down.
fn folder_names(v: &Value) -> R<Vec<String>> {
    let list = v.as_array().filter(|a| a.len() <= 10_000).ok_or_else(bad)?;
    let mut out: Vec<String> = vec![];
    for x in list {
        let p = rel_path(x, false)?;
        if !out.contains(&p) {
            out.push(p);
        }
    }
    Ok(out)
}

impl App {
    /// Loads the settings, starts the badge server and every configured account's engine (after a delay when
    /// started at login).
    pub async fn start(cfg: Config, platform: Arc<dyn Platform>) -> Arc<App> {
        let store = Store::new(cfg.data_dir.clone());
        let app = Arc::new_cyclic(|me| App {
            cfg,
            platform,
            store,
            st: Mutex::default(),
            changing: tokio::sync::Mutex::const_new(()),
            listeners: Mutex::default(),
            finder: Mutex::default(),
            badge_turn: tokio::sync::Mutex::const_new(()),
            me: me.clone(),
            rt: Handle::current(),
        });
        app.load().await;
        app
    }

    fn st(&self) -> MutexGuard<'_, St> {
        self.st.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Calls a platform function off the async threads (it may show a dialog).
    async fn blocking<T: Send + 'static>(
        &self,
        f: impl FnOnce(&dyn Platform) -> T + Send + 'static,
    ) -> T {
        let p = self.platform.clone();
        tokio::task::spawn_blocking(move || f(p.as_ref()))
            .await
            .expect("platform call")
    }

    async fn load(self: &Arc<Self>) {
        let settings = self.store.load_settings();
        let weak = !self.platform.secure_storage();
        self.platform
            .set_theme(settings.theme.clone().unwrap_or_else(|| "system".into()));
        {
            let mut st = self.st();
            st.settings = settings;
            st.weak_store = weak;
        }
        self.apply_speed();
        let accounts = self.st().settings.accounts.clone();
        let mut unread = vec![];
        for a in &accounts {
            let activity = self.store.load_activity(&a.id);
            // Accounts from before the Conflicts page: the pairs still in the activity list.
            let mut conflicts = self.store.load_conflicts(&a.id).unwrap_or_else(|| {
                activity
                    .iter()
                    .filter(|x| x.kind == "conflict")
                    .filter_map(|x| {
                        Some(Conflict {
                            path: x.path.clone(),
                            copy: x.copy.clone()?,
                            time: x.time,
                        })
                    })
                    .collect()
            });
            // only pairs whose copy is still there
            if let Some(f) = &a.folder {
                conflicts
                    .retain(|c| crate::fsx::lstat_opt(&join_rel(Path::new(f), &c.copy)).is_some());
            }
            let token = if a.token_stored {
                self.blocking({
                    let id = a.id.clone();
                    move |p| p.secret_get(id)
                })
                .await
            } else if !a.session_only {
                // Stored without real encryption (no keyring, "Stay signed in" ticked).
                a.token
                    .as_ref()
                    .filter(|_| a.token_encrypted != Some(true))
                    .and_then(|t| base64::engine::general_purpose::STANDARD.decode(t).ok())
                    .and_then(|b| String::from_utf8(b).ok())
            } else {
                None
            };
            let mut st = self.st();
            let r = st.runs.entry(a.id.clone()).or_default();
            r.activity = activity;
            r.conflicts = conflicts;
            if let Some(t) = token.filter(|t| !t.is_empty()) {
                st.tokens.insert(a.id.clone(), t);
            } else if a.token_stored {
                unread.push(a.id.clone());
            }
        }
        if !unread.is_empty() {
            let me = self.clone();
            self.rt
                .spawn(async move { me.read_tokens_again(unread).await });
        }
        self.move_old_folders().await;
        let all = self.st().settings.accounts.clone();
        for a in all {
            if a.folder.is_none() {
                self.suggest_folder(&a.id);
            }
        }
        for a in &accounts {
            self.spawn_refresh_me(&a.id);
        }
        if self.cfg.badge_port_file.is_some() {
            let me = self.clone();
            self.rt.spawn(async move { me.start_badges().await });
        }
        let me = self.clone();
        let start_all = async move { me.start_all_engines().await };
        if self.cfg.at_login {
            self.rt.spawn(async move {
                tokio::time::sleep(LOGIN_DELAY).await;
                start_all.await;
            });
        } else {
            start_all.await;
        }
        self.st().started = true;
        self.refresh();
    }

    /// Sign-ins the secret store did not give at start. At login it may not be ready yet (a locked Keychain, a Secret
    /// Service that starts after Cloudy): those accounts would look signed out for the whole run. Asked again for a
    /// few minutes; a token that turns up starts its account. An item that is really gone just stays not found.
    async fn read_tokens_again(self: &Arc<Self>, mut ids: Vec<String>) {
        for wait in [5u64, 10, 20, 30, 60, 120, 300] {
            tokio::time::sleep(Duration::from_secs(wait)).await;
            // signed in again, signed out or removed meanwhile: no longer this one's business
            ids.retain(|id| {
                let st = self.st();
                !st.tokens.contains_key(id)
                    && st
                        .settings
                        .accounts
                        .iter()
                        .any(|a| a.id == *id && a.token_stored)
            });
            let mut found = false;
            for id in ids.clone() {
                let k = id.clone();
                let token = self.blocking(move |p| p.secret_get(k)).await;
                if let Some(t) = token.filter(|t| !t.is_empty()) {
                    let mut st = self.st();
                    let still = !st.tokens.contains_key(&id)
                        && st
                            .settings
                            .accounts
                            .iter()
                            .any(|a| a.id == id && a.token_stored);
                    if still {
                        st.tokens.insert(id.clone(), t);
                        found = true;
                    }
                    drop(st);
                    ids.retain(|x| *x != id);
                    if still {
                        self.spawn_refresh_me(&id);
                    }
                }
            }
            if found {
                self.start_all_engines().await;
                self.refresh();
            }
            if ids.is_empty() {
                return;
            }
        }
    }

    /// Starts the engine of every configured account that has none running (at start, and after an update that
    /// was not installed: `installUpdate` stopped them).
    async fn start_all_engines(self: &Arc<Self>) {
        let _turn = self.changing.lock().await;
        let ids: Vec<String> = self
            .st()
            .settings
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .collect();
        for id in ids {
            let go = {
                let st = self.st();
                let a = st.settings.accounts.iter().find(|a| a.id == id);
                a.is_some_and(|a| configured(&st, a) && a.moving_from.is_none())
                    && st.runs.get(&id).is_none_or(|r| r.engine.is_none())
            };
            if go {
                self.start_engine(&id).await;
            }
        }
    }

    /// Adds a listener for pushes (see [`EventListener`]).
    pub fn subscribe(&self, listener: EventListener) {
        self.listeners.lock().unwrap().push(listener);
        self.refresh();
    }

    fn emit(&self, kind: &str, data: &Value) {
        let list = self.listeners.lock().unwrap().clone();
        let text = data.to_string();
        for l in list {
            l(kind, &text);
        }
    }

    /// One window call; `args` are its positional arguments. Answers JSON (null for none) or an error message.
    pub async fn call(self: &Arc<Self>, name: &str, args: Vec<Value>) -> R<Value> {
        let a = &args;
        let id = || str_arg(arg(a, 0), 64);
        let unit = |_: ()| Value::Null;
        match name {
            "state" => Ok(self.state_call()),
            "login" => {
                let _t = self.changing.lock().await;
                Ok(self
                    .login(
                        arg(a, 0),
                        arg(a, 1),
                        arg(a, 2),
                        arg(a, 3),
                        arg(a, 4),
                        arg(a, 5),
                    )
                    .await)
            }
            "setup" => {
                let _t = self.changing.lock().await;
                self.setup(&id()?, arg(a, 1), arg(a, 2)).await
            }
            "setExcluded" => {
                let _t = self.changing.lock().await;
                self.set_excluded(&id()?, arg(a, 1)).await.map(unit)
            }
            "signInAgain" => {
                let _t = self.changing.lock().await;
                self.sign_in_again(&id()?).await.map(unit)
            }
            "logout" => {
                let _t = self.changing.lock().await;
                self.logout(&id()?).await.map(unit)
            }
            "stopSyncing" => {
                let _t = self.changing.lock().await;
                self.stop_syncing(&id()?, arg(a, 1).as_bool() == Some(true))
                    .await
            }
            "folders" => self.folders(&id()?, arg(a, 1)).await,
            "chooseFolder" => self.choose_folder(&id()?).await,
            "setAvatar" => self.set_avatar(&id()?, arg(a, 1)).await,
            "removeAvatar" => self.remove_avatar(&id()?).await,
            "openLink" => self.open_link(arg(a, 0)).map(unit),
            "legalText" => self.legal_text(arg(a, 0)).map(Value::from),
            "copyVersion" => {
                self.platform.copy_text(self.cfg.app_version.clone());
                Ok(Value::Null)
            }
            "folderHasFiles" => {
                let p = abs_path(arg(a, 0))?;
                Ok(Value::Bool(
                    std::fs::read_dir(p)
                        .map(|d| {
                            d.flatten()
                                .any(|e| !e.file_name().to_string_lossy().starts_with('.'))
                        })
                        .unwrap_or(false),
                ))
            }
            "setOpenAtLogin" => {
                let on = arg(a, 0).as_bool().ok_or_else(bad)?;
                self.st().settings.open_at_login = on;
                self.save_settings().await;
                self.apply_open_at_login();
                Ok(Value::Null)
            }
            "setAutoUpdate" => {
                let on = arg(a, 0).as_bool().ok_or_else(bad)?;
                self.st().settings.auto_update = (!on).then_some(false);
                self.save_settings().await;
                self.refresh();
                Ok(Value::Null)
            }
            "pause" => self.set_paused(&id()?, true).await.map(unit),
            "resume" => self.set_paused(&id()?, false).await.map(unit),
            "syncNow" => {
                if let Some(e) = self.engine(&id()?)? {
                    e.rescan(0);
                }
                Ok(Value::Null)
            }
            "transfers" => Ok(self
                .engine(&id()?)?
                .map(|e| json!(e.transfers(100)))
                .unwrap_or(Value::Null)),
            "cancelTransfer" => {
                let rel = str_arg(arg(a, 1), 4096)?;
                Ok(Value::Bool(
                    self.engine(&id()?)?
                        .is_some_and(|e| e.cancel_transfer(&rel)),
                ))
            }
            "retryTransfers" => {
                let rel = match arg(a, 1) {
                    Value::Null => None,
                    v => Some(str_arg(v, 4096)?),
                };
                if let Some(e) = self.engine(&id()?)? {
                    e.retry_transfers(rel.as_deref());
                }
                Ok(Value::Null)
            }
            "clearCompleted" => {
                if let Some(e) = self.engine(&id()?)? {
                    e.clear_completed();
                }
                Ok(Value::Null)
            }
            "openFolder" => {
                if let Some(f) = self.account(&id()?)?.folder {
                    self.platform.open_path(f);
                }
                Ok(Value::Null)
            }
            "openWeb" => {
                self.platform.open_url(self.account(&id()?)?.server);
                Ok(Value::Null)
            }
            "openRelease" => Ok(Value::from(self.platform.update("open".into()))),
            "checkUpdates" => Ok(Value::from(self.platform.update("check".into()))),
            // Windows and Linux: the installer replaces the running app, so the engines stop and save first.
            // macOS: Sparkle quits Cloudy through the normal quit (which flushes), so nothing stops here: if it
            // installs nothing, syncing simply goes on.
            "installUpdate" => {
                if !cfg!(target_os = "macos") {
                    self.flush().await;
                }
                Ok(Value::from(self.platform.update("install".into())))
            }
            // The shell's install failed or was cancelled after `installUpdate` stopped everything: start again.
            "installFailed" => {
                if self.cfg.badge_port_file.is_some() {
                    self.start_badges().await;
                }
                self.start_all_engines().await;
                self.refresh();
                Ok(Value::Null)
            }
            // The shell's updater changed its state (`Platform::update("state")`): the window and the tray menu are
            // pushed again. With a version: that one was just downloaded and is ready ("When an update is ready").
            "updateChanged" => {
                if let Some(v) = arg(a, 0)
                    .as_str()
                    .filter(|v| !v.is_empty() && v.len() <= 64)
                {
                    let body = if cfg!(target_os = "macos") {
                        "It is installed when you restart or quit Cloudy."
                    } else {
                        "Choose \"Restart to update\" in the menu to install it."
                    };
                    self.notify(
                        Some("update"),
                        format!("Cloudy {v} is ready"),
                        body.into(),
                        None,
                    );
                }
                self.refresh();
                Ok(Value::Null)
            }
            "setBadges" => {
                let on = arg(a, 0).as_bool().ok_or_else(bad)?;
                let state = self.st().badge_state.clone();
                if state.is_none() || state.as_deref() == Some("missing") {
                    return Err(bad());
                }
                self.set_badges_enabled(on).await;
                Ok(json!(self.st().badge_state))
            }
            "overview" => self.overview(&id()?, arg(a, 1)).await,
            "checkServer" => Ok(self.check_server(arg(a, 0)).await),
            "setTheme" => {
                let theme = arg(a, 0)
                    .as_str()
                    .filter(|t| ["system", "light", "dark"].contains(t))
                    .ok_or_else(bad)?
                    .to_string();
                self.st().settings.theme = (theme != "system").then(|| theme.clone());
                self.platform.set_theme(theme);
                self.save_settings().await;
                self.refresh();
                Ok(Value::Null)
            }
            "setSpeed" => {
                let which = arg(a, 0)
                    .as_str()
                    .filter(|w| *w == "up" || *w == "down")
                    .ok_or_else(bad)?;
                let v = speed_of(arg(a, 1)).ok_or_else(bad)?;
                {
                    let mut st = self.st();
                    let s = st.settings.speed.get_or_insert_with(Default::default);
                    if which == "up" {
                        s.up = Some(v)
                    } else {
                        s.down = Some(v)
                    }
                }
                self.apply_speed();
                self.save_settings().await;
                self.refresh();
                Ok(Value::Null)
            }
            "addIgnore" => {
                let rule = clean_rule_str(&str_arg(arg(a, 0), 400)?);
                let Some(rule) = rule else {
                    return Ok(
                        json!({ "error": "Use a name or a pattern such as *.log or build/ — not a path, and not one that matches everything." }),
                    );
                };
                let list = self.st().settings.ignore.clone().unwrap_or_default();
                if list.iter().any(|r| r.to_lowercase() == rule.to_lowercase()) {
                    return Ok(json!({ "error": "That rule is already there." }));
                }
                if list.len() >= 200 {
                    return Ok(json!({ "error": "There are already 200 rules." }));
                }
                let mut next = list;
                next.push(rule);
                self.set_ignore(next);
                self.save_settings().await;
                Ok(json!({ "ok": true }))
            }
            "removeIgnore" => {
                let rule = str_arg(arg(a, 0), 400)?;
                let next: Vec<String> = self
                    .st()
                    .settings
                    .ignore
                    .clone()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|r| *r != rule)
                    .collect();
                self.set_ignore(next);
                self.save_settings().await;
                Ok(Value::Null)
            }
            "ignoreCounts" => {
                let mut out: Map<String, Value> = Map::new();
                for e in self.engines() {
                    for (r, (items, dirs)) in e.ignored_here() {
                        let o = out
                            .entry(r)
                            .or_insert_with(|| json!({ "items": 0, "dirs": 0 }));
                        o["items"] = json!(o["items"].as_u64().unwrap_or(0) + items);
                        o["dirs"] = json!(o["dirs"].as_u64().unwrap_or(0) + dirs);
                    }
                }
                Ok(Value::Object(out))
            }
            "setNotify" => {
                let kind = arg(a, 0)
                    .as_str()
                    .filter(|k| NOTIFY_KINDS.contains(k))
                    .ok_or_else(bad)?
                    .to_string();
                let on = arg(a, 1).as_bool().ok_or_else(bad)?;
                {
                    let mut st = self.st();
                    let mut n = st.settings.notify.clone().unwrap_or_default();
                    n.set(&kind, on);
                    if on == notify_default(&kind) {
                        clear_notify(&mut n, &kind);
                    }
                    st.settings.notify = (n != Default::default()).then_some(n);
                }
                self.save_settings().await;
                self.refresh();
                Ok(Value::Null)
            }
            "showItem" | "openItem" => {
                // An entry in Activity may name a file that was deleted or moved since: say so instead of
                // opening the file manager on nothing (or doing nothing at all).
                let Some(p) = item_path(&self.account(&id()?)?, arg(a, 1))? else {
                    return Ok(Value::Null);
                };
                if crate::fsx::lstat_opt(&p).is_none() {
                    return Ok(json!({ "error": gone_text(&p) }));
                }
                if name == "showItem" {
                    self.platform
                        .show_in_file_manager(p.to_string_lossy().into());
                } else {
                    self.platform.open_path(p.to_string_lossy().into());
                }
                Ok(Value::Null)
            }
            "clearActivity" => {
                // Only the list: no file is touched, here or on the server.
                let id = self.account(&id()?)?.id;
                {
                    let mut st = self.st();
                    let r = st.runs.entry(id.clone()).or_default();
                    r.activity.clear();
                    r.activity_changed = true;
                }
                self.save_activity_now(&id).await;
                self.refresh();
                Ok(Value::Null)
            }
            "removeActivity" => {
                // One entry, found by its time, path and kind (entries have no id). Only the list changes.
                let id = self.account(&id()?)?.id;
                let time = arg(a, 1)
                    .as_i64()
                    .or_else(|| arg(a, 1).as_f64().map(|f| f as i64))
                    .ok_or_else(bad)?;
                let path = str_arg(arg(a, 2), 4096)?;
                let kind = str_arg(arg(a, 3), 64)?;
                let gone = {
                    let mut st = self.st();
                    let r = st.runs.entry(id.clone()).or_default();
                    let i = r
                        .activity
                        .iter()
                        .position(|x| x.time == time && x.path == path && x.kind == kind);
                    if let Some(i) = i {
                        r.activity.remove(i);
                        r.activity_changed = true;
                    }
                    i.is_some()
                };
                if gone {
                    self.save_activity_now(&id).await;
                    self.refresh();
                }
                Ok(Value::Null)
            }
            "conflicts" => self.conflicts(&id()?).await,
            "resolveConflict" => self.resolve_conflict(&id()?, arg(a, 1), arg(a, 2)).await,
            "openOnWeb" => {
                let acc = self.account(&id()?)?;
                let r = str_arg(arg(a, 1), 4096)?;
                let parent = r.rfind('/').map(|i| r[..i].to_string()).unwrap_or_default();
                let folder = self.engine(&acc.id)?.and_then(|e| e.node_id(&parent));
                self.platform.open_url(match folder {
                    Some(f) if !parent.is_empty() => format!("{}/files/{f}", acc.server),
                    _ => acc.server,
                });
                Ok(Value::Null)
            }
            "openNetworkSettings" => {
                if cfg!(target_os = "macos") {
                    self.platform.open_url(
                        "x-apple.systempreferences:com.apple.Network-Settings.extension".into(),
                    );
                } else if cfg!(windows) {
                    self.platform.open_url("ms-settings:network-proxy".into());
                }
                Ok(Value::Null)
            }
            // The shells' own surfaces: tray menu, tray panel, pages opened from notifications, waking up.
            "menu" => Ok(self.menu_model().0),
            "flyout" => Ok(self.flyout_data()),
            "flyoutDo" => self.flyout_do(arg(a, 0), arg(a, 1), arg(a, 2)).await,
            "openPage" => {
                let page = str_arg(arg(a, 0), 32)?;
                let acc = arg(a, 1).as_str().map(str::to_string);
                self.open_page(&page, acc.as_deref());
                Ok(Value::Null)
            }
            "wake" => {
                // a full scan: nothing the watcher missed while asleep stays unseen
                for e in self.engines() {
                    e.rescan(5000);
                }
                Ok(Value::Null)
            }
            "watcherFailed" => {
                for e in self.engines() {
                    e.watcher_failed();
                }
                Ok(Value::Null)
            }
            "shouldShowWindow" => {
                let st = self.st();
                let a = &st.settings.accounts;
                Ok(Value::Bool(
                    a.is_empty() || a.iter().any(|x| !configured(&st, x)),
                ))
            }
            _ => Err("unknown call".into()),
        }
    }

    // ---------------------------------------------------------------- accounts and engines

    fn account(&self, id: &str) -> R<Account> {
        self.st()
            .settings
            .accounts
            .iter()
            .find(|a| a.id == id)
            .cloned()
            .ok_or_else(|| "unknown account".to_string())
    }

    fn engine(&self, id: &str) -> R<Option<Arc<SyncEngine>>> {
        self.account(id)?;
        Ok(self.st().runs.get(id).and_then(|r| r.engine.clone()))
    }

    fn engines(&self) -> Vec<Arc<SyncEngine>> {
        self.st()
            .runs
            .values()
            .filter_map(|r| r.engine.clone())
            .collect()
    }

    fn api_of(&self, a: &Account) -> Arc<Api> {
        let token = self.st().tokens.get(&a.id).cloned().unwrap_or_default();
        Api::new(&a.server, &token)
    }

    async fn save_settings(&self) {
        let s = self.st().settings.clone();
        if let Err(e) = self.store.save_settings(&s).await {
            eprintln!("Cloudy: saving the settings: {e}");
        }
    }

    fn suggest_folder(&self, id: &str) {
        let mut st = self.st();
        let Some(a) = st.settings.accounts.iter().find(|a| a.id == id).cloned() else {
            return;
        };
        let others = other_folders(&st, &a);
        let others: Vec<Option<&Path>> =
            others.iter().map(|o| o.as_deref().map(Path::new)).collect();
        let suggested = default_folder(&self.cfg.home_dir, &a.user, &others)
            .to_string_lossy()
            .to_string();
        let r = st.runs.entry(a.id).or_default();
        r.default_folder = Some(suggested.clone());
        r.offered.insert(suggested);
    }

    /// `save`: the same account and folder go on later (quit, sign in again), so keep what the cycle finished.
    async fn stop_engine(&self, id: &str, save: bool) {
        let e = self.st().runs.get_mut(id).and_then(|r| r.engine.take());
        if let Some(e) = e {
            e.stop(save).await;
        }
    }

    async fn start_engine(self: &Arc<Self>, id: &str) {
        self.stop_engine(id, false).await;
        let a = match self.account(id) {
            Ok(a) => a,
            Err(_) => return,
        };
        if !configured(&self.st(), &a) {
            return self.refresh();
        }
        let folder = PathBuf::from(a.folder.clone().unwrap_or_default());
        let state = self.store.load_state(id);
        // Only a fresh start gets its folder created: once something was synced, a missing folder means a disk that
        // is not mounted (syncing a new, empty one would delete everything on the server).
        if state.as_ref().is_none_or(|s| s.base.is_empty()) {
            let _ = std::fs::create_dir_all(&folder);
        }
        let store = self.store.clone();
        let sid = a.id.clone();
        let save = Arc::new(
            move |s: SyncState| -> BoxFut<'static, crate::error::Result<()>> {
                let (store, sid) = (store.clone(), sid.clone());
                Box::pin(async move { store.save_state(&sid, &s).await.map_err(Error::from) })
            },
        );
        let mut o = EngineOptions::new(
            self.api_of(&a),
            folder.clone(),
            a.root_id.unwrap_or(0),
            save,
            self.trash_fn(true),
        );
        o.excluded = a.excluded.clone();
        o.ignore = self.st().settings.ignore.clone().unwrap_or_default();
        o.state = state;
        o.conflict_label = Some("conflicted copy".into());
        o.messages = messages();
        let me = self.me.clone();
        let cid = a.id.clone();
        o.confirm_deletes = Some(Arc::new(move |count, place| {
            let (me, cid) = (me.clone(), cid.clone());
            Box::pin(async move {
                let Some(me) = me.upgrade() else { return false };
                let message = me.who(
                    &cid,
                    &if place == "local" {
                        format!("{count} files were deleted on the server. Delete them on this computer too?")
                    } else {
                        format!("{count} files were deleted on this computer. Delete them on the server too?")
                    },
                );
                me.blocking(move |p| {
                    p.confirm(
                        message,
                        "Deleted files go to the trash and can be restored.".into(),
                        "Delete".into(),
                        "Keep the files".into(),
                    )
                })
                .await
            })
        }));
        let engine = SyncEngine::new(o);
        let me = self.me.clone();
        let lid = a.id.clone();
        engine.on(Arc::new(move |ev| {
            if let Some(me) = me.upgrade() {
                me.on_engine(&lid, ev);
            }
        }));
        self.st().runs.entry(a.id.clone()).or_default().engine = Some(engine.clone());
        engine.start();
        // Read again now that the engine is stored: a Pause clicked while it was being made found no engine to pause.
        if self.account(id).is_ok_and(|a| a.paused) {
            engine.pause();
        }
        self.refresh();
    }

    /// In notifications and questions, which account it is about (only when there are several).
    fn who(&self, id: &str, text: &str) -> String {
        let st = self.st();
        if st.settings.accounts.len() < 2 {
            return text.to_string();
        }
        match st.settings.accounts.iter().find(|a| a.id == id) {
            Some(a) => format!("{}: {text}", label(&st.settings, a)),
            None => text.to_string(),
        }
    }

    fn on_engine(self: &Arc<Self>, id: &str, ev: &EngineEvent) {
        match ev {
            EngineEvent::Status(s) => self.on_status(id, s),
            EngineEvent::Activity(act) => {
                if act.kind == "conflict" {
                    let name = act.path.rsplit('/').next().unwrap_or(&act.path).to_string();
                    self.notify(
                        Some("conflict"),
                        self.who(id, "Edited in two places"),
                        format!("Kept both versions of {name}. Open Cloudy to choose one."),
                        Some(("conflicts", id)),
                    );
                    if let Some(copy) = &act.copy {
                        {
                            let mut st = self.st();
                            let r = st.runs.entry(id.into()).or_default();
                            r.conflicts.retain(|c| c.copy != *copy);
                            r.conflicts.insert(0, Conflict { path: act.path.clone(), copy: copy.clone(), time: act.time });
                            r.conflicts.truncate(500);
                        }
                        self.keep_conflicts(id);
                    }
                }
                {
                    let mut st = self.st();
                    let r = st.runs.entry(id.into()).or_default();
                    r.activity.insert(0, act.clone());
                    r.activity.truncate(ACTIVITY_MAX);
                    r.activity_changed = true;
                }
                self.keep_activity(id);
                self.schedule_send();
            }
            EngineEvent::Problems(p) => {
                self.st().runs.entry(id.into()).or_default().problems = p.clone();
                self.refresh();
            }
            EngineEvent::Badges(rels) => {
                let finder = self.finder.lock().unwrap().clone();
                let folder = self.account(id).ok().and_then(|a| a.folder);
                if let (Some(f), Some(folder)) = (finder, folder)
                    && f.connected() > 0
                {
                    let root = Path::new(&folder);
                    f.changed(rels.as_ref().map(|list| {
                        list.iter().map(|p| if p.is_empty() { folder.clone() } else { join_rel(root, p).to_string_lossy().into() }).collect()
                    }));
                }
            }
            EngineEvent::Kept(folder) => self.notify(
                None,
                self.who(id, &format!("\"{folder}\" was kept on this computer")),
                "It has changes that are not on the server yet. It is no longer synced; move what you need elsewhere.".into(),
                None,
            ),
            EngineEvent::Transfers => {}
            EngineEvent::Excluded(list) => {
                if let Some(a) = self.st().settings.accounts.iter_mut().find(|x| x.id == id) {
                    a.excluded = list.clone();
                }
                let me = self.clone();
                self.rt.spawn(async move {
                    me.save_settings().await;
                    me.refresh();
                });
            }
        }
    }

    fn on_status(self: &Arc<Self>, id: &str, s: &Status) {
        let (last_phase, last_code, mut offline_since, mut told) = {
            let st = self.st();
            let r = st.runs.get(id);
            (
                r.and_then(|r| r.last_phase),
                r.map(|r| r.last_code.clone()).unwrap_or_default(),
                r.and_then(|r| r.offline_since),
                r.is_some_and(|r| r.offline_told),
            )
        };
        if s.phase == Phase::Auth && last_phase != Some(Phase::Auth) {
            self.notify(
                Some("stopped"),
                self.who(id, "Cloudy signed you out"),
                "Sign in again to keep your files in sync.".into(),
                None,
            );
        }
        let code = s.code.clone().unwrap_or_default();
        if s.phase == Phase::Error && !code.is_empty() && code != last_code {
            if code == "missing-folder" {
                self.notify(
                    Some("stopped"),
                    self.who(id, "Sync folder not found"),
                    "Connect the disk it is on, or choose the folder again in Cloudy.".into(),
                    None,
                );
            }
            if code == "remote-missing" {
                self.notify(
                    Some("stopped"),
                    self.who(id, "The Cloudy folder no longer exists on the server"),
                    "Syncing has stopped. Open Cloudy to see what to do.".into(),
                    None,
                );
            }
        }
        // Offline for a while (not a short gap in the Wi-Fi): told once, until it is back.
        if s.phase == Phase::Offline {
            let since = *offline_since.get_or_insert_with(now_ms);
            if !told && now_ms() - since >= OFFLINE_NOTIFY_MS {
                told = true;
                self.notify(
                    Some("stopped"),
                    self.who(id, "Cloudy can’t reach the server"),
                    "Syncing has stopped for now. Cloudy keeps trying.".into(),
                    None,
                );
            }
        } else if s.phase != Phase::Syncing {
            offline_since = None;
            told = false;
        }
        {
            let mut st = self.st();
            let r = st.runs.entry(id.into()).or_default();
            r.last_code = if s.phase == Phase::Error {
                code
            } else {
                String::new()
            };
            r.offline_since = offline_since;
            r.offline_told = told;
            r.last_phase = Some(s.phase);
        }
        if last_phase != Some(s.phase) {
            // the folder's own badge follows signed out / missing
            let finder = self.finder.lock().unwrap().clone();
            if let (Some(f), Ok(Some(folder))) = (finder, self.account(id).map(|a| a.folder)) {
                f.changed(Some(vec![folder]));
            }
        }
        self.refresh();
    }

    /// A system notification; `kind`: one the user can switch off in Settings (None: always shown).
    fn notify(&self, kind: Option<&str>, title: String, body: String, page: Option<(&str, &str)>) {
        if let Some(k) = kind {
            let on = self
                .st()
                .settings
                .notify
                .as_ref()
                .map(|n| n.get(k))
                .unwrap_or_else(|| notify_default(k));
            if !on {
                return;
            }
        }
        self.platform.notify(
            title,
            body,
            page.map(|p| p.0.to_string()),
            page.map(|p| p.1.to_string()),
        );
    }

    /// Puts a file or folder in the system's trash. No trash there, or the item is in use: a rename tells the two
    /// apart. What cannot be renamed is in use and stays (the engine lists it and tries again); what can is removed
    /// (it is in the server's trash) when `or_delete`. Without `or_delete` (items that may not be on the server) a
    /// failed trash is only reported.
    fn trash_fn(&self, or_delete: bool) -> crate::sync::TrashFn {
        let platform = self.platform.clone();
        Arc::new(
            move |file: PathBuf| -> BoxFut<'static, crate::error::Result<()>> {
                let platform = platform.clone();
                Box::pin(async move {
                    let f = file.clone();
                    let done = tokio::task::spawn_blocking(move || {
                        platform.trash(f.to_string_lossy().into())
                    })
                    .await
                    .map(|r| r.is_ok())
                    .unwrap_or(false);
                    if done {
                        return Ok(());
                    }
                    if !or_delete {
                        return Err(Error::Other(
                            "Could not move the file to the Trash. Nothing was changed.".into(),
                        ));
                    }
                    let aside = file
                        .parent()
                        .unwrap_or(Path::new("/"))
                        .join(format!(".cloudy-tmp-{}", hex6()));
                    if tokio::fs::rename(&file, &aside).await.is_err() {
                        return Err(Error::Io {
                            kind: std::io::ErrorKind::ResourceBusy,
                            busy: true,
                            message: "Could not move to the trash".into(),
                        });
                    }
                    if tokio::fs::remove_dir_all(&aside).await.is_err() {
                        let _ = tokio::fs::remove_file(&aside).await;
                    }
                    Ok(())
                })
            },
        )
    }

    /// Saves an account's conflicts list (small; written at once).
    fn keep_conflicts(self: &Arc<Self>, id: &str) {
        let list = self.st().runs.get(id).map(|r| r.conflicts.clone());
        if let Some(list) = list {
            let (store, id) = (self.store.clone(), id.to_string());
            let me = self.clone();
            self.rt.spawn(async move {
                if me.account(&id).is_ok() {
                    let _ = store.save_conflicts(&id, &list).await;
                }
            });
        }
        self.refresh();
    }

    /// Saves an account's activity a few seconds after it changed (a pass can log thousands of items).
    fn keep_activity(self: &Arc<Self>, id: &str) {
        {
            let mut st = self.st();
            let r = st.runs.entry(id.into()).or_default();
            if r.activity_timer {
                return;
            }
            r.activity_timer = true;
        }
        let me = self.clone();
        let id = id.to_string();
        self.rt.spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            me.save_activity_now(&id).await;
        });
    }

    async fn save_activity_now(&self, id: &str) {
        let list = {
            let mut st = self.st();
            let known = st.settings.accounts.iter().any(|a| a.id == id);
            match st.runs.get_mut(id) {
                Some(r) if r.activity_timer || known => {
                    r.activity_timer = false;
                    known.then(|| r.activity.clone())
                }
                _ => None,
            }
        };
        if let Some(list) = list {
            let _ = self.store.save_activity(id, &list).await;
        }
    }

    fn apply_speed(&self) {
        let speed = self.st().settings.speed.clone().unwrap_or_default();
        let rate = |l: Option<crate::accounts::SpeedLimit>| {
            l.filter(|l| l.on)
                .map(|l| l.mbps * 1024.0 * 1024.0)
                .unwrap_or(0.0)
        };
        UPLOAD_LIMIT.set(rate(speed.up));
        DOWNLOAD_LIMIT.set(rate(speed.down));
    }

    fn set_ignore(&self, list: Vec<String>) {
        self.st().settings.ignore = (!list.is_empty()).then(|| list.clone());
        for e in self.engines() {
            e.set_ignore(list.clone());
        }
        self.refresh();
    }

    async fn set_paused(&self, id: &str, paused: bool) -> R<()> {
        {
            let mut st = self.st();
            let a = st
                .settings
                .accounts
                .iter_mut()
                .find(|a| a.id == id)
                .ok_or("unknown account")?;
            a.paused = paused;
        }
        self.save_settings().await;
        if let Some(e) = self.engine(id)? {
            if paused { e.pause() } else { e.resume() }
        }
        self.refresh();
        Ok(())
    }

    fn apply_open_at_login(&self) {
        if !self.cfg.dev {
            self.platform
                .set_open_at_login(self.st().settings.open_at_login);
        }
    }

    // ---------------------------------------------------------------- pages and pushes

    fn open_page(&self, page: &str, id: Option<&str>) {
        let value = {
            let mut st = self.st();
            let seq = st
                .go_to
                .as_ref()
                .and_then(|g| g["seq"].as_u64())
                .unwrap_or(0)
                + 1;
            let v = id.map(|id| json!({ "page": page, "id": id, "seq": seq }));
            if v.is_some() {
                st.go_to = v.clone();
            }
            v.unwrap_or_else(|| json!({ "page": page }))
        };
        self.emit("open", &value);
        self.refresh();
    }

    /// Something changed: the badge server's folders, the window state (≤ 4 a second) and the tray menu (≤ 1 a second).
    fn refresh(&self) {
        let folders: Vec<String> = {
            let st = self.st();
            st.settings
                .accounts
                .iter()
                .filter(|a| {
                    a.folder.is_some() && st.runs.get(&a.id).is_some_and(|r| r.engine.is_some())
                })
                .filter_map(|a| a.folder.clone())
                .collect()
        };
        if let Some(f) = self.finder.lock().unwrap().clone() {
            f.set_folders(folders);
        }
        self.schedule_send();
        self.schedule_menu();
    }

    fn schedule_send(&self) {
        if self.listeners.lock().unwrap().is_empty() {
            return; // nobody listens: nothing to build (the window asks for the whole state when it opens)
        }
        let wait = {
            let mut st = self.st();
            if st.send_pending {
                return;
            }
            st.send_pending = true;
            st.last_send
                .map(|t| Duration::from_millis(SEND_MS).saturating_sub(t.elapsed()))
                .unwrap_or_default()
        };
        let me = self.me.clone();
        self.rt.spawn(async move {
            tokio::time::sleep(wait).await;
            let Some(me) = me.upgrade() else { return };
            {
                let mut st = me.st();
                st.send_pending = false;
                st.last_send = Some(Instant::now());
            }
            let u = me.update();
            me.emit("update", &u);
        });
    }

    fn schedule_menu(&self) {
        if self.listeners.lock().unwrap().is_empty() {
            return;
        }
        let wait = {
            let mut st = self.st();
            if st.menu_pending {
                return;
            }
            st.menu_pending = true;
            st.last_menu
                .map(|t| Duration::from_millis(MENU_MS).saturating_sub(t.elapsed()))
                .unwrap_or_default()
        };
        let me = self.me.clone();
        self.rt.spawn(async move {
            tokio::time::sleep(wait).await;
            let Some(me) = me.upgrade() else { return };
            let (model, key) = me.menu_model();
            let changed = {
                let mut st = me.st();
                st.menu_pending = false;
                st.last_menu = Some(Instant::now());
                let changed = st.menu_key != key;
                st.menu_key = key;
                changed
            };
            // Rebuilding a native menu is not free: only when something it shows changed.
            if changed {
                me.emit("menu", &model);
            }
        });
    }

    fn state_call(self: &Arc<Self>) -> Value {
        let s = self.snapshot();
        let ids: Vec<String> = {
            let mut st = self.st();
            let ids: Vec<String> = st.settings.accounts.iter().map(|a| a.id.clone()).collect();
            for (i, id) in ids.iter().enumerate() {
                let avatar = s["accounts"][i]["avatar"].as_str().map(str::to_string);
                let r = st.runs.entry(id.clone()).or_default();
                r.sent_problems = Some(r.problems.clone());
                r.sent_engine = r.engine.as_ref().map(|e| Arc::as_ptr(e) as usize);
                r.sent_avatar = Some(avatar);
                r.activity_changed = false;
            }
            ids
        };
        // a name or picture changed in the web app or a phone shows when the window opens
        for id in ids {
            self.spawn_refresh_me(&id);
        }
        s
    }

    fn snapshot(&self) -> Value {
        let st = self.st();
        let accounts: Vec<Value> = st
            .settings
            .accounts
            .iter()
            .map(|a| account_snapshot(&st, a))
            .collect();
        let badges = match st.badge_state.as_deref() {
            Some(s @ ("on" | "off" | "unset")) => {
                json!({ "state": s, "where": if cfg!(target_os = "macos") { "finder" } else if cfg!(windows) { "explorer" } else { "linux" } })
            }
            _ => Value::Null,
        };
        let mut notify = Map::new();
        for k in NOTIFY_KINDS {
            notify.insert(
                k.into(),
                Value::Bool(
                    st.settings
                        .notify
                        .as_ref()
                        .map(|n| n.get(k))
                        .unwrap_or_else(|| notify_default(k)),
                ),
            );
        }
        let computer = st.computer.clone();
        let go_to = st.go_to.clone();
        let speed =
            serde_json::to_value(st.settings.speed.clone().unwrap_or_default()).unwrap_or_default();
        let out = json!({
            "accounts": accounts,
            "openAtLogin": st.settings.open_at_login,
            "autoUpdate": st.settings.auto_update != Some(false),
            "home": if cfg!(windows) { Value::Null } else { json!(self.cfg.home_dir.to_string_lossy()) },
            "badges": badges,
            "weakStore": st.weak_store,
            "version": self.cfg.app_version,
            "theme": st.settings.theme.clone().unwrap_or_else(|| "system".into()),
            "notify": notify,
            "speed": speed,
            "ignore": st.settings.ignore.clone().unwrap_or_default(),
            "platform": this_platform(),
            "proxySettings": cfg!(any(target_os = "macos", windows)),
            "goTo": go_to,
        });
        drop(st);
        let mut out = out;
        out["update"] =
            serde_json::from_str(&self.platform.update("state".into())).unwrap_or(Value::Null);
        out["computer"] = json!(computer.unwrap_or_else(|| self.computer_name()));
        out
    }

    fn computer_name(&self) -> String {
        let name = self.platform.computer_name();
        let name = if name.is_empty() {
            crate::fsx::hostname()
                .trim_end_matches(".local")
                .to_string()
        } else {
            name
        };
        self.st().computer = Some(name.clone());
        name
    }

    /// The pushed state; each account's problems, activity and picture only when they changed since the last one.
    fn update(&self) -> Value {
        let mut s = self.snapshot();
        let mut st = self.st();
        if let Some(list) = s["accounts"].as_array_mut() {
            for acc in list {
                let id = acc["id"].as_str().unwrap_or_default().to_string();
                let Some(o) = acc.as_object_mut() else {
                    continue;
                };
                let problems = o.remove("problems");
                let activity = o.remove("activity");
                let avatar = o
                    .remove("avatar")
                    .and_then(|v| v.as_str().map(str::to_string));
                let r = st.runs.entry(id).or_default();
                if r.sent_avatar.as_ref() != Some(&avatar) {
                    o.insert("avatar".into(), json!(avatar));
                    r.sent_avatar = Some(avatar);
                }
                if r.sent_problems.as_ref() != Some(&r.problems) {
                    o.insert("problems".into(), problems.unwrap_or(json!([])));
                    r.sent_problems = Some(r.problems.clone());
                }
                let engine = r.engine.as_ref().map(|e| Arc::as_ptr(e) as usize);
                if r.activity_changed || engine != r.sent_engine {
                    let a: Vec<Value> = activity
                        .and_then(|v| v.as_array().cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .take(200)
                        .collect();
                    o.insert("activity".into(), Value::Array(a));
                }
                r.activity_changed = false;
                r.sent_engine = engine;
            }
        }
        s
    }

    /// The tray menu: the overall line, and per account its status, recent items and what can be done.
    fn menu_model(&self) -> (Value, String) {
        let st = self.st();
        let text = overall_text(&st);
        let accounts: Vec<Value> = st
            .settings
            .accounts
            .iter()
            .map(|a| {
                let r = st.runs.get(&a.id);
                let e = r.and_then(|r| r.engine.as_ref());
                let recent: Vec<Value> = recent_of(r, 3)
                    .into_iter()
                    .map(|x| {
                        let name = x.path.rsplit('/').next().unwrap_or(&x.path).to_string();
                        let arrow = match x.kind.as_str() {
                            "uploaded" => "↑",
                            "downloaded" => "↓",
                            "deleted-local" | "deleted-remote" => "×",
                            "moved" => "→",
                            "conflict" => "⚠",
                            "folder" => "+",
                            _ => "•",
                        };
                        let show = if x.kind == "conflict" { x.copy.clone().unwrap_or(x.path.clone()) } else { x.path.clone() };
                        json!({
                            "arrow": arrow, "name": name, "kind": x.kind, "when": short_when(x.time), "time": x.time,
                            "keptBoth": x.kind == "conflict", "path": show,
                            "canShow": !x.kind.starts_with("deleted") && on_disk(a, &show),
                        })
                    })
                    .collect();
                json!({
                    "id": a.id, "label": label(&st.settings, a), "host": host_of(&a.server),
                    "statusText": status_text(&st, a), "statusSub": status_sub(&st, a),
                    "folder": a.folder.is_some(), "running": e.is_some(), "paused": e.is_some_and(|e| e.is_paused()),
                    "recent": recent,
                })
            })
            .collect();
        drop(st);
        let update: Value =
            serde_json::from_str(&self.platform.update("state".into())).unwrap_or(Value::Null);
        let model = json!({ "text": text, "tooltip": format!("Cloudy: {text}"), "accounts": accounts, "update": update });
        let key = model.to_string();
        (model, key)
    }

    /// What the Windows tray panel shows.
    fn flyout_data(&self) -> Value {
        let st = self.st();
        let accounts: Vec<Value> = st
            .settings
            .accounts
            .iter()
            .map(|a| {
                let r = st.runs.get(&a.id);
                let e = r.and_then(|r| r.engine.as_ref());
                let s = e.map(|e| e.status());
                let x = e.map(|e| e.transfers(3));
                let syncing = s.as_ref().is_some_and(|s| s.phase == Phase::Syncing);
                let moving = x.as_ref().map(|x| (x.active.len() + x.waiting.count) as u64).unwrap_or(0);
                let left = x.as_ref().map(|x| x.active.iter().map(|f| f.size.saturating_sub(f.done)).sum::<u64>() + x.waiting.bytes.unwrap_or(0)).unwrap_or(0);
                let problems = r.is_some_and(|r| !r.problems.is_empty());
                let icon = if !configured(&st, a) || e.is_none() {
                    "paused"
                } else if syncing {
                    "syncing"
                } else if e.is_some_and(|e| e.is_paused()) {
                    "paused"
                } else if s.as_ref().is_some_and(|s| matches!(s.phase, Phase::Auth | Phase::Error | Phase::Offline)) || problems {
                    "failed"
                } else if r.is_some_and(|r| !r.conflicts.is_empty()) {
                    "conflict"
                } else {
                    "synced"
                };
                let progress = if !syncing {
                    Value::Null
                } else if moving > 0 {
                    let x = x.as_ref().unwrap();
                    let all = x.active.iter().map(|f| f.size).sum::<u64>() + x.waiting.bytes.unwrap_or(0);
                    json!(if all > 0 { (all - left.min(all)) as f64 / all as f64 } else { 0.0 })
                } else {
                    s.as_ref().filter(|s| s.total > 0).map(|s| json!(s.done as f64 / s.total as f64)).unwrap_or(Value::Null)
                };
                let active: Vec<Value> = x
                    .as_ref()
                    .map(|x| x.active.iter().map(|f| with(json!(f), "account", json!(a.id))).collect())
                    .unwrap_or_default();
                let recent: Vec<Value> = r
                    .map(|r| {
                        r.activity
                            .iter()
                            .filter(|y| ["uploaded", "downloaded", "moved", "conflict"].contains(&y.kind.as_str()))
                            // a row is a button that shows the file: leave out files deleted or moved since
                            .filter(|y| on_disk(a, if y.kind == "conflict" { y.copy.as_deref().unwrap_or(&y.path) } else { &y.path }))
                            .take(4)
                            .map(|y| with(json!(y), "account", json!(a.id)))
                            .collect()
                    })
                    .unwrap_or_default();
                json!({
                    "id": a.id, "label": label(&st.settings, a), "user": a.user, "displayName": a.display_name,
                    "host": host_of(&a.server), "avatar": avatar_of(r, a), "icon": icon, "status": status_text(&st, a),
                    "moving": if syncing { moving } else { 0 }, "left": left, "detail": status_detail(&st, a),
                    "progress": progress, "paused": e.is_some_and(|e| e.is_paused()), "folder": a.folder.is_some(),
                    "active": active, "recent": recent,
                })
            })
            .collect();
        let all_paused = !accounts.is_empty()
            && accounts
                .iter()
                .all(|a| a["paused"] == true || a["folder"] == false);
        drop(st);
        let update: Value =
            serde_json::from_str(&self.platform.update("state".into())).unwrap_or(Value::Null);
        let ready = if update["state"] == "ready" {
            update["version"].clone()
        } else {
            Value::Null
        };
        json!({ "accounts": accounts, "version": self.cfg.app_version, "update": ready, "allPaused": all_paused })
    }

    /// The tray panel's buttons that the core handles; the others (hide, quit, update) are the shell's.
    async fn flyout_do(self: &Arc<Self>, what: &Value, id: &Value, rel: &Value) -> R<Value> {
        let acc = {
            let st = self.st();
            match id.as_str() {
                Some(i) => st.settings.accounts.iter().find(|a| a.id == i).cloned(),
                None => st.settings.accounts.first().cloned(),
            }
        };
        match what.as_str().unwrap_or("") {
            "folder" => match acc.and_then(|a| a.folder) {
                Some(f) => self.platform.open_path(f),
                None => self.open_page("overview", None),
            },
            "web" => {
                if let Some(a) = acc {
                    self.platform.open_url(a.server);
                }
            }
            "pause" => {
                let list = self.st().settings.accounts.clone();
                let resume = list.iter().all(|y| y.paused || y.folder.is_none());
                for y in list.iter().filter(|y| y.folder.is_some()) {
                    self.set_paused(&y.id, !resume).await?;
                }
            }
            // Settings (the first account's); "about": its About tab (the Mac app menu's About Cloudy)
            p @ ("settings" | "about") => {
                let first = self.st().settings.accounts.first().map(|a| a.id.clone());
                self.open_page(
                    if p == "about" {
                        "settings/about"
                    } else {
                        "settings"
                    },
                    first.as_deref(),
                );
            }
            p @ ("account" | "activity") => {
                if let Some(a) = acc {
                    self.open_page(
                        if p == "account" {
                            "overview"
                        } else {
                            "activity"
                        },
                        Some(&a.id),
                    );
                }
            }
            "show" => {
                if let (Some(f), Some(r)) = (acc.and_then(|a| a.folder), rel.as_str())
                    && !r.is_empty()
                    && !r.split('/').any(|n| n == "..")
                {
                    // The panel's list is a second old: the file may have gone since (same answer as showItem).
                    let p = join_rel(Path::new(&f), r);
                    if crate::fsx::lstat_opt(&p).is_none() {
                        return Ok(json!({ "error": gone_text(&p) }));
                    }
                    self.platform
                        .show_in_file_manager(p.to_string_lossy().into());
                }
            }
            _ => return Err(bad()),
        }
        Ok(Value::Null)
    }

    // ---------------------------------------------------------------- the window's calls

    async fn folders(&self, id: &str, rel: &Value) -> R<Value> {
        let a = self.account(id)?;
        let where_ = if rel.is_null() {
            String::new()
        } else {
            rel_path(rel, true)?
        };
        let c = self.api_of(&a);
        let mut node = c
            .node(a.root_id.ok_or_else(bad)?)
            .await
            .map_err(|e| e.message())?;
        if !where_.is_empty() {
            for name in where_.split('/') {
                let next = node
                    .children
                    .unwrap_or_default()
                    .into_iter()
                    .find(|x| x.is_dir && x.name == name);
                let Some(next) = next else {
                    return Err("This folder is no longer on the server.".into());
                };
                node = c.node(next.id).await.map_err(|e| e.message())?;
            }
        }
        let mut list: Vec<(String, u64)> = node
            .children
            .unwrap_or_default()
            .into_iter()
            .filter(|x| x.is_dir)
            .map(|x| (x.name, x.size))
            .collect();
        list.sort_by(|x, y| {
            x.0.to_lowercase()
                .cmp(&y.0.to_lowercase())
                .then(x.0.cmp(&y.0))
        });
        Ok(json!(
            list.into_iter()
                .map(|(name, size)| json!({ "name": name, "size": size }))
                .collect::<Vec<_>>()
        ))
    }

    /// Asks where the account's files go; the answer is the place's Cloudy/<username> folder (see `folder_in`).
    async fn choose_folder(&self, id: &str) -> R<Value> {
        let a = self.account(id)?;
        let now = a.folder.clone().or_else(|| {
            self.st()
                .runs
                .get(id)
                .and_then(|r| r.default_folder.clone())
        });
        let default = match &now {
            None => self.cfg.home_dir.clone(),
            Some(n) => {
                let p = Path::new(n);
                let parent = p.parent().unwrap_or(p);
                if parent
                    .file_name()
                    .is_some_and(|f| f.to_string_lossy().to_lowercase() == "cloudy")
                {
                    parent.parent().unwrap_or(parent).to_path_buf()
                } else {
                    parent.to_path_buf()
                }
            }
        };
        let message = format!(
            "Cloudy puts a Cloudy/{} folder in the place you choose.",
            folder_name(&a.user)
        );
        let default = default.to_string_lossy().to_string();
        let chosen = self
            .blocking(move |p| {
                p.choose_folder(
                    "Choose where to keep your Cloudy files".into(),
                    message,
                    "Choose".into(),
                    default,
                )
            })
            .await;
        let Some(chosen) = chosen else {
            return Ok(Value::Null);
        };
        let folder = folder_in(Path::new(&chosen), &a.user, this_platform())
            .to_string_lossy()
            .to_string();
        self.st()
            .runs
            .entry(id.into())
            .or_default()
            .offered
            .insert(folder.clone());
        Ok(json!(folder))
    }

    /// Stores a new profile picture: a JPEG the window made (square, at most 512 pixels, no metadata), as Base64.
    async fn set_avatar(&self, id: &str, data: &Value) -> R<Value> {
        let a = self.account(id)?;
        let jpeg = data
            .as_str()
            .and_then(|s| base64::engine::general_purpose::STANDARD.decode(s).ok())
            .or_else(|| {
                data.as_array().and_then(|v| {
                    v.iter()
                        .map(|x| x.as_u64().filter(|n| *n < 256).map(|n| n as u8))
                        .collect()
                })
            })
            .ok_or_else(bad)?;
        if jpeg.len() < 4 || jpeg.len() > 1024 * 1024 || jpeg[0] != 0xff || jpeg[1] != 0xd8 {
            return Err(bad());
        }
        match self.api_of(&a).set_avatar(jpeg.clone()).await {
            Ok(v) => {
                let version = v["avatar"].as_str().unwrap_or_default().to_string();
                {
                    let mut st = self.st();
                    if let Some(x) = st.settings.accounts.iter_mut().find(|x| x.id == id) {
                        x.avatar = Some(version.clone());
                    }
                    st.runs.entry(id.into()).or_default().avatar = Some((
                        version,
                        format!(
                            "data:image/jpeg;base64,{}",
                            base64::engine::general_purpose::STANDARD.encode(&jpeg)
                        ),
                    ));
                }
                self.save_settings().await;
                self.refresh();
                Ok(json!({ "ok": true }))
            }
            Err(e) => Ok(json!({ "error": picture_error(&e) })),
        }
    }

    async fn remove_avatar(&self, id: &str) -> R<Value> {
        let a = self.account(id)?;
        match self.api_of(&a).remove_avatar().await {
            Ok(()) => {
                {
                    let mut st = self.st();
                    if let Some(x) = st.settings.accounts.iter_mut().find(|x| x.id == id) {
                        x.avatar = None;
                    }
                    st.runs.entry(id.into()).or_default().avatar = None;
                }
                self.save_settings().await;
                self.refresh();
                Ok(json!({ "ok": true }))
            }
            Err(e) => Ok(json!({ "error": picture_error(&e) })),
        }
    }

    /// The About page's links: fixed addresses only.
    fn open_link(&self, name: &Value) -> R<()> {
        let name = name.as_str().ok_or_else(bad)?;
        if name == "whatsnew" {
            self.platform.open_url(format!(
                "https://github.com/Fahed-Alhammadi/Cloudy/releases/tag/desktop-{}",
                self.cfg.app_version
            ));
            return Ok(());
        }
        let url = LINKS
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, u)| *u)
            .ok_or_else(bad)?;
        self.platform.open_url(url.into());
        Ok(())
    }

    /// About → Software license / Third-party licenses: bundled texts.
    fn legal_text(&self, name: &Value) -> R<String> {
        let file = match name.as_str() {
            Some("license") => "LICENSE.txt",
            Some("third-party") => "third-party.txt",
            _ => return Err(bad()),
        };
        let dir = self
            .cfg
            .resources_dir
            .clone()
            .ok_or("No license texts in this build")?;
        std::fs::read_to_string(dir.join("legal").join(file)).map_err(|e| e.to_string())
    }

    /// The numbers on the Overview, Sync folders and Accounts pages (counted when asked, not with every push).
    async fn overview(&self, id: &str, open: &Value) -> R<Value> {
        let a = self.account(id)?;
        let open = if open.is_null() {
            vec![]
        } else {
            folder_names(open)?.into_iter().take(200).collect()
        };
        let summary = self
            .engine(id)?
            .map(|e| json!(e.summary(&open)))
            .unwrap_or(Value::Null);
        let free = a
            .folder
            .as_ref()
            .and_then(|f| crate::fsx::free_space(Path::new(f)));
        Ok(json!({ "summary": summary, "free": free }))
    }

    /// Sign-in, step one: is there a Cloudy server at this address?
    async fn check_server(&self, raw: &Value) -> Value {
        let Ok(raw) = str_arg(raw, 2048) else {
            return json!({ "error": "This is not a web address." });
        };
        let url = match normalize_server(&raw) {
            Ok(u) => u,
            Err(e) if e.message() == "HTTPS_REQUIRED" => {
                return json!({ "error": "Use an https:// address. Plain http:// only works for a server on your local network." });
            }
            Err(_) => return json!({ "error": "This is not a web address." }),
        };
        match tokio::time::timeout(Duration::from_secs(15), Api::server_version(&url, None)).await {
            Ok(Ok(version)) => {
                json!({ "server": url, "version": version, "secure": url.starts_with("https://") })
            }
            Ok(Err(e)) if e.message() == "NOT_CLOUDY" => {
                json!({ "error": "There is a website at this address, but not a Cloudy server." })
            }
            Ok(Err(e)) => {
                json!({ "error": format!("Could not reach the server: {}", e.message()) })
            }
            Err(_) => json!({ "error": "Could not reach the server: it did not answer in time" }),
        }
    }

    /// The account's conflicts with both files' sizes and dates; pairs whose copy is gone leave the list.
    async fn conflicts(self: &Arc<Self>, id: &str) -> R<Value> {
        let a = self.account(id)?;
        let list = self
            .st()
            .runs
            .get(id)
            .map(|r| r.conflicts.clone())
            .unwrap_or_default();
        let mut out = vec![];
        let mut keep = vec![];
        for c in &list {
            let mine = item_path(&a, &json!(c.copy))?;
            let theirs = item_path(&a, &json!(c.path))?;
            let m = mine.as_deref().and_then(crate::fsx::lstat_opt);
            let Some(m) = m.filter(|m| m.is_file) else {
                continue;
            };
            keep.push(c.clone());
            let s = theirs
                .as_deref()
                .and_then(crate::fsx::lstat_opt)
                .filter(|s| s.is_file);
            out.push(json!({
                "path": c.path, "copy": c.copy, "time": c.time,
                "local": { "size": m.size, "mtime": m.mtime },
                "server": s.map(|s| json!({ "size": s.size, "mtime": s.mtime })),
            }));
        }
        if keep.len() != list.len() {
            self.st().runs.entry(id.into()).or_default().conflicts = keep;
            self.keep_conflicts(id);
        }
        Ok(Value::Array(out))
    }

    /// "both": keep both files. "server": your copy goes to the Trash. "local": the server's version here goes to the
    /// Trash and your copy takes its name (uploaded as a new version; the server keeps the old one); the copy then goes.
    async fn resolve_conflict(self: &Arc<Self>, id: &str, rel: &Value, choice: &Value) -> R<Value> {
        let a = self.account(id)?;
        let c = self.st().runs.get(id).and_then(|r| {
            r.conflicts
                .iter()
                .find(|x| Some(x.path.as_str()) == rel.as_str())
                .cloned()
        });
        let choice = choice
            .as_str()
            .filter(|c| ["both", "server", "local"].contains(c));
        let (Some(c), Some(choice)) = (c, choice) else {
            return Err(bad());
        };
        let (Some(mine), Some(theirs)) = (
            item_path(&a, &json!(c.copy))?,
            item_path(&a, &json!(c.path))?,
        ) else {
            return Err(bad());
        };
        // "server": only the system Trash, never a permanent delete (your copy may not be on the server yet).
        // "local": what goes is the server's version (in its history) and your copy once it took that version's place.
        let trash = self.trash_fn(choice == "local");
        let r: crate::error::Result<()> = async {
            if choice == "server" {
                trash(mine.clone()).await?;
            }
            if choice == "local" {
                // Copied first under a name the engine ignores, then put in place right after the old one went: a pass
                // in between would see the file deleted here and delete it on the server (losing its history).
                let name = format!(".cloudy-tmp-{}", hex6());
                let tmp = theirs.parent().unwrap_or(Path::new("/")).join(&name);
                // A scan meanwhile would take it for a crash leftover and delete it.
                let _held = crate::sync::HeldTemp::new(&name);
                let (m, t) = (mine.clone(), tmp.clone());
                tokio::task::spawn_blocking(move || -> std::io::Result<()> {
                    let mut from = std::fs::File::open(&m)?;
                    let mut to = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&t)?;
                    std::io::copy(&mut from, &mut to)?;
                    to.sync_all()
                })
                .await
                .map_err(|e| Error::Other(e.to_string()))??;
                let placed: crate::error::Result<()> = async {
                    // The old one goes only when the copy is surely there to take its place.
                    if crate::fsx::lstat_opt(&tmp).is_none_or(|m| !m.is_file) {
                        return Err(Error::Other(
                            "The copy could not be made. Try again.".into(),
                        ));
                    }
                    if crate::fsx::lstat_opt(&theirs).is_some() {
                        trash(theirs.clone()).await?;
                    }
                    tokio::fs::rename(&tmp, &theirs).await?;
                    Ok(())
                }
                .await;
                let _ = tokio::fs::remove_file(&tmp).await;
                placed?;
                trash(mine.clone()).await?;
            }
            Ok(())
        }
        .await;
        if let Some(e) = self.engine(id)? {
            e.rescan(500);
        }
        if let Err(e) = r {
            let busy = matches!(e, Error::Io { busy: true, .. });
            return Ok(
                json!({ "error": if busy { "The file is open in another program. Close it and try again.".to_string() } else { e.message() } }),
            );
        }
        if let Some(r) = self.st().runs.get_mut(id) {
            r.conflicts.retain(|x| x.copy != c.copy);
        }
        self.keep_conflicts(id);
        Ok(json!({ "ok": true }))
    }

    // ---------------------------------------------------------------- sign-in, setup, sign-out

    /// Signs in. The same account again (same server and username) keeps its folder and sync history; anyone else
    /// becomes a new account. `for_id`: signing in again to that account, so it must be that one. `remember`: asked
    /// only without a secret store: keep the sign-in after Cloudy quits, stored without real encryption.
    async fn login(
        self: &Arc<Self>,
        server: &Value,
        user: &Value,
        password: &Value,
        code: &Value,
        for_id: &Value,
        remember: &Value,
    ) -> Value {
        match self
            .login_inner(server, user, password, code, for_id, remember)
            .await
        {
            Ok(v) => v,
            Err(Error::Api { message, body, .. }) => {
                json!({ "error": message, "twoFactor": body.get("twoFactor").and_then(Value::as_bool).unwrap_or(false) })
            }
            Err(e) if e.message() == "HTTPS_REQUIRED" => {
                json!({ "error": "Use an https:// address. Plain http:// only works for a server on your local network." })
            }
            Err(e) if e.message() == "bad argument" => json!({ "error": "bad argument" }),
            Err(e) => json!({ "error": format!("Could not reach the server: {}", e.message()) }),
        }
    }

    async fn login_inner(
        self: &Arc<Self>,
        server: &Value,
        user: &Value,
        password: &Value,
        code: &Value,
        for_id: &Value,
        remember: &Value,
    ) -> crate::error::Result<Value> {
        let badarg = || Error::Other("bad argument".into());
        let url = normalize_server(&str_arg(server, 2048).map_err(|_| badarg())?)?;
        let user = str_arg(user, 256).map_err(|_| badarg())?.trim().to_string();
        let password = str_arg(password, 1024).map_err(|_| badarg())?;
        let code = match code {
            Value::Null => None,
            Value::String(s) if s.is_empty() => None,
            v => Some(str_arg(v, 64).map_err(|_| badarg())?),
        };
        let r = Api::login(
            &url,
            &user,
            &password,
            code.as_deref(),
            &format!("Desktop ({})", crate::fsx::hostname()),
        )
        .await?;
        let existing = self
            .st()
            .settings
            .accounts
            .iter()
            .find(|x| x.server == url && x.user == r.user.id)
            .cloned();
        if !for_id.is_null() && existing.as_ref().map(|a| json!(a.id)) != Some(for_id.clone()) {
            let _ = Api::new(&url, &r.token).revoke().await;
            let wanted = self
                .st()
                .settings
                .accounts
                .iter()
                .find(|x| Some(x.id.as_str()) == for_id.as_str())
                .map(|x| x.user.clone())
                .unwrap_or_default();
            return Ok(
                json!({ "error": format!("This signs in as {}, not {wanted}. To add another account, use Add account.", r.user.id) }),
            );
        }
        let id = match existing {
            Some(a) => {
                self.stop_engine(&a.id, true).await;
                if a.root_id != Some(r.user.root_id) {
                    // The same name, but another account behind it (a reset server): its files must not be merged with
                    // this folder without asking, so it starts over.
                    self.store.clear_state(&a.id).await;
                    let mut st = self.st();
                    if let Some(x) = st.settings.accounts.iter_mut().find(|x| x.id == a.id) {
                        x.folder = None;
                        x.excluded = vec![];
                    }
                } else if a.folder.is_some() {
                    // Keep the state only if it still describes this server. Can't tell (network): keep it.
                    let fresh = Api::new(&url, &r.token);
                    let state = self.store.load_state(&a.id);
                    if !state_fits_server(&fresh, state.as_ref())
                        .await
                        .unwrap_or(true)
                    {
                        self.store.clear_state(&a.id).await;
                    }
                }
                // signed in twice: the older device token is not needed
                if self.st().tokens.contains_key(&a.id) {
                    let _ = self.api_of(&a).revoke().await;
                }
                a.id
            }
            None => {
                let a = Account {
                    id: hex6(),
                    server: url.clone(),
                    user: r.user.id.clone(),
                    ..Default::default()
                };
                let id = a.id.clone();
                self.st().settings.accounts.push(a);
                id
            }
        };
        // Asked again: a keyring that was not there at start (it started after Cloudy) may be now.
        let secure = self.blocking(|p| p.secure_storage()).await;
        self.st().weak_store = !secure;
        let persist = secure || remember.as_bool() == Some(true);
        self.keep_token(&id, &r.token, persist).await;
        let needs_folder = {
            let mut st = self.st();
            let a = st
                .settings
                .accounts
                .iter_mut()
                .find(|x| x.id == id)
                .expect("account");
            a.display_name = r.user.display_name.clone();
            a.avatar = r.user.avatar.clone();
            a.root_id = Some(r.user.root_id);
            a.folder.is_none()
        };
        if needs_folder {
            self.suggest_folder(&id);
        }
        self.save_settings().await;
        if !needs_folder {
            self.start_engine(&id).await;
        }
        self.refresh();
        self.spawn_refresh_me(&id);
        Ok(json!({ "ok": true, "id": id }))
    }

    /// Keeps a device token: in the secret store, or (no store, `persist`) in settings.json as Base64, or only in
    /// memory for this session.
    async fn keep_token(&self, id: &str, token: &str, persist: bool) {
        // (secure store present, token stored in it)
        let (secure, stored) = if persist {
            let (k, v) = (id.to_string(), token.to_string());
            self.blocking(move |p| {
                let secure = p.secure_storage();
                (secure, secure && p.secret_set(k, v))
            })
            .await
        } else {
            let k = id.to_string();
            self.blocking(move |p| p.secret_delete(k)).await;
            (false, false)
        };
        // The token goes into settings.json (Base64) only on a system without a secure store and only when the
        // user ticked "Stay signed in". When a secure store exists but refused the token (a locked keychain), it is
        // kept for this run only and the user is told: it never lands in a file there.
        let in_file = persist && !secure;
        let refused = persist && secure && !stored;
        let mut st = self.st();
        st.tokens.insert(id.into(), token.into());
        if let Some(a) = st.settings.accounts.iter_mut().find(|x| x.id == id) {
            a.session_only = !persist || refused;
            a.token_stored = stored;
            a.token = in_file.then(|| base64::engine::general_purpose::STANDARD.encode(token));
            a.token_encrypted = in_file.then_some(false);
        }
        drop(st);
        if refused {
            self.notify(
                Some("stopped"),
                self.who(id, "Cloudy couldn't save your sign-in"),
                "The system's password store refused it, so you'll need to sign in again after Cloudy quits.".into(),
                None,
            );
        }
    }

    async fn forget_token(&self, id: &str) {
        let k = id.to_string();
        self.blocking(move |p| p.secret_delete(k)).await;
        let mut st = self.st();
        st.tokens.remove(id);
        if let Some(a) = st.settings.accounts.iter_mut().find(|x| x.id == id) {
            a.token = None;
            a.token_encrypted = None;
            a.token_stored = false;
        }
    }

    /// Checks a folder chosen for syncing: not the home folder or a whole drive, not Cloudy's own data, not the same
    /// as (or inside, or around) another account's folder.
    fn bad_folder(&self, folder: &Path, a: &Account) -> Option<String> {
        let platform = this_platform();
        let p = canonical(folder, platform);
        let root = Path::new(&p)
            .ancestors()
            .last()
            .map(|r| r.to_string_lossy().to_string())
            .unwrap_or_default();
        let real_home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        if p == root
            || Some(p.clone()) == real_home.map(|h| canonical(&h, platform))
            || p == canonical(&self.cfg.home_dir, platform)
        {
            return Some(
                "Choose a folder inside your home folder, not the whole drive or home folder."
                    .into(),
            );
        }
        let data = canonical(&self.cfg.data_dir, platform);
        if inside(Path::new(&p), Path::new(&data)) || inside(Path::new(&data), Path::new(&p)) {
            return Some("Choose another folder: this one holds Cloudy’s own settings.".into());
        }
        let others: Vec<Option<String>> = self
            .st()
            .settings
            .accounts
            .iter()
            .filter(|o| o.id != a.id)
            .map(|o| o.folder.clone())
            .collect();
        let others: Vec<Option<&Path>> =
            others.iter().map(|o| o.as_deref().map(Path::new)).collect();
        if overlaps(folder, &others, platform) {
            return Some("Another account syncs this folder, or a folder inside or around it. Choose another folder.".into());
        }
        None
    }

    /// First setup, or a new local folder: syncing starts over (files already there are compared, not overwritten).
    async fn setup(
        self: &Arc<Self>,
        id: &str,
        raw_folder: &Value,
        raw_excluded: &Value,
    ) -> R<Value> {
        let a = self.account(id)?;
        if !signed_in(&self.st(), &a) {
            return Ok(json!({ "error": "Not signed in" }));
        }
        let folder = abs_path(raw_folder)?;
        let excluded = folder_names(raw_excluded)?;
        // Only a folder this process came up with itself: the account's folder, the suggested one, or an answer of
        // its own folder dialog.
        let offered = {
            let st = self.st();
            let r = st.runs.get(id);
            let mut list: Vec<String> = a.folder.iter().cloned().collect();
            if let Some(r) = r {
                list.extend(r.default_folder.iter().cloned());
                list.extend(r.offered.iter().cloned());
            }
            list
        };
        if !offered
            .iter()
            .any(|f| crate::accounts::resolve(Path::new(f)) == folder)
        {
            return Err(bad());
        }
        if let Some(e) = self.bad_folder(&folder, &a) {
            return Ok(json!({ "error": e }));
        }
        let folder_s = folder.to_string_lossy().to_string();
        if a.folder.as_deref() != Some(folder_s.as_str()) {
            self.stop_engine(id, false).await; // the old engine must not save its state again
            self.store.clear_state(id).await;
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        } else if !crate::fsx::lstat_opt(&folder).is_some_and(|m| m.is_dir) {
            // The same folder, with its sync history: never recreated empty (that would delete everything on the server).
            return Ok(json!({ "error": "Sync folder not found" }));
        }
        {
            let mut st = self.st();
            if let Some(x) = st.settings.accounts.iter_mut().find(|x| x.id == id) {
                x.folder = Some(folder_s);
                x.excluded = excluded;
            }
            st.runs.entry(id.into()).or_default().default_folder = None;
        }
        self.save_settings().await;
        self.apply_open_at_login();
        self.start_engine(id).await;
        Ok(json!({ "ok": true }))
    }

    async fn set_excluded(&self, id: &str, raw: &Value) -> R<()> {
        let excluded = folder_names(raw)?;
        {
            let mut st = self.st();
            let a = st
                .settings
                .accounts
                .iter_mut()
                .find(|x| x.id == id)
                .ok_or("unknown account")?;
            a.excluded = excluded.clone();
        }
        self.save_settings().await;
        if let Some(e) = self.engine(id)? {
            e.set_excluded(excluded);
        }
        self.refresh();
        Ok(())
    }

    /// "Stop syncing this account…": the account stays signed in without a folder (the old one is offered again).
    /// Nothing changes on the server. `remove_local`: what is exactly as last synced goes to the Trash; files that are
    /// not on the server yet stay.
    async fn stop_syncing(self: &Arc<Self>, id: &str, remove_local: bool) -> R<Value> {
        let a = self.account(id)?;
        if !configured(&self.st(), &a) {
            return Ok(json!({ "error": "This account is not syncing." }));
        }
        let folder = a.folder.clone().unwrap_or_default();
        let engine = self.st().runs.get(id).and_then(|r| r.engine.clone());
        self.stop_engine(id, false).await; // the stopped engine still holds what was last synced
        let mut kept = 0;
        if remove_local {
            let engine = match engine {
                Some(e) => e,
                None => {
                    let mut o = EngineOptions::new(
                        self.api_of(&a),
                        PathBuf::from(&folder),
                        a.root_id.unwrap_or(0),
                        Arc::new(|_| Box::pin(async { Ok(()) })),
                        self.trash_fn(true),
                    );
                    o.excluded = a.excluded.clone();
                    o.state = self.store.load_state(id);
                    o.live = false;
                    SyncEngine::new(o)
                }
            };
            kept = engine.remove_local_copies().await;
        }
        self.store.clear_state(id).await;
        let _ = self.store.save_conflicts(id, &[]).await; // an empty list, not none
        {
            let mut st = self.st();
            let r = st.runs.entry(id.into()).or_default();
            r.conflicts.clear();
            r.problems.clear();
            r.default_folder = Some(folder.clone());
            r.offered.insert(folder);
            if let Some(x) = st.settings.accounts.iter_mut().find(|x| x.id == id) {
                x.folder = None;
            }
        }
        self.save_settings().await;
        self.apply_open_at_login();
        self.refresh();
        Ok(json!({ "ok": true, "kept": kept }))
    }

    /// Signed out by the server (token revoked or expired): sign in again, keeping the folder and what was synced.
    async fn sign_in_again(&self, id: &str) -> R<()> {
        self.account(id)?;
        self.stop_engine(id, true).await;
        self.forget_token(id).await;
        self.save_settings().await;
        self.st()
            .runs
            .entry(id.into())
            .or_default()
            .problems
            .clear();
        self.refresh();
        Ok(())
    }

    /// Removes an account from this computer: its syncing stops, its files stay where they are.
    async fn logout(&self, id: &str) -> R<()> {
        let a = self.account(id)?;
        let message = {
            let st = self.st();
            if st.settings.accounts.len() > 1 {
                format!("Sign out of {}?", label(&st.settings, &a))
            } else {
                "Sign out of Cloudy?".into()
            }
        };
        let yes = self
            .blocking(move |p| {
                p.confirm(
                    message,
                    "Syncing stops. The files on this computer stay where they are.".into(),
                    "Sign out".into(),
                    "Cancel".into(),
                )
            })
            .await;
        if !yes {
            return Ok(());
        }
        self.stop_engine(id, false).await;
        if self.st().tokens.contains_key(id) {
            let _ = self.api_of(&a).revoke().await;
        }
        self.forget_token(id).await;
        {
            let mut st = self.st();
            st.settings.accounts.retain(|x| x.id != id);
            st.runs.remove(id);
        }
        self.save_settings().await;
        self.store.clear_state(id).await;
        self.store.clear_activity(id).await;
        self.store.clear_conflicts(id).await;
        self.refresh();
        Ok(())
    }

    // ---------------------------------------------------------------- profile, storage, server version

    fn spawn_refresh_me(self: &Arc<Self>, id: &str) {
        let me = self.clone();
        let id = id.to_string();
        self.rt.spawn(async move { me.refresh_me(&id).await });
    }

    /// Picks up a new name or profile picture, the storage numbers and the server's version; at most once a minute.
    async fn refresh_me(&self, id: &str) {
        let Ok(a) = self.account(id) else { return };
        let ok = {
            let mut st = self.st();
            let si = signed_in(&st, &a);
            let r = st.runs.entry(id.into()).or_default();
            if si
                && r.me_at
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(60))
            {
                r.me_at = Some(Instant::now());
                true
            } else {
                false
            }
        };
        if ok
            && let Ok(me) = self.api_of(&a).me().await
            && me.id == a.user
        {
            if let Some(used) = me.used {
                self.st().runs.entry(id.into()).or_default().storage = Some((used, me.quota_bytes));
            }
            if let Ok(Ok(v)) = tokio::time::timeout(
                Duration::from_secs(10),
                Api::server_version(&a.server, None),
            )
            .await
            {
                self.st().runs.entry(id.into()).or_default().server_version = Some(v);
            }
            let changed = {
                let mut st = self.st();
                let changed = match st.settings.accounts.iter_mut().find(|x| x.id == id) {
                    Some(x) if x.display_name != me.display_name || x.avatar != me.avatar => {
                        x.display_name = me.display_name.clone();
                        x.avatar = me.avatar.clone();
                        true
                    }
                    _ => false,
                };
                if me.avatar.is_none() {
                    st.runs.entry(id.into()).or_default().avatar = None;
                }
                changed
            };
            if changed {
                self.save_settings().await;
            }
            self.refresh();
        }
        self.load_avatar(id).await;
    }

    /// Fetches the account's profile picture when this version is not loaded yet.
    async fn load_avatar(&self, id: &str) {
        let Ok(a) = self.account(id) else { return };
        let Some(version) = a.avatar.clone() else {
            return;
        };
        {
            let st = self.st();
            if !signed_in(&st, &a)
                || st
                    .runs
                    .get(id)
                    .and_then(|r| r.avatar.as_ref())
                    .is_some_and(|x| x.0 == version)
            {
                return;
            }
        }
        let Ok(Some(data)) = self.api_of(&a).avatar(&a.user, &version).await else {
            return;
        };
        let mime = if data.starts_with(&[0xff, 0xd8]) {
            "image/jpeg"
        } else if data.starts_with(&[0x89, 0x50]) {
            "image/png"
        } else if data.len() >= 12 && &data[8..12] == b"WEBP" {
            "image/webp"
        } else {
            return;
        };
        {
            let mut st = self.st();
            if st
                .settings
                .accounts
                .iter()
                .find(|x| x.id == id)
                .and_then(|x| x.avatar.as_ref())
                != Some(&version)
            {
                return;
            }
            st.runs.entry(id.into()).or_default().avatar = Some((
                version,
                format!(
                    "data:{mime};base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(&data)
                ),
            ));
        }
        self.refresh();
    }

    // ---------------------------------------------------------------- file manager badges

    /// Which badge the file manager shows on `abs`: asked of the engine of the account whose folder holds it.
    fn badge_of(&self, abs: &str) -> Option<Badge> {
        let found = self.badge_in(abs);
        // macOS spells some system folders two ways ("/tmp/…" is "/private/tmp/…"): try the other one.
        if found.is_some() || !cfg!(target_os = "macos") {
            return found.flatten();
        }
        let other = if ["/tmp/", "/var/", "/etc/"]
            .iter()
            .any(|p| abs.starts_with(p))
        {
            Some(format!("/private{abs}"))
        } else {
            abs.strip_prefix("/private")
                .filter(|r| r.starts_with('/'))
                .map(str::to_string)
        };
        other.and_then(|o| self.badge_in(&o)).flatten()
    }

    /// None: in no account's folder. Windows: any case (Explorer passes the names as they are on disk).
    fn badge_in(&self, abs: &str) -> Option<Option<Badge>> {
        if abs.split(['/', '\\']).any(|n| n == "." || n == "..") {
            return None; // only plain paths inside a folder
        }
        let fold = |s: &str| {
            if cfg!(windows) {
                s.to_lowercase()
            } else {
                s.to_string()
            }
        };
        let sep = std::path::MAIN_SEPARATOR;
        let (engine, rel) = {
            let st = self.st();
            let mut hit = None;
            for a in &st.settings.accounts {
                let Some(f) = &a.folder else { continue };
                let Some(head) = abs.get(..f.len()) else {
                    continue;
                };
                if fold(head) != fold(f)
                    || (abs.len() > f.len() && !abs[f.len()..].starts_with(sep))
                {
                    continue;
                }
                let rel = abs
                    .get(f.len() + 1..)
                    .unwrap_or("")
                    .split(sep)
                    .collect::<Vec<_>>()
                    .join("/");
                hit = Some((st.runs.get(&a.id).and_then(|r| r.engine.clone()), rel));
                break;
            }
            hit?
        };
        Some(engine.and_then(|e| e.badge(&rel)))
    }

    async fn serve_badges(&self, on: bool) {
        let Some(port_file) = self.cfg.badge_port_file.clone() else {
            return;
        };
        let running = self.finder.lock().unwrap().clone();
        match (on, running) {
            (true, None) => {
                let me = self.me.clone();
                let f = FinderBadges::new(
                    port_file,
                    Arc::new(move |abs: &str| me.upgrade().and_then(|m| m.badge_of(abs))),
                );
                match f.start().await {
                    Ok(()) => *self.finder.lock().unwrap() = Some(f),
                    Err(e) => eprintln!("Cloudy: file manager badges: {e}"),
                }
            }
            (false, Some(f)) => {
                *self.finder.lock().unwrap() = None;
                f.close().await;
            }
            _ => {}
        }
        self.refresh();
    }

    /// At start: serves the badges and puts the extension of this copy in place, turned on unless the user turned it
    /// off (macOS: serves whenever the extension is there).
    async fn start_badges(&self) {
        let _turn = self.badge_turn.lock().await;
        let wanted = {
            let s = &self.st().settings;
            if cfg!(windows) {
                s.badges == Some(true)
            } else {
                s.badges != Some(false)
            }
        };
        let state = self.blocking(move |p| p.start_badges(wanted)).await;
        let serve = if cfg!(target_os = "macos") {
            state != "missing"
        } else {
            state == "on"
        };
        self.st().badge_state = Some(state);
        self.serve_badges(serve).await;
    }

    async fn set_badges_enabled(&self, on: bool) {
        let _turn = self.badge_turn.lock().await;
        let state = self.blocking(move |p| p.set_badges(on)).await;
        if !cfg!(target_os = "macos") {
            let now = state == "on";
            self.serve_badges(now).await;
            self.st().settings.badges = Some(now);
            self.save_settings().await;
        }
        self.st().badge_state = Some(state);
        self.refresh();
    }

    // ---------------------------------------------------------------- start and quit

    /// 1.4 and older synced into ~/Cloudy; since 1.5 every account has ~/Cloudy/<username>, so that one is moved there
    /// once. The move is written into the settings before it starts, so a crash is finished (or undone) next time.
    async fn move_old_folders(&self) {
        let platform = this_platform();
        let home = self.cfg.home_dir.clone();
        let ids: Vec<String> = self
            .st()
            .settings
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .collect();
        for id in ids {
            let Ok(mut a) = self.account(&id) else {
                continue;
            };
            if needs_move(&home, &a, platform) {
                a.moving_from = a.folder.clone();
                self.put_account(&a);
                self.save_settings().await;
            }
            let Some(from) = a.moving_from.clone() else {
                continue;
            };
            let (h, acc) = (home.clone(), a.clone());
            let result = tokio::task::spawn_blocking(move || run_move(&h, &acc))
                .await
                .unwrap_or(MoveResult::Stuck);
            match result {
                MoveResult::Stuck => {
                    self.notify(
                        None,
                        "Your Cloudy files could not be moved".into(),
                        format!(
                            "They are in {}. Cloudy tries again when it starts next time.",
                            home.join(format!(".Cloudy-moving-{id}")).display()
                        ),
                        None,
                    );
                    continue; // `moving_from` stays: this account's engine is not started until the move is finished
                }
                MoveResult::Undone => a.folder = Some(from),
                MoveResult::Moved(to) => {
                    if let Some(mut state) = self.store.load_state(&id) {
                        state.root = Some(to.to_string_lossy().to_string());
                        let _ = self.store.save_state(&id, &state).await;
                    }
                    a.folder = Some(to.to_string_lossy().to_string());
                    self.notify(
                        None,
                        "Your Cloudy files have a new place".into(),
                        format!(
                            "They are now in {}, so that more accounts can be added next to them.",
                            to.display()
                        ),
                        None,
                    );
                }
            }
            a.moving_from = None;
            self.put_account(&a);
            self.save_settings().await;
        }
    }

    fn put_account(&self, a: &Account) {
        let mut st = self.st();
        if let Some(x) = st.settings.accounts.iter_mut().find(|x| x.id == a.id) {
            *x = a.clone();
        }
    }

    /// Before quitting or installing an update: the badge server goes, activity is written, engines stop and save
    /// what their cycles finished (bounded: quitting never hangs).
    pub async fn flush(&self) {
        let f = self.finder.lock().unwrap().take();
        if let Some(f) = f {
            f.close().await;
        }
        let ids: Vec<String> = self
            .st()
            .settings
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .collect();
        for id in &ids {
            self.save_activity_now(id).await;
        }
        let stops = futures::future::join_all(ids.iter().map(|id| self.stop_engine(id, true)));
        let _ = tokio::time::timeout(Duration::from_secs(4), stops).await;
    }

    /// Stops everything (see `flush`); the listeners are dropped.
    pub async fn shutdown(&self) {
        self.flush().await;
        self.listeners.lock().unwrap().clear();
    }
}

// ---------------------------------------------------------------- pure helpers over the state

fn signed_in(st: &St, a: &Account) -> bool {
    !a.server.is_empty() && st.tokens.contains_key(&a.id) && a.root_id.is_some()
}
fn configured(st: &St, a: &Account) -> bool {
    signed_in(st, a) && a.folder.is_some()
}

/// Folders other accounts sync, or were offered for setup (two new accounts must not be offered the same one).
fn other_folders(st: &St, a: &Account) -> Vec<Option<String>> {
    st.settings
        .accounts
        .iter()
        .filter(|o| o.id != a.id)
        .flat_map(|o| {
            let offered = if o.folder.is_some() {
                None
            } else {
                st.runs.get(&o.id).and_then(|r| r.default_folder.clone())
            };
            [o.folder.clone(), offered]
        })
        .collect()
}

/// "Fahed Alhammadi", or "fahed (cloud.example.com)" when two accounts would look the same.
fn label(s: &Settings, a: &Account) -> String {
    let name = a
        .display_name
        .clone()
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| a.user.clone());
    let twin = s.accounts.iter().any(|o| {
        o.id != a.id
            && o.display_name
                .clone()
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| o.user.clone())
                == name
    });
    if twin {
        format!("{name} ({})", host_of(&a.server))
    } else {
        name
    }
}

fn clear_notify(n: &mut crate::accounts::Notify, kind: &str) {
    match kind {
        "stopped" => n.stopped = None,
        "conflict" => n.conflict = None,
        "update" => n.update = None,
        _ => {}
    }
}

fn status_of(st: &St, a: &Account) -> Option<Status> {
    st.runs
        .get(&a.id)
        .and_then(|r| r.engine.as_ref())
        .map(|e| e.status())
}

/// A second line under the status: what to do about it, or the error behind "Offline".
fn status_detail(st: &St, a: &Account) -> Option<String> {
    let s = status_of(st, a)?;
    if s.phase == Phase::Error && s.code.as_deref() == Some("missing-folder") {
        return Some(
            "Connect the disk it is on, or choose the folder again under Settings.".into(),
        );
    }
    if s.phase == Phase::Offline {
        return s.error;
    }
    None
}

fn status_text(st: &St, a: &Account) -> String {
    if !signed_in(st, a) {
        return "Not signed in".into();
    }
    if a.folder.is_none() {
        return "Choose a folder to sync".into();
    }
    let Some(s) = status_of(st, a) else {
        return "Starting…".into();
    };
    match s.phase {
        Phase::Auth => "Signed out: sign in again".into(),
        Phase::Offline => "Offline: will retry".into(),
        Phase::Paused => "Paused".into(),
        Phase::Error => match s.code.as_deref() {
            Some("missing-folder") => "Sync folder not found".into(),
            Some("remote-missing") => "The Cloudy folder no longer exists on the server".into(),
            _ => format!("Problem: {}", s.error.unwrap_or_default()),
        },
        Phase::Syncing if s.total > 0 => format!("Syncing {} of {}", s.done, s.total),
        Phase::Syncing => "Checking for changes…".into(),
        Phase::Idle => {
            let n = st.runs.get(&a.id).map(|r| r.problems.len()).unwrap_or(0);
            if n > 0 {
                not_synced(n)
            } else {
                "Up to date".into()
            }
        }
    }
}

/// For the tray tooltip and the top of the menu: one account's status, or what matters most across all of them.
fn overall_text(st: &St) -> String {
    let list = &st.settings.accounts;
    if list.is_empty() {
        return "Not signed in".into();
    }
    if list.len() == 1 {
        return status_text(st, &list[0]);
    }
    let phase = |a: &Account| status_of(st, a).map(|s| s.phase);
    if let Some(bad) = list.iter().find(|a| {
        !configured(st, a) || matches!(phase(a), Some(Phase::Auth | Phase::Error | Phase::Offline))
    }) {
        return format!("{}: {}", label(&st.settings, bad), status_text(st, bad));
    }
    if list.iter().any(|a| phase(a) == Some(Phase::Syncing)) {
        return "Syncing…".into();
    }
    if list.iter().all(|a| {
        st.runs
            .get(&a.id)
            .and_then(|r| r.engine.as_ref())
            .is_some_and(|e| e.is_paused())
    }) {
        return "Paused".into();
    }
    let problems: usize = list
        .iter()
        .map(|a| st.runs.get(&a.id).map(|r| r.problems.len()).unwrap_or(0))
        .sum();
    if problems > 0 {
        not_synced(problems)
    } else {
        "Up to date".into()
    }
}

/// The line under an account's status: when it last synced, and where.
fn status_sub(st: &St, a: &Account) -> String {
    if let Some(d) = status_detail(st, a) {
        return d;
    }
    let s = status_of(st, a);
    let last = s
        .filter(|s| s.phase != Phase::Syncing)
        .and_then(|s| s.last_sync)
        .map(|t| {
            let day = Local
                .timestamp_millis_opt(t)
                .single()
                .map(|d| d.date_naive());
            let when = if day == Some(Local::now().date_naive()) {
                "Today".to_string()
            } else {
                short_when(t)
            };
            format!("Last synced {when}, {}", clock_of(t))
        });
    [last, Some(host_of(&a.server))]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ")
}

fn recent_of(r: Option<&Run>, n: usize) -> Vec<Activity> {
    r.map(|r| {
        r.activity
            .iter()
            .filter(|x| x.kind != "folder")
            .take(n)
            .cloned()
            .collect()
    })
    .unwrap_or_default()
}

fn avatar_of(r: Option<&Run>, a: &Account) -> Value {
    match (r.and_then(|r| r.avatar.as_ref()), &a.avatar) {
        (Some((v, data)), Some(want)) if v == want => json!(data),
        _ => Value::Null,
    }
}

fn with(mut v: Value, k: &str, x: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.insert(k.into(), x);
    }
    v
}

fn account_snapshot(st: &St, a: &Account) -> Value {
    let r = st.runs.get(&a.id);
    let status = r
        .and_then(|r| r.engine.as_ref())
        .map(|e| json!(e.status()))
        .unwrap_or(Value::Null);
    json!({
        "id": a.id,
        "label": label(&st.settings, a),
        "server": a.server,
        "host": host_of(&a.server),
        "user": a.user,
        "displayName": a.display_name,
        "avatar": avatar_of(r, a),
        "signedIn": signed_in(st, a),
        "sessionOnly": a.session_only,
        "configured": configured(st, a),
        "folder": a.folder,
        "defaultFolder": r.and_then(|r| r.default_folder.clone()),
        "excluded": a.excluded,
        "paused": a.paused,
        "status": status,
        "statusText": status_text(st, a),
        "statusDetail": status_detail(st, a),
        "activity": r.map(|r| json!(r.activity)).unwrap_or(json!([])),
        "problems": r.map(|r| json!(r.problems)).unwrap_or(json!([])),
        "conflicts": r.map(|r| r.conflicts.len()).unwrap_or(0),
        "storage": r.and_then(|r| r.storage).map(|(used, quota)| json!({ "used": used, "quota": quota })),
        "serverVersion": r.and_then(|r| r.server_version.clone()),
        "secure": a.server.starts_with("https://"),
    })
}

/// An item inside the account's sync folder, from a "/"-separated relative path (None: not a plain path in it).
fn item_path(a: &Account, rel: &Value) -> R<Option<PathBuf>> {
    let r = str_arg(rel, 4096)?;
    let Some(folder) = &a.folder else {
        return Ok(None);
    };
    if r.is_empty()
        || r.contains('\0')
        || r.split('/').any(|n| n.is_empty() || n == "." || n == "..")
    {
        return Ok(None);
    }
    let p = join_rel(Path::new(folder), &r);
    Ok(inside(&p, Path::new(folder)).then_some(p))
}

/// What Show/Open answer for an item that is no longer there.
fn gone_text(p: &Path) -> String {
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    format!(
        "“{name}” is no longer on this computer. It was deleted, moved or renamed after this was listed."
    )
}

/// The activity entry's file is still in the account's sync folder (it may have been deleted or moved since).
fn on_disk(a: &Account, rel: &str) -> bool {
    a.folder.as_ref().is_some_and(|f| {
        !rel.is_empty() && crate::fsx::lstat_opt(&join_rel(Path::new(f), rel)).is_some()
    })
}

fn join_rel(root: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(root.to_path_buf(), |p, n| p.join(n))
}

fn picture_error(e: &Error) -> String {
    match e {
        Error::Api {
            status: 404 | 405, ..
        } => {
            "This server can’t store profile pictures yet. Ask its administrator to update Cloudy."
                .into()
        }
        Error::Api { message, .. } => message.clone(),
        e => format!("Could not reach the server: {}", e.message()),
    }
}

// ---------------------------------------------------------------- blocking wrapper (the FFI and other non-async shells)

/// The core for shells that are not async: its own runtime; `call` blocks the calling thread (call it off the UI
/// thread). Rust shells that run tokio themselves can use [`App`] directly.
pub struct Core {
    rt: tokio::runtime::Runtime,
    app: Arc<App>,
}

impl Core {
    pub fn new(cfg: Config, platform: Arc<dyn Platform>) -> std::io::Result<Core> {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("cloudy-core")
            .build()?;
        let app = rt.block_on(App::start(cfg, platform));
        Ok(Core { rt, app })
    }

    /// `args_json`: a JSON array of positional arguments (an empty string means none). Answers JSON.
    pub fn call(&self, name: &str, args_json: &str) -> R<String> {
        let args: Vec<Value> = if args_json.trim().is_empty() {
            vec![]
        } else {
            match serde_json::from_str::<Value>(args_json).map_err(|_| bad())? {
                Value::Array(a) => a,
                v => vec![v],
            }
        };
        self.rt
            .block_on(self.app.call(name, args))
            .map(|v| v.to_string())
    }

    pub fn subscribe(&self, listener: EventListener) {
        let _g = self.rt.enter();
        self.app.subscribe(listener);
    }

    pub fn shutdown(&self) {
        self.rt.block_on(self.app.shutdown());
    }

    pub fn app(&self) -> &Arc<App> {
        &self.app
    }
}
