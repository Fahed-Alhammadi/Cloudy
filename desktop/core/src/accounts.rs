//! Several accounts in one desktop app: the settings file format, where each account's folder goes
//! (~/Cloudy/<username>), and the one-time move of an old ~/Cloudy into ~/Cloudy/<username>.

use std::path::{Component, Path, PathBuf};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

use crate::ignore::clean_rules;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// Stable id: names the account's sync-state file.
    pub id: String,
    pub server: String,
    pub user: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    /// The profile picture's version on the server (None: none).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    /// Missing: signed out by the server (folder and history kept). In this core the token lives in the platform's
    /// secret store; `token` is only set when the store could not keep it (see `token_plain`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_encrypted: Option<bool>,
    /// The token is in the platform's secret store under this account's id.
    #[serde(default, skip_serializing_if = "is_false")]
    pub token_stored: bool,
    /// Signed in for this session only: the token is kept in memory and never written anywhere.
    #[serde(default, skip_serializing_if = "is_false")]
    pub session_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_id: Option<i64>,
    /// Missing until the user chose it (setup).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default)]
    pub excluded: Vec<String>,
    #[serde(default)]
    pub paused: bool,
    /// Set while an old ~/Cloudy is being moved into ~/Cloudy/<username> (see `run_move`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moving_from: Option<String>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct SpeedLimit {
    pub on: bool,
    pub mbps: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Speeds {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up: Option<SpeedLimit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub down: Option<SpeedLimit>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Notify {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<bool>,
}

impl Notify {
    pub fn get(&self, kind: &str) -> bool {
        let v = match kind {
            "stopped" => self.stopped,
            "conflict" => self.conflict,
            "update" => self.update,
            _ => None,
        };
        v.unwrap_or_else(|| notify_default(kind))
    }
    pub fn set(&mut self, kind: &str, on: bool) -> bool {
        match kind {
            "stopped" => self.stopped = Some(on),
            "conflict" => self.conflict = Some(on),
            "update" => self.update = Some(on),
            _ => return false,
        }
        true
    }
    fn is_empty(&self) -> bool {
        self.stopped.is_none() && self.conflict.is_none() && self.update.is_none()
    }
}

/// Syncing stopped and edits in two places: on; "an update is ready": off.
pub fn notify_default(kind: &str) -> bool {
    matches!(kind, "stopped" | "conflict")
}
pub const NOTIFY_KINDS: [&str; 3] = ["stopped", "conflict", "update"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub version: u32,
    pub accounts: Vec<Account>,
    pub open_at_login: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badges: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_update: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notify: Option<Notify>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<Speeds>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ignore: Option<Vec<String>>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            version: 2,
            accounts: vec![],
            open_at_login: true,
            badges: None,
            auto_update: None,
            theme: None,
            notify: None,
            speed: None,
            ignore: None,
        }
    }
}

pub const SPEED_MIN: f64 = 0.1;
pub const SPEED_MAX: f64 = 1000.0;

/// A stored or typed limit; None when it is not one.
pub fn speed_of(raw: &Value) -> Option<SpeedLimit> {
    let o = raw.as_object()?;
    let on = o.get("on")?.as_bool()?;
    let mbps = o.get("mbps")?.as_f64()?;
    if !mbps.is_finite() {
        return None;
    }
    Some(SpeedLimit {
        on,
        mbps: (mbps.clamp(SPEED_MIN, SPEED_MAX) * 10.0).round() / 10.0,
    })
}

/// The id the account from a one-account settings file gets.
pub const MIGRATED_ID: &str = "main";

fn str_of(o: &Map<String, Value>, k: &str) -> Option<String> {
    o.get(k).and_then(|v| v.as_str()).map(str::to_string)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn excluded_of(v: Option<&Value>) -> Vec<String> {
    v.and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// Reads settings.json. The one-account format of 1.4 and older is read too (its account becomes `MIGRATED_ID`).
pub fn parse_settings(raw: &Value) -> Settings {
    let empty = Map::new();
    let o = raw.as_object().unwrap_or(&empty);
    let open_at_login = o
        .get("openAtLogin")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if o.get("version").and_then(|v| v.as_i64()) == Some(2)
        && let Some(list) = o.get("accounts").and_then(|v| v.as_array())
    {
        let accounts = list
            .iter()
            .filter_map(|a| {
                let m = a.as_object()?;
                if !(m.get("id")?.is_string()
                    && m.get("server")?.is_string()
                    && m.get("user")?.is_string())
                {
                    return None;
                }
                let mut m = m.clone();
                m.insert(
                    "excluded".into(),
                    Value::from(excluded_of(m.get("excluded"))),
                );
                let paused = truthy(m.get("paused"));
                m.insert("paused".into(), Value::Bool(paused));
                serde_json::from_value::<Account>(Value::Object(m)).ok()
            })
            .collect();
        let notify = notify_of(o.get("notify"));
        let speed = speeds_of(o.get("speed"));
        let ignore = clean_rules(o.get("ignore").unwrap_or(&Value::Null));
        return Settings {
            version: 2,
            accounts,
            open_at_login,
            badges: o.get("badges").and_then(|v| v.as_bool()),
            auto_update: (o.get("autoUpdate") == Some(&Value::Bool(false))).then_some(false),
            theme: str_of(o, "theme").filter(|t| t == "light" || t == "dark"),
            notify,
            speed,
            ignore: (!ignore.is_empty()).then_some(ignore),
        };
    }
    let mut accounts = vec![];
    if let (Some(server), Some(user)) = (str_of(o, "server"), str_of(o, "user"))
        && (truthy(o.get("folder")) || truthy(o.get("token")))
    {
        accounts.push(Account {
            id: MIGRATED_ID.into(),
            server,
            user,
            display_name: str_of(o, "displayName"),
            token: str_of(o, "token"),
            token_encrypted: o.get("tokenEncrypted").and_then(|v| v.as_bool()),
            root_id: o.get("rootId").and_then(|v| v.as_i64()),
            folder: str_of(o, "folder"),
            excluded: excluded_of(o.get("excluded")),
            paused: truthy(o.get("paused")),
            ..Default::default()
        });
    }
    Settings {
        version: 2,
        accounts,
        open_at_login,
        ..Default::default()
    }
}

fn speeds_of(raw: Option<&Value>) -> Option<Speeds> {
    let o = raw?.as_object()?;
    let up = o.get("up").and_then(speed_of);
    let down = o.get("down").and_then(speed_of);
    (up.is_some() || down.is_some()).then_some(Speeds { up, down })
}

fn notify_of(raw: Option<&Value>) -> Option<Notify> {
    let o = raw?.as_object()?;
    let mut n = Notify::default();
    for k in NOTIFY_KINDS {
        if let Some(b) = o.get(k).and_then(|v| v.as_bool()) {
            n.set(k, b);
        }
    }
    (!n.is_empty()).then_some(n)
}

/// A user name as one folder name that every desktop system accepts.
pub fn folder_name(user: &str) -> String {
    let n: String = user
        .nfc()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                || (c as u32) < 0x20
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut n = n.trim_end_matches(['.', ' ']).trim().to_string();
    if n.is_empty() || n == "." || n == ".." {
        n = "account".into();
    }
    static RESERVED: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$").unwrap()
    });
    if RESERVED.is_match(&n) {
        n.push('_');
    }
    n
}

/// The current platform's name, as Node's `process.platform`.
pub fn this_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(windows) {
        "win32"
    } else {
        "linux"
    }
}

fn case_insensitive(platform: &str) -> bool {
    platform == "darwin" || platform == "win32"
}

/// `path.resolve`: absolute, with "." and ".." taken out lexically.
pub fn resolve(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("/"))
            .join(p)
    };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c.as_os_str()),
        }
    }
    out
}

/// `child` is `parent` or somewhere inside it (plain path strings).
pub fn inside(child: &Path, parent: &Path) -> bool {
    let c = resolve(child);
    let p = resolve(parent);
    if cfg!(windows) {
        let l = |x: &Path| x.to_string_lossy().to_lowercase();
        let (c, p) = (PathBuf::from(l(&c)), PathBuf::from(l(&p)));
        return c.starts_with(&p);
    }
    c.starts_with(&p)
}

fn lower(p: PathBuf, platform: &str) -> String {
    let s = p.to_string_lossy().to_string();
    if case_insensitive(platform) {
        s.to_lowercase()
    } else {
        s
    }
}

/// The path as the file system sees it: links resolved in the part that exists, and lower-cased where names are
/// case-insensitive (macOS, Windows).
pub fn canonical(p: &Path, platform: &str) -> String {
    let mut cur = resolve(p);
    let mut rest: Vec<std::ffi::OsString> = vec![];
    loop {
        if let Ok(real) = std::fs::canonicalize(&cur) {
            let mut real = strip_verbatim(real);
            for r in rest.iter().rev() {
                real.push(r);
            }
            return lower(real, platform);
        }
        match (cur.parent(), cur.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                cur = parent.to_path_buf();
            }
            _ => return lower(resolve(p), platform),
        }
    }
}

/// Windows `canonicalize` gives `\\?\C:\…`: drop the prefix so paths compare with the plain spelling.
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\")
        && !rest.starts_with("UNC")
    {
        return PathBuf::from(rest);
    }
    p
}

/// `child` is `parent` or inside it, comparing the strings exactly.
fn within(child: &str, parent: &str) -> bool {
    if child == parent {
        return true;
    }
    let sep = std::path::MAIN_SEPARATOR;
    let prefix = if parent.ends_with('/') || parent.ends_with('\\') {
        parent.to_string()
    } else {
        format!("{parent}{sep}")
    };
    child.starts_with(&prefix)
}

/// Two sync folders must never be the same or one inside the other (each would sync the other's files).
pub fn overlaps(folder: &Path, others: &[Option<&Path>], platform: &str) -> bool {
    let f = canonical(folder, platform);
    others.iter().flatten().any(|o| {
        let c = canonical(o, platform);
        within(&f, &c) || within(&c, &f)
    })
}

fn empty_dir(p: &Path) -> bool {
    match std::fs::read_dir(p) {
        Ok(rd) => !rd
            .flatten()
            .any(|e| !e.file_name().to_string_lossy().starts_with('.')),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// Where a new account syncs by default: <home>/Cloudy/<username>. Taken: "<username> (2)"… The main folder is
/// <home>/Cloudy, unless that is itself another account's sync folder, then "Cloudy Files". Never inside or around
/// another account's folder, never a folder that already has files.
pub fn default_folder(home: &Path, user: &str, other_folders: &[Option<&Path>]) -> PathBuf {
    let name = folder_name(user);
    let platform = this_platform();
    for b in ["Cloudy", "Cloudy Files", "Cloudy Files 2", "Cloudy Files 3"] {
        let base = home.join(b);
        let bc = canonical(&base, platform);
        let taken = other_folders
            .iter()
            .flatten()
            .any(|o| inside(Path::new(&bc), Path::new(&canonical(o, platform))));
        if taken {
            continue;
        }
        for i in 1..50 {
            let p = base.join(if i == 1 {
                name.clone()
            } else {
                format!("{name} ({i})")
            });
            if overlaps(&p, other_folders, platform) {
                continue;
            }
            if empty_dir(&p) {
                return p;
            }
        }
    }
    home.join(format!("Cloudy {name}"))
}

/// Left in ~/Cloudy once it holds account folders: tells a finished move from one that has not started.
pub const MARKER: &str = ".cloudy-accounts";

/// Renames retried for a few seconds: on Windows an antivirus or the indexer briefly holds new folders.
pub fn rename_retrying(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut i = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let busy = matches!(
                    e.kind(),
                    std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ResourceBusy
                );
                if i >= 8 || !busy {
                    return Err(e);
                }
                std::thread::sleep(std::time::Duration::from_millis(250 * (i + 1)));
                i += 1;
            }
        }
    }
}

fn lexists(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

/// Whether this account syncs an old one-account ~/Cloudy that should move into ~/Cloudy/<username>.
pub fn needs_move(home: &Path, account: &Account, platform: &str) -> bool {
    let main = home.join("Cloudy");
    let Some(folder) = &account.folder else {
        return false;
    };
    if account.moving_from.is_some() {
        return false;
    }
    if canonical(Path::new(folder), platform) != canonical(&main, platform) {
        return false;
    }
    if !std::fs::symlink_metadata(&main).is_ok_and(|m| m.is_dir()) {
        return false;
    }
    !lexists(&main.join(MARKER))
}

/// The outcome of [`run_move`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MoveResult {
    Moved(PathBuf),
    Undone,
    Stuck,
}

/// Moves an old ~/Cloudy into ~/Cloudy/<username>, or finishes a move that was interrupted. Never deletes files.
pub fn run_move(home: &Path, account: &Account) -> MoveResult {
    let main = home.join("Cloudy");
    let aside = home.join(format!(".Cloudy-moving-{}", account.id));
    let target = main.join(folder_name(&account.user));
    if !lexists(&aside) {
        if lexists(&main.join(MARKER)) {
            return MoveResult::Moved(target);
        }
        if !std::fs::symlink_metadata(&main).is_ok_and(|m| m.is_dir()) {
            return MoveResult::Undone;
        }
        if rename_retrying(&main, &aside).is_err() {
            return MoveResult::Undone;
        }
    }
    let r = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(&main)?;
        std::fs::write(
            main.join(MARKER),
            "Cloudy: one folder per account in here.\n",
        )?;
        rename_retrying(&aside, &target)
    })();
    if r.is_ok() {
        return MoveResult::Moved(target);
    }
    let back = (|| -> std::io::Result<()> {
        let _ = std::fs::remove_file(main.join(MARKER));
        std::fs::remove_dir(&main)?;
        rename_retrying(&aside, &main)
    })();
    if back.is_ok() {
        MoveResult::Undone
    } else {
        MoveResult::Stuck
    }
}

/// The sync folder for a place the user picked with "Change…": the account always gets its own Cloudy/<username>
/// folder there. Picking the Cloudy folder itself gives Cloudy/<username>; picking a folder that is already named
/// after the account keeps it as it is.
pub fn folder_in(chosen: &Path, user: &str, platform: &str) -> PathBuf {
    let p = resolve(chosen);
    let name = folder_name(user);
    let fold = |s: &str| -> String {
        let n: String = s.nfc().collect();
        if case_insensitive(platform) {
            n.to_lowercase()
        } else {
            n
        }
    };
    let base = fold(
        &p.file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    let numbered = Regex::new(&format!(r"^{} \(\d+\)$", regex::escape(&fold(&name)))).unwrap();
    if base == fold(&name) || numbered.is_match(&base) {
        return p;
    }
    if base == fold("Cloudy") {
        return p.join(name);
    }
    p.join("Cloudy").join(name)
}
