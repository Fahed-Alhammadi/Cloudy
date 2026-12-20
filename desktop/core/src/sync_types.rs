//! The sync engine's data: the stored state (and its packed form on disk), status, activity, transfers and the
//! small path helpers the engine uses everywhere.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// What both sides looked like after the last sync (`size`/`mtime`/`ino` local, `id`/`etag`/`rmtime` server).
/// `lname`: the name on this computer when it differs from the server's only by case or Unicode form.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub dir: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rmtime: Option<String>,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub mtime: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ino: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lname: Option<String>,
}

/// A server item as listed (what the state keeps of a folder's children).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Child {
    pub id: i64,
    pub name: String,
    pub is_dir: bool,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub etag: String,
    #[serde(default)]
    pub mtime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

/// A server folder's listing, valid while its etag is unchanged.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Folder {
    pub id: i64,
    pub etag: String,
    pub children: Vec<Child>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    pub root_id: i64,
    /// The local folder this state belongs to: a state from another folder is never applied to this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    pub base: HashMap<String, Entry>,
    /// Server listings by folder path.
    pub folders: HashMap<String, Folder>,
}

/// The state as stored on disk (version 2): base entries and server listings as arrays instead of objects with the
/// same keys repeated for every file, about half the size.
pub fn pack_state(s: &SyncState) -> Value {
    let mut base = serde_json::Map::with_capacity(s.base.len());
    for (k, e) in &s.base {
        let mut row = vec![
            json!(if e.dir { 1 } else { 0 }),
            json!(e.id),
            json!(e.etag),
            json!(e.rmtime),
            json!(e.size),
            json!(e.mtime),
            json!(e.ino),
        ];
        if let Some(l) = &e.lname {
            row.push(json!(l));
        }
        base.insert(k.clone(), Value::Array(row));
    }
    let mut folders = serde_json::Map::with_capacity(s.folders.len());
    for (k, f) in &s.folders {
        let children: Vec<Value> = f
            .children
            .iter()
            .map(|c| {
                let mut row = vec![
                    json!(c.id),
                    json!(c.name),
                    json!(if c.is_dir { 1 } else { 0 }),
                    json!(c.size),
                    json!(c.etag),
                    json!(c.mtime),
                ];
                if let Some(h) = &c.sha256 {
                    row.push(json!(h));
                }
                Value::Array(row)
            })
            .collect();
        folders.insert(k.clone(), json!([f.id, f.etag, children]));
    }
    let mut out = json!({ "v": 2, "rootId": s.root_id, "base": base, "folders": folders });
    if let Some(r) = &s.root {
        out["root"] = json!(r);
    }
    out
}

/// Reads the packed state (and the older object form). None: damaged (start over: always safe, nothing is deleted).
pub fn unpack_state(raw: &Value) -> Option<SyncState> {
    let o = raw.as_object()?;
    if o.get("v").and_then(Value::as_i64) != Some(2) {
        return serde_json::from_value(raw.clone()).ok(); // version 1: stored as it is in memory
    }
    let base_raw = o.get("base")?.as_object()?;
    let folders_raw = o.get("folders")?.as_object()?;
    let num = |v: &Value| v.as_f64();
    let opt_str = |v: Option<&Value>| v.and_then(Value::as_str).map(str::to_string);
    let mut base = HashMap::with_capacity(base_raw.len());
    for (k, r) in base_raw {
        let r = r.as_array()?;
        let e = Entry {
            dir: r.first()?.as_i64() == Some(1),
            id: r.get(1).and_then(Value::as_i64),
            etag: opt_str(r.get(2)),
            rmtime: opt_str(r.get(3)),
            size: num(r.get(4)?)? as u64,
            mtime: num(r.get(5)?)? as i64,
            ino: r.get(6).and_then(Value::as_u64),
            lname: opt_str(r.get(7)).filter(|s| !s.is_empty()),
        };
        base.insert(k.clone(), e);
    }
    let mut folders = HashMap::with_capacity(folders_raw.len());
    for (k, f) in folders_raw {
        let f = f.as_array()?;
        let children = f
            .get(2)?
            .as_array()?
            .iter()
            .map(|c| {
                let c = c.as_array()?;
                Some(Child {
                    id: c.first()?.as_i64()?,
                    name: c.get(1)?.as_str()?.to_string(),
                    is_dir: c.get(2)?.as_i64() == Some(1),
                    size: num(c.get(3)?)? as u64,
                    etag: c.get(4)?.as_str()?.to_string(),
                    mtime: c.get(5)?.as_str()?.to_string(),
                    sha256: opt_str(c.get(6)).filter(|s| !s.is_empty()),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        folders.insert(
            k.clone(),
            Folder {
                id: f.first()?.as_i64()?,
                etag: f.get(1)?.as_str()?.to_string(),
                children,
            },
        );
    }
    Some(SyncState {
        root_id: o.get("rootId")?.as_i64()?,
        root: opt_str(o.get("root")),
        base,
        folders,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Idle,
    Syncing,
    Paused,
    Offline,
    Error,
    Auth,
}

/// `code`: set for problems that stop the whole cycle (SyncError codes), so the app can explain them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: Phase,
    pub done: usize,
    pub total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sync: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// `size`: a file that went up or down; `from`: where a moved item was; `copy`: the name ours was kept under.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Activity {
    pub time: i64,
    pub path: String,
    /// uploaded, downloaded, deleted-local, deleted-remote, moved, conflict, folder
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Problem {
    pub path: String,
    pub message: String,
}

/// What is synced, for the app's overview.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FolderStats {
    pub dir: bool,
    pub items: u64,
    pub bytes: u64,
    pub busy: u64,
    pub problems: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Summary {
    pub files: u64,
    pub bytes: u64,
    pub top: HashMap<String, FolderStats>,
    pub sub: HashMap<String, HashMap<String, FolderStats>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferState {
    Waiting,
    Active,
    Failed,
    Cancelled,
    Done,
}

/// A file going up or down: in this pass (waiting, active) or lately (failed, cancelled, done).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Transfer {
    pub path: String,
    pub up: bool,
    pub size: u64,
    pub done: u64,
    pub state: TransferState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Group {
    pub list: Vec<Transfer>,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
}

/// What the Transfers page shows; long lists are cut (`count` and `bytes` are for the whole group).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TransferList {
    pub active: Vec<Transfer>,
    pub waiting: Group,
    pub failed: Vec<Transfer>,
    pub done: Group,
    pub limit: usize,
}

/// What the file manager shows on an item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Badge {
    Synced,
    Syncing,
    Error,
}

impl Badge {
    pub fn as_str(&self) -> &'static str {
        match self {
            Badge::Synced => "synced",
            Badge::Syncing => "syncing",
            Badge::Error => "error",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LastScan {
    pub full: bool,
    pub read: usize,
    pub dirs: usize,
}

/// What the engine tells its listeners (the app, tests).
#[derive(Debug, Clone)]
pub enum EngineEvent {
    Status(Status),
    Activity(Activity),
    Problems(Vec<Problem>),
    /// Paths whose badge may have changed; None: everything.
    Badges(Option<Vec<String>>),
    /// A folder taken out of sync that was left on this computer (it had changes not on the server).
    Kept(String),
    Transfers,
    /// A folder taken out of sync was renamed or moved on the server: the new list of excluded folders, to be saved.
    Excluded(Vec<String>),
}

static IGNORED: LazyLock<Regex> = LazyLock::new(|| {
    // Editors' safe-save names too (Word's ~WRL0001.tmp, gedit's .goutputstream-…, macOS's "x.sb-1a2b3c4d-…", vim's
    // "file~"): an editor renames the original to one of them for a moment, and a scan in that moment took it for a
    // rename, so the server file lost its history, shares and links.
    Regex::new(r"(?is)^(\.DS_Store|\._.*|Thumbs\.db|desktop\.ini|\.directory|Icon\r|~\$.*|\.~lock\..*#|.*\.swp|\.cloudy-tmp-.*|~WR[A-Z]\d+\.tmp|\.goutputstream-.*|.*\.sb-[0-9a-f]{8}-.*|.*~)$").unwrap()
});
pub(crate) static WINDOWS_BAD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)[<>:"|?*\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$"#).unwrap()
});

/// Names that are never synced (system files, editors' lock files, our own temp files).
pub fn is_ignored(name: &str) -> bool {
    IGNORED.is_match(name)
}

pub(crate) fn parent_of(p: &str) -> &str {
    p.rfind('/').map(|i| &p[..i]).unwrap_or("")
}
pub(crate) fn name_of(p: &str) -> &str {
    p.rfind('/').map(|i| &p[i + 1..]).unwrap_or(p)
}
pub(crate) fn under(p: &str, dir: &str) -> bool {
    p.len() > dir.len() && p.starts_with(dir) && p.as_bytes()[dir.len()] == b'/'
}
pub(crate) fn depth(p: &str) -> usize {
    p.split('/').count()
}
pub(crate) fn join(rel: &str, name: &str) -> String {
    if rel.is_empty() {
        name.to_string()
    } else {
        format!("{rel}/{name}")
    }
}
/// Is one of `p`'s folders (not `p` itself) in `set`? O(depth).
pub(crate) fn ancestor_in(set: &HashSet<String>, p: &str) -> bool {
    if set.is_empty() {
        return false;
    }
    let mut d = parent_of(p);
    while !d.is_empty() {
        if set.contains(d) {
            return true;
        }
        d = parent_of(d);
    }
    false
}
/// The folders above `p`, nearest first, ending with "" (the sync folder).
pub(crate) fn ancestors_of(p: &str) -> Vec<String> {
    let mut out = vec![];
    let mut d = parent_of(p);
    loop {
        out.push(d.to_string());
        if d.is_empty() {
            return out;
        }
        d = parent_of(d);
    }
}
/// Adds every folder above `p` to `set` (stops at the first one already there).
pub(crate) fn add_ancestors(set: &mut HashSet<String>, p: &str) {
    let mut d = parent_of(p);
    while !d.is_empty() && !set.contains(d) {
        set.insert(d.to_string());
        d = parent_of(d);
    }
}
/// Node's `path.extname` of a name: from the last dot, not for a leading dot.
pub(crate) fn extname(name: &str) -> &str {
    match name.rfind('.') {
        Some(i) if i > 0 => &name[i..],
        _ => "",
    }
}

pub fn now_ms() -> i64 {
    crate::fsx::ms_of(std::time::SystemTime::now())
}

#[cfg(test)]
mod ignored_names_tests {
    use super::is_ignored;

    #[test]
    fn editor_safe_save_names_are_ignored() {
        for n in [
            "~WRL0001.tmp",
            "~WRD1234.tmp",
            ".goutputstream-ABC123",
            "notes.txt.sb-1a2b3c4d-XyZ",
            "file.txt~",
            ".DS_Store",
        ] {
            assert!(is_ignored(n), "{n}");
        }
        for n in [
            "nginx.conf",
            "report.tmp",
            "WRL0001.tmp",
            "a~b.txt",
            "notes.sb.txt",
            "Makefile",
        ] {
            assert!(!is_ignored(n), "{n}");
        }
    }
}
