//! Two-way sync between a local folder and a Cloudy folder.
//!
//! Each cycle compares three trees by relative path: the local folder, the server, and `base` (both sides as of the
//! last successful sync). A side "changed" if it differs from base; one-sided changes are copied to the other side,
//! changes on both sides keep both copies ("conflicted copy"). Deletions go to the server's trash or the computer's
//! trash, never straight to oblivion. Renames are detected by inode (local) and node id (server) so moving a folder
//! doesn't re-transfer it.
//!
//! Keeping it cheap on large folders:
//! - The server listing is cached per folder and only re-read when the folder's etag changed; changed folders are
//!   read in parallel.
//! - The local listing is cached per folder too. While the folder watcher works, a cycle only re-reads the folders
//!   it reported (and the ones this engine wrote to); a full scan still runs at start, every few minutes and
//!   whenever the watcher is not trusted.
//! - Events caused by this engine's own writes do not start another cycle.
//! - Work over the whole tree is done once per cycle, never once per item.
//! - The state file is only written when something in it changed.
//!
//! Concurrency: the engine's mutable data sits behind one mutex that is never held across an await; listeners are
//! called with the lock released.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use futures::StreamExt;
use futures::stream::FuturesUnordered;
use indexmap::IndexMap;
use tokio_util::sync::CancellationToken;
use unicode_normalization::UnicodeNormalization;

use crate::api::{Api, BatchEntry, BatchResult, BoxFut, Progress};
use crate::error::{Error, Result};
use crate::fsx::{self, Meta};
use crate::ignore::Rules;
pub use crate::sync_types::*;

pub type SaveStateFn = Arc<dyn Fn(SyncState) -> BoxFut<'static, Result<()>> + Send + Sync>;
pub type TrashFn = Arc<dyn Fn(PathBuf) -> BoxFut<'static, Result<()>> + Send + Sync>;
/// Asked before deleting many files at once; false keeps them. `where`: "local" or "remote".
pub type ConfirmFn = Arc<dyn Fn(usize, &'static str) -> BoxFut<'static, bool> + Send + Sync>;
pub type Listener = Arc<dyn Fn(&EngineEvent) + Send + Sync>;
pub type HookFn = Arc<dyn Fn() -> BoxFut<'static, ()> + Send + Sync>;

pub struct EngineOptions {
    pub api: Arc<Api>,
    pub root: PathBuf,
    pub root_id: i64,
    pub excluded: Vec<String>,
    /// The user's ignore rules: never synced in either direction, nothing deleted for them.
    pub ignore: Vec<String>,
    pub state: Option<SyncState>,
    pub save_state: SaveStateFn,
    /// Moves a local file or folder to the computer's trash.
    pub trash: TrashFn,
    pub confirm_deletes: Option<ConfirmFn>,
    /// Label in conflict file names: "report (conflicted copy 2026-10-25 153000).pdf".
    pub conflict_label: Option<String>,
    /// Problems are reported with these texts (keys as in `MESSAGES`).
    pub messages: HashMap<String, String>,
    /// Pretend another platform ("darwin", "win32", "linux"): tests.
    pub platform: Option<String>,
    /// Clock for conflict names (tests).
    pub now: Option<Arc<dyn Fn() -> chrono::DateTime<chrono::Local> + Send + Sync>>,
    /// Seconds between full checks when nothing else triggers a sync.
    pub interval_sec: Option<u64>,
    pub live: bool,
}

impl EngineOptions {
    pub fn new(
        api: Arc<Api>,
        root: PathBuf,
        root_id: i64,
        save_state: SaveStateFn,
        trash: TrashFn,
    ) -> EngineOptions {
        EngineOptions {
            api,
            root,
            root_id,
            excluded: vec![],
            ignore: vec![],
            state: None,
            save_state,
            trash,
            confirm_deletes: None,
            conflict_label: None,
            messages: HashMap::new(),
            platform: None,
            now: None,
            interval_sec: None,
            live: true,
        }
    }
}

const MESSAGES: [(&str, &str); 11] = [
    (
        "case",
        "Another item has the same name with different upper/lower case",
    ),
    ("windowsName", "The name is not allowed on Windows"),
    ("badName", "The name is not allowed"),
    ("spaces", "Names cannot start or end with a space"),
    ("noParent", "Its folder is not on the server yet"),
    ("locked", "The file is in use by another program"),
    (
        "incomplete",
        "The download was incomplete. It is tried again.",
    ),
    (
        "outside",
        "Its folder links to a place outside the sync folder",
    ),
    ("cancelled", "Cancelled. It waits until you choose Retry."),
    (
        "notTrashed",
        "Deleted on the server, but it could not be moved to the Trash, so it is still here. Close the programs that use it, or delete it yourself. Cloudy tries again later.",
    ),
    (
        "offNotTrashed",
        "No longer synced, but it could not be moved to the Trash, so it is still on this computer. Close the programs that use it, or delete it yourself. Cloudy tries again later.",
    ),
];

/// What `remove_local_copies` left on this computer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Left {
    /// Files that are new, edited or unreadable.
    pub changed: usize,
    /// Items the trash refused.
    pub refused: usize,
}

/// The "delete them too?" question: from this many files, when they are a tenth of the account's files or more…
const MASS_DELETE: usize = 100;
/// …and from this many whatever the account's size.
const MASS_DELETE_ALWAYS: usize = 1000;
/// Downloads/uploads at once.
pub const TRANSFERS: usize = 6;
/// Server requests at once for listings, new folders and deletions.
const REQUESTS: usize = 8;
/// Local folders read at once.
const SCAN_DIRS: usize = 16;
/// During a long cycle the state is saved at most this often (and always at the end of a cycle, when it changed).
const SAVE_EVERY: i64 = 10_000;
/// How long after its own write an event for that path is checked against what was written (see is_echo).
const ECHO_MS: i64 = 5000;
/// This many files in a row answered with a server error: the server is unwell, the cycle stops.
const SERVER_ERRORS: u32 = 5;
/// After a failed pass the next try comes this much later, doubling up to RETRY_MAX while the failures go on.
const RETRY_MS: u64 = 30_000;
const RETRY_MAX: u64 = 300_000;

fn same_file(a: (u64, i64), b: (u64, i64)) -> bool {
    a == b
}

/// Is a saved state still about this server's files? Used before reusing it after signing in again (node ids are
/// only unique within one database: a reset server reuses them). When in doubt the answer is false.
pub async fn state_fits_server(api: &Arc<Api>, state: Option<&SyncState>) -> Result<bool> {
    let Some(state) = state else { return Ok(true) };
    if state.base.is_empty() {
        return Ok(true); // nothing that could be misread
    }
    let Some(cached) = state.folders.get("") else {
        return Ok(false);
    };
    if cached.id != state.root_id {
        return Ok(false);
    }
    if cached.children.is_empty() {
        return Ok(true);
    }
    let root = api.node(state.root_id).await?;
    let now: HashMap<i64, crate::api::RemoteNode> = root
        .children
        .unwrap_or_default()
        .into_iter()
        .map(|c| (c.id, c))
        .collect();
    let mut same = 0usize;
    for c in &cached.children {
        let Some(n) = now.get(&c.id) else { continue };
        if n.is_dir != c.is_dir {
            return Ok(false);
        }
        if n.name == c.name && (c.is_dir || n.etag == c.etag) {
            same += 1;
        }
    }
    let present = cached
        .children
        .iter()
        .filter(|c| now.contains_key(&c.id))
        .count();
    Ok(same > 0 && same * 2 >= present)
}

/// A local item as scanned. `name`: the name as it is on disk (the map key uses the server's spelling when the
/// filesystem treats both as one).
#[derive(Debug, Clone)]
pub struct Local {
    pub dir: bool,
    pub size: u64,
    pub mtime: i64,
    pub ino: u64,
    pub name: String,
}

/// A server item as listed. `sha256`: lets a first sync compare files without downloading them.
#[derive(Debug, Clone)]
pub struct Remote {
    pub dir: bool,
    pub id: i64,
    pub etag: String,
    pub size: u64,
    pub mtime: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone)]
enum Stat {
    Gone,
    Other,
    Item(Local),
}

/// A folder's entries as last read from disk. `ino`: the folder's own inode (a listing is reused only for the same
/// inode: a path can name another folder later).
#[derive(Debug, Clone)]
struct Listing {
    full: PathBuf,
    ino: u64,
    names: Vec<String>,
    stats: Vec<Stat>,
}

/// What a path looked like right after this engine wrote it: None = not there.
type Snap = Option<(bool, u64, i64)>;

fn snap_of(m: Option<Meta>) -> Snap {
    m.map(|m| {
        if m.is_dir {
            (true, 0, 0)
        } else {
            (false, m.size, m.mtime)
        }
    })
}

#[derive(Debug, Clone)]
struct SelfWrite {
    busy: u32,
    until: i64,
    snap: Option<Snap>,
}

#[derive(Debug, Clone, Copy)]
struct Fold {
    case_fold: bool,
    norm_fold: bool,
}

struct Xfer {
    t: Transfer,
    sig: Option<CancellationToken>,
    seen: Option<(i64, u64)>,
    moved: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    MkdirRemote,
    MkdirLocal,
    Record,
    Upload,
    Download,
    Compare,
    Conflict,
    DeleteRemote,
    DeleteLocal,
    Forget,
}

impl Op {
    fn is_transfer(self) -> bool {
        matches!(self, Op::Upload | Op::Download | Op::Compare | Op::Conflict)
    }
}

/// Base paths by node id, and by folded name.
type BaseIndex = (HashMap<u64, String>, HashMap<String, String>);

struct Inner {
    excluded: Arc<Vec<String>>,
    state: SyncState,
    status: Status,
    activity: Vec<Activity>,
    problems: Vec<Problem>,
    last_scan: LastScan,
    case_insensitive: bool,
    running: bool,
    again: bool,
    paused: bool,
    stopped: bool,
    signed_out: bool,
    /// Paths of this cycle that could not be read or are not allowed: left alone on both sides. Stored folded.
    unknown: HashSet<String>,
    timer_gen: u64,
    retry_gen: u64,
    retry_wait: Option<u64>,
    failures: u32,
    interval_gen: u64,
    /// Linux: the folders watched one by one, with their inode.
    dir_watchers: HashMap<PathBuf, u64>,
    watching: bool,
    live: Option<CancellationToken>,
    abort: CancellationToken,
    /// Folders turned off that are still on this computer: they go to the trash at the start of a cycle, and stay in
    /// this list (and in the base) while the trash refuses them.
    pending_remove: Vec<String>,
    /// Deleted on the server, but refused by the trash here: tried again by every pass, without asking again whether
    /// that many files may go.
    not_trashed: HashSet<String>,
    fold: Option<Fold>,
    remote_names: HashMap<String, HashMap<String, String>>,
    last_save: i64,
    state_dirty: bool,
    root_real: Option<PathBuf>,
    dir_cache: HashMap<String, Arc<Listing>>,
    dirty_dirs: HashSet<String>,
    full_scan: bool,
    self_writes: HashMap<String, SelfWrite>,
    pending_forget: HashSet<String>,
    base_index: Option<Arc<BaseIndex>>,
    dir_names: HashMap<PathBuf, HashMap<String, String>>,
    busy: HashSet<String>,
    busy_below: HashMap<String, i64>,
    problem_paths: HashSet<String>,
    badge_fold: Option<(u64, HashMap<String, String>)>,
    passes: u64,
    xfers: IndexMap<String, Xfer>,
    ended: Vec<Transfer>,
    held: HashSet<String>,
    cycle_excluded: Option<Arc<Vec<String>>>,
    /// Server ids of the excluded folders (from the listings as last synced), by id: one renamed or moved on the
    /// server is found again under its new name and stays out (it used to be downloaded in full).
    excluded_ids: HashMap<i64, String>,
    rules: Arc<Rules>,
    cycle_rules: Option<Arc<Rules>>,
    ignored_here: HashMap<String, (u64, u64)>,
    cycles: u64,
}

/// Test hooks on the engine itself (the TypeScript tests wrapped its methods).
#[derive(Default, Clone)]
pub struct EngineHooks {
    /// Runs after each local scan, before anything is carried out.
    pub after_scan: Option<HookFn>,
}

pub struct SyncEngine {
    me: Weak<SyncEngine>,
    pub api: Arc<Api>,
    pub root: PathBuf,
    pub root_id: i64,
    o: EngineOptions,
    platform: String,
    rt: tokio::runtime::Handle,
    inner: Mutex<Inner>,
    /// Its own lock, never taken while `inner` is held: notify's (un)watch waits for its event thread, and that thread
    /// may be in our handler waiting for `inner` (Linux, per-folder watches: a deadlock).
    watcher: Mutex<Option<Box<dyn notify::Watcher + Send>>>,
    listeners: Mutex<Vec<Listener>>,
    idle: tokio::sync::Notify,
    pub hooks: Mutex<EngineHooks>,
}

/// Runs `work` over `items` with at most `limit` at once; `work` returns more items. On the first error nothing new
/// starts, and it fails once the running ones have ended.
async fn drain<T, F, Fut>(mut items: Vec<T>, limit: usize, work: F) -> Result<()>
where
    F: Fn(T) -> Fut,
    Fut: Future<Output = Result<Vec<T>>>,
{
    let mut running = FuturesUnordered::new();
    let mut error: Option<Error> = None;
    loop {
        while error.is_none() && running.len() < limit {
            match items.pop() {
                Some(i) => running.push(work(i)),
                None => break,
            }
        }
        match running.next().await {
            None => break,
            Some(Ok(more)) => items.extend(more),
            Some(Err(e)) => {
                if error.is_none() {
                    error = Some(e);
                }
            }
        }
    }
    error.map_or(Ok(()), Err)
}

/// Runs `work` over `items` in order with at most `limit` at once (errors are handled by `work`).
async fn pool<T, F, Fut>(items: Vec<T>, limit: usize, work: F)
where
    F: Fn(T) -> Fut,
    Fut: Future<Output = ()>,
{
    futures::stream::iter(items)
        .for_each_concurrent(limit.max(1), work)
        .await;
}

/// Shared by the workers of one reconcile.
struct RunCtx {
    done: AtomicUsize,
    again: AtomicBool,
    fatal: Mutex<Option<Error>>,
    server_errors: AtomicU32,
}

impl RunCtx {
    fn fatal(&self) -> bool {
        self.fatal.lock().unwrap().is_some()
    }
    fn set_fatal(&self, e: Error) {
        let mut f = self.fatal.lock().unwrap();
        if f.is_none() {
            *f = Some(e);
        }
    }
}

impl SyncEngine {
    /// Must be called inside a tokio runtime (its timers and watcher callbacks run there).
    pub fn new(o: EngineOptions) -> Arc<SyncEngine> {
        let platform = o
            .platform
            .clone()
            .unwrap_or_else(|| crate::accounts::this_platform().to_string());
        let case_insensitive = platform == "darwin" || platform == "win32";
        let root_s = o.root.to_string_lossy().to_string();
        // A state for another account or folder, or one that is damaged, is not used: an empty base is always safe.
        let usable = o.state.as_ref().is_some_and(|st| {
            st.root_id == o.root_id && st.root.as_ref().is_none_or(|r| *r == root_s)
        });
        let (mut state, dirty) = match (&o.state, usable) {
            (Some(st), true) => (st.clone(), st.root.as_deref() != Some(root_s.as_str())),
            _ => (
                SyncState {
                    root_id: o.root_id,
                    root: Some(root_s.clone()),
                    ..Default::default()
                },
                true,
            ),
        };
        state.root = Some(root_s);
        // Turned off, but still in the base: Cloudy quit before the trash took it (see `remove_excluded`).
        let pending_remove = if o.excluded.is_empty() {
            vec![]
        } else {
            let mut there: HashSet<String> = state.base.keys().cloned().collect();
            for k in state.base.keys() {
                add_ancestors(&mut there, k);
            }
            let left = o.excluded.iter().filter(|e| there.contains(*e));
            left.cloned().collect()
        };
        let inner = Inner {
            excluded: Arc::new(o.excluded.clone()),
            state,
            status: Status::default(),
            activity: vec![],
            problems: vec![],
            last_scan: LastScan {
                full: true,
                read: 0,
                dirs: 0,
            },
            case_insensitive,
            running: false,
            again: false,
            paused: false,
            stopped: false,
            signed_out: false,
            unknown: HashSet::new(),
            timer_gen: 0,
            retry_gen: 0,
            retry_wait: None,
            failures: 0,
            interval_gen: 0,
            dir_watchers: HashMap::new(),
            watching: false,
            live: None,
            abort: CancellationToken::new(),
            pending_remove,
            not_trashed: HashSet::new(),
            fold: None,
            remote_names: HashMap::new(),
            last_save: 0,
            state_dirty: dirty,
            root_real: None,
            dir_cache: HashMap::new(),
            dirty_dirs: HashSet::new(),
            full_scan: true,
            self_writes: HashMap::new(),
            pending_forget: HashSet::new(),
            base_index: None,
            dir_names: HashMap::new(),
            busy: HashSet::new(),
            busy_below: HashMap::new(),
            problem_paths: HashSet::new(),
            badge_fold: None,
            passes: 0,
            xfers: IndexMap::new(),
            ended: vec![],
            held: HashSet::new(),
            cycle_excluded: None,
            excluded_ids: HashMap::new(),
            rules: Arc::new(Rules::new(&o.ignore)),
            cycle_rules: None,
            ignored_here: HashMap::new(),
            cycles: 0,
        };
        Arc::new_cyclic(|me| SyncEngine {
            me: me.clone(),
            api: o.api.clone(),
            root: o.root.clone(),
            root_id: o.root_id,
            o,
            platform,
            rt: tokio::runtime::Handle::current(),
            inner: Mutex::new(inner),
            watcher: Mutex::new(None),
            listeners: Mutex::new(vec![]),
            idle: tokio::sync::Notify::new(),
            hooks: Mutex::new(EngineHooks::default()),
        })
    }

    fn with<R>(&self, f: impl FnOnce(&mut Inner) -> R) -> R {
        f(&mut self.inner.lock().unwrap())
    }

    /// Listens to the engine's events.
    pub fn on(&self, l: Listener) {
        self.listeners.lock().unwrap().push(l);
    }

    fn emit(&self, ev: EngineEvent) {
        let ls = self.listeners.lock().unwrap().clone();
        for l in ls {
            l(&ev);
        }
    }

    // ------------------------------------------------------------ read-only views

    pub fn status(&self) -> Status {
        self.with(|i| i.status.clone())
    }
    pub fn problems(&self) -> Vec<Problem> {
        self.with(|i| i.problems.clone())
    }
    pub fn activity(&self) -> Vec<Activity> {
        self.with(|i| i.activity.clone())
    }
    pub fn state(&self) -> SyncState {
        self.with(|i| i.state.clone())
    }
    pub fn excluded(&self) -> Vec<String> {
        self.with(|i| i.excluded.as_ref().clone())
    }
    pub fn last_scan(&self) -> LastScan {
        self.with(|i| i.last_scan.clone())
    }
    pub fn is_paused(&self) -> bool {
        self.with(|i| i.paused)
    }
    /// Per rule, what the last full scan of this computer's folder left out: (items, folders).
    pub fn ignored_here(&self) -> HashMap<String, (u64, u64)> {
        self.with(|i| i.ignored_here.clone())
    }
    /// The wait of the pending retry after a failed pass, if one is pending (ms).
    pub fn pending_retry(&self) -> Option<u64> {
        self.with(|i| i.retry_wait)
    }
    /// How many cycles ran (tests).
    pub fn cycles(&self) -> u64 {
        self.with(|i| i.cycles)
    }
    /// Whether this folder's filesystem treats names differing only in case or Unicode form as one name.
    pub fn case_insensitive(&self) -> bool {
        self.with(|i| i.case_insensitive)
    }
    /// Drops the cached server listings: every folder is listed again by the next cycle.
    pub fn clear_listings(&self) {
        self.with(|i| {
            i.state.folders.clear();
            i.state_dirty = true;
        });
    }

    // ------------------------------------------------------------ lifecycle

    /// Starts watching the folder and the server's live events, and syncs now.
    pub fn start(&self) {
        let live = self.with(|i| {
            i.stopped = false;
            i.signed_out = false;
            if i.abort.is_cancelled() {
                i.abort = CancellationToken::new();
            }
            i.full_scan = true;
            i.live.is_none()
        });
        let watching = self.start_watching();
        self.with(|i| i.watching = watching);
        self.reset_interval();
        if self.o.live && live {
            let me = self.me.clone();
            self.rt.spawn(async move { listen(me).await });
        }
        self.schedule(0);
    }

    /// Full checks on a timer: every 5 minutes as a safety net while the watcher works, every minute without it.
    fn reset_interval(&self) {
        let (generation, watching) = self.with(|i| {
            i.interval_gen += 1;
            (i.interval_gen, i.watching)
        });
        let secs = self
            .o
            .interval_sec
            .unwrap_or(if watching { 300 } else { 60 });
        let me = self.me.clone();
        self.rt.spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(secs)).await;
                let Some(e) = me.upgrade() else { return };
                if e.with(|i| i.interval_gen != generation || i.stopped) {
                    return;
                }
                e.with(|i| i.full_scan = true);
                e.schedule(0);
            }
        });
    }

    fn per_folder_watch(&self) -> bool {
        cfg!(target_os = "linux")
    }

    fn start_watching(&self) -> bool {
        if self.per_folder_watch() {
            // One watcher for every folder, each added (non-recursive) by the scan before the folder is read.
            return match self.new_watcher() {
                Some(w) => {
                    self.with(|i| i.dir_watchers.clear());
                    let old = self.watcher.lock().unwrap().replace(w);
                    drop(old);
                    true
                }
                None => false,
            };
        }
        let Some(mut w) = self.new_watcher() else {
            return false;
        };
        if w.watch(&self.root, notify::RecursiveMode::Recursive)
            .is_err()
        {
            return false; // the periodic check still runs
        }
        let old = self.watcher.lock().unwrap().replace(w);
        drop(old);
        true
    }

    fn new_watcher(&self) -> Option<Box<dyn notify::Watcher + Send>> {
        let me = self.me.clone();
        let roots: Vec<PathBuf> = {
            let mut v = vec![self.root.clone()];
            if let Ok(r) = std::fs::canonicalize(&self.root)
                && r != self.root
            {
                v.push(r);
            }
            v
        };
        let handler = move |res: notify::Result<notify::Event>| {
            let Some(e) = me.upgrade() else { return };
            match res {
                Ok(ev) => {
                    if matches!(
                        ev.kind,
                        notify::EventKind::Access(
                            notify::event::AccessKind::Open(_) | notify::event::AccessKind::Read
                        )
                    ) {
                        return; // reading changes nothing
                    }
                    if ev.need_rescan() || ev.paths.is_empty() {
                        e.on_fs_event(None);
                        return;
                    }
                    for p in &ev.paths {
                        let rel = roots.iter().find_map(|r| p.strip_prefix(r).ok());
                        match rel {
                            Some(rel) => {
                                let s: Vec<String> = rel
                                    .components()
                                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                                    .collect();
                                e.on_fs_event(Some(s.join("/")));
                            }
                            None => e.on_fs_event(None),
                        }
                    }
                }
                Err(err) => {
                    // A removed watched folder ends its own watch (Linux); anything else stops watching.
                    if matches!(
                        err.kind,
                        notify::ErrorKind::PathNotFound | notify::ErrorKind::WatchNotFound
                    ) {
                        return;
                    }
                    let e2 = e.clone();
                    e.rt.spawn(async move { e2.watcher_failed() });
                }
            }
        };
        // No open/read events: on Linux every folder the scan reads would report itself and start the next scan,
        // forever (notify's default includes IN_OPEN). Writes still come as modify and close-after-write.
        let config = notify::Config::default()
            .with_event_kinds(notify::EventKindMask::CORE | notify::EventKindMask::ACCESS_CLOSE);
        <notify::RecommendedWatcher as notify::Watcher>::new(handler, config)
            .ok()
            .map(|w| Box::new(w) as Box<dyn notify::Watcher + Send>)
    }

    fn close_watchers(&self) {
        self.with(|i| i.dir_watchers.clear());
        let w = self.watcher.lock().unwrap().take();
        drop(w);
    }

    /// The folder watcher stopped working (an error, or Linux's inotify limit): from now on every cycle reads the
    /// whole folder and the timer checks every minute.
    pub fn watcher_failed(&self) {
        if !self.with(|i| i.watching) {
            return;
        }
        self.close_watchers();
        let stopped = self.with(|i| {
            i.watching = false;
            i.full_scan = true;
            i.stopped
        });
        if stopped {
            return;
        }
        self.reset_interval();
        self.schedule(0);
    }

    /// `rel`: the changed path on disk, relative to the root (None: unknown, read everything).
    fn on_fs_event(&self, rel: Option<String>) {
        if self.with(|i| i.stopped) {
            return;
        }
        let Some(rel) = rel else {
            self.with(|i| i.full_scan = true);
            self.schedule(1500);
            return;
        };
        if rel.is_empty()
            || is_ignored(name_of(&rel))
            || self.with(|i| i.rules.clone()).covers(&rel)
        {
            return; // npm install in an ignored folder: no cycles
        }
        let f = self.fold_path(&rel);
        self.with(|i| {
            i.dirty_dirs.insert(parent_of(&f).to_string());
            i.dirty_dirs.insert(f.clone()); // a folder of its own: read it too
        });
        if !self.is_echo(&rel, &f) {
            self.schedule(1500);
        }
    }

    /// True if this event is about a write of this engine: the path is being written, or it still looks exactly like
    /// right after the write.
    fn is_echo(&self, rel: &str, folded: &str) -> bool {
        let w = self.with(|i| i.self_writes.get(folded).cloned());
        let Some(w) = w else { return false };
        if w.busy > 0 {
            return true;
        }
        if now_ms() > w.until {
            self.with(|i| i.self_writes.remove(folded));
            return false;
        }
        let snap = snap_of(fsx::lstat_opt(&self.full(rel)));
        w.snap == Some(snap)
    }

    /// Marks local paths this engine is about to write (and their folders).
    fn begin_write(&self, paths: &[&str]) -> Vec<String> {
        let mut keys: Vec<String> = vec![];
        for p in paths {
            for q in [p.to_string(), parent_of(p).to_string()] {
                let k = self.fold_path(&q);
                if !keys.contains(&k) {
                    keys.push(k);
                }
            }
        }
        self.with(|i| {
            for k in &keys {
                let w = i.self_writes.entry(k.clone()).or_insert(SelfWrite {
                    busy: 0,
                    until: i64::MAX,
                    snap: None,
                });
                w.busy += 1;
                w.until = i64::MAX;
            }
        });
        keys
    }

    /// After a write: its folders are read again by the next scan, and their state is remembered for is_echo.
    async fn end_write(&self, keys: Vec<String>) {
        self.with(|i| {
            for k in &keys {
                i.dirty_dirs.insert(k.clone());
            }
        });
        for k in keys {
            let last = self.with(|i| match i.self_writes.get_mut(&k) {
                Some(w) => {
                    w.busy = w.busy.saturating_sub(1);
                    w.busy == 0
                }
                None => false,
            });
            if !last {
                continue;
            }
            let st = fsx::alstat_opt(&self.full(&k)).await;
            let watch_dir = self.with(|i| {
                if let Some(w) = i.self_writes.get_mut(&k) {
                    w.snap = Some(snap_of(st));
                    if w.busy == 0 {
                        w.until = now_ms() + ECHO_MS;
                    }
                }
                i.watching
            });
            // Linux: a folder this engine just created needs its own watcher now, not after the next scan.
            if let Some(st) = st
                && st.is_dir
                && self.per_folder_watch()
                && watch_dir
            {
                self.watch_dir(&self.full(&k), st.ino);
            }
        }
    }

    /// Stops watching and syncing; running transfers are aborted. Returns once a running cycle has wound down; after
    /// that the engine saves nothing, unless `save` (quitting the app: keep what this cycle finished), once, here.
    pub async fn stop(&self, save: bool) {
        let (live, abort) = self.with(|i| {
            i.stopped = true;
            i.watching = false;
            i.interval_gen += 1;
            i.timer_gen += 1;
            (i.live.take(), i.abort.clone())
        });
        self.close_watchers();
        self.clear_retry();
        if let Some(l) = live {
            l.cancel();
        }
        abort.cancel();
        self.wait_idle().await;
        self.clear_busy();
        if save && self.with(|i| i.state_dirty) {
            let st = self.with(|i| {
                flush_forget(i);
                i.state.clone()
            });
            let _ = (self.o.save_state)(st).await;
        }
    }

    /// Returns once no cycle runs.
    pub async fn wait_idle(&self) {
        loop {
            let n = self.idle.notified();
            tokio::pin!(n);
            n.as_mut().enable();
            if !self.with(|i| i.running) {
                return;
            }
            n.await;
        }
    }

    /// Pauses syncing; a running download or upload is aborted (it starts over on resume).
    pub fn pause(&self) {
        let abort = self.with(|i| {
            i.paused = true;
            i.abort.clone()
        });
        abort.cancel();
        self.set_status(Some(Phase::Paused), |s| {
            s.done = 0;
            s.total = 0;
            s.current = None;
        });
    }

    pub fn resume(&self) {
        self.with(|i| {
            i.paused = false;
            i.signed_out = false;
            i.full_scan = true;
            if i.abort.is_cancelled() {
                i.abort = CancellationToken::new();
            }
        });
        self.set_status(Some(Phase::Idle), |_| {});
        self.schedule(0);
    }

    /// Syncs soon, reading every local folder (waking from sleep, "Sync now").
    pub fn rescan(&self, ms: u64) {
        self.with(|i| i.full_scan = true);
        self.schedule(ms);
    }

    pub fn schedule(&self, ms: u64) {
        let generation = self.with(|i| {
            if i.stopped || i.signed_out {
                return None; // signed out: nothing works until a new sign-in restarts the engine
            }
            if i.running {
                i.again = true;
                return None;
            }
            i.timer_gen += 1;
            Some(i.timer_gen)
        });
        let Some(generation) = generation else { return };
        let me = self.me.clone();
        self.rt.spawn(async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            let Some(e) = me.upgrade() else { return };
            if e.with(|i| i.timer_gen != generation) {
                return;
            }
            e.sync().await;
        });
    }

    /// Runs sync cycles until nothing is left to do. Errors end up in `status`.
    pub async fn sync(&self) {
        let go = self.with(|i| {
            if i.paused || i.running {
                if i.running {
                    i.again = true;
                }
                return false;
            }
            i.running = true;
            true
        });
        if !go {
            return;
        }
        let r = self.sync_passes().await;
        if let Err(e) = r {
            self.with(|i| i.full_scan = true); // whatever this cycle had read is not trusted
            let _ = self.save(true).await;
            let (stopped, paused) = self.with(|i| (i.stopped, i.paused));
            if !(stopped || paused) {
                let msg = e.message();
                if e.status() == Some(401) {
                    self.with(|i| i.signed_out = true);
                    self.clear_retry();
                    self.set_status(Some(Phase::Auth), |s| {
                        s.current = None;
                        s.error = Some(msg);
                        s.code = None;
                    });
                } else if e.is_network() {
                    self.set_status(Some(Phase::Offline), |s| {
                        s.current = None;
                        s.error = Some(msg);
                        s.code = None;
                    });
                    self.retry_later();
                } else {
                    let code = e.sync_code().map(str::to_string);
                    self.set_status(Some(Phase::Error), |s| {
                        s.current = None;
                        s.error = Some(msg);
                        s.code = code;
                    });
                    self.retry_later();
                }
            }
        }
        self.clear_busy(); // whatever was left waits for the next pass: shown as not yet synced
        self.with(|i| {
            i.xfers.clear();
            i.passes += 1;
            i.running = false;
        });
        self.emit(EngineEvent::Transfers);
        self.idle.notify_waiters();
    }

    async fn sync_passes(&self) -> Result<()> {
        loop {
            self.with(|i| {
                i.again = false;
                i.problems.clear();
            });
            for _ in 0..5 {
                if self.with(|i| i.paused || i.stopped) {
                    break;
                }
                if !self.cycle().await? {
                    break;
                }
            }
            let problems = self.problems();
            self.emit(EngineEvent::Problems(problems));
            self.problem_badges();
            if !self.with(|i| i.again && !i.paused && !i.stopped) {
                break;
            }
        }
        if !self.with(|i| i.paused || i.stopped) {
            // Failures fixed since (or gone) leave the Transfers list; cancelled files stay problems.
            self.with(|i| {
                let still: HashSet<String> = i.problems.iter().map(|x| x.path.clone()).collect();
                i.ended
                    .retain(|t| t.state == TransferState::Done || still.contains(&t.path));
            });
            self.clear_retry(); // it worked: the next failure starts with the short wait again
            self.set_status(Some(Phase::Idle), |s| {
                s.done = 0;
                s.total = 0;
                s.current = None;
                s.last_sync = Some(now_ms());
                s.error = None;
                s.code = None;
            });
        }
        Ok(())
    }

    /// Tries again after a failed pass: 30 s, then 1, 2, 4 and from then on 5 minutes while the failures go on. One
    /// timer only.
    fn retry_later(&self) {
        let (generation, wait) = self.with(|i| {
            i.retry_gen += 1;
            let wait = (RETRY_MS * 2u64.pow(i.failures.min(10))).min(RETRY_MAX);
            i.failures += 1;
            i.retry_wait = Some(wait);
            (i.retry_gen, wait)
        });
        let me = self.me.clone();
        self.rt.spawn(async move {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            let Some(e) = me.upgrade() else { return };
            let mine = e.with(|i| {
                if i.retry_gen != generation {
                    return false;
                }
                i.retry_wait = None;
                true
            });
            if mine {
                e.schedule(0);
            }
        });
    }

    fn clear_retry(&self) {
        self.with(|i| {
            i.retry_gen += 1;
            i.retry_wait = None;
            i.failures = 0;
        });
    }

    // ---------------------------------------------------------------- transfers (the window's Transfers page)

    /// The server's id of a synced item ("" = the sync folder itself); None when it is not synced (yet).
    pub fn node_id(&self, rel: &str) -> Option<i64> {
        if rel.is_empty() {
            return Some(self.root_id);
        }
        self.with(|i| i.state.base.get(rel).and_then(|e| e.id))
    }

    /// What is going up or down now, what waits, what failed and what was done today.
    pub fn transfers(&self, max: usize) -> TransferList {
        self.with(|i| {
            let mut active = vec![];
            let mut waiting = vec![];
            let mut cancelled = vec![];
            let (mut waiting_bytes, mut waiting_count) = (0u64, 0usize);
            for x in i.xfers.values() {
                match x.t.state {
                    TransferState::Active => active.push(x.t.clone()),
                    TransferState::Cancelled => cancelled.push(x.t.clone()),
                    TransferState::Waiting => {
                        waiting_count += 1;
                        waiting_bytes += x.t.size;
                        if waiting.len() < max {
                            waiting.push(x.t.clone());
                        }
                    }
                    _ => {}
                }
            }
            let today = start_of_today();
            let done: Vec<Transfer> = i
                .ended
                .iter()
                .filter(|t| t.state == TransferState::Done && t.ended.unwrap_or(0) >= today)
                .cloned()
                .collect();
            let mut failed = cancelled;
            failed.extend(
                i.ended
                    .iter()
                    .filter(|t| t.state != TransferState::Done && !i.xfers.contains_key(&t.path))
                    .cloned(),
            );
            TransferList {
                active,
                waiting: Group {
                    list: waiting,
                    count: waiting_count,
                    bytes: Some(waiting_bytes),
                },
                failed,
                done: Group {
                    list: done.iter().take(max).cloned().collect(),
                    count: done.len(),
                    bytes: None,
                },
                limit: TRANSFERS,
            }
        })
    }

    /// Stops the upload or download of `p` (one that waits never starts); the file waits until Retry.
    pub fn cancel_transfer(&self, p: &str) -> bool {
        let msg = self.msg("cancelled");
        let r = self.with(|i| {
            let x = i.xfers.get_mut(p)?;
            if x.t.batch == Some(true)
                || !matches!(x.t.state, TransferState::Waiting | TransferState::Active)
            {
                return None;
            }
            let running = x.t.state == TransferState::Active;
            x.t.state = TransferState::Cancelled;
            x.t.error = Some(msg.clone());
            let sig = if running { x.sig.clone() } else { None };
            i.held.insert(p.to_string());
            Some(sig)
        });
        let Some(sig) = r else { return false };
        if let Some(s) = sig {
            s.cancel();
        }
        self.emit(EngineEvent::Transfers);
        true
    }

    /// Tries `p` again (or every failed and cancelled file): it is taken off the list and synced now.
    pub fn retry_transfers(&self, p: Option<&str>) {
        self.with(|i| {
            match p {
                None => i.held.clear(),
                Some(p) => {
                    i.held.remove(p);
                }
            }
            i.ended
                .retain(|t| t.state == TransferState::Done || p.is_some_and(|p| t.path != p));
        });
        self.emit(EngineEvent::Transfers);
        self.schedule(0);
    }

    pub fn clear_completed(&self) {
        self.with(|i| i.ended.retain(|t| t.state != TransferState::Done));
        self.emit(EngineEvent::Transfers);
    }

    fn end_transfer(&self, p: &str, state: TransferState, error: Option<String>) {
        let had = self.with(|i| {
            let Some(x) = i.xfers.shift_remove(p) else {
                return false;
            };
            // Nothing went over the network (the same content was already there): not a transfer.
            if state == TransferState::Done && !x.moved {
                return true;
            }
            let mut out = x.t;
            out.state = state;
            out.ended = Some(now_ms());
            if state == TransferState::Done {
                out.done = out.size;
                out.error = None;
            }
            if error.is_some() {
                out.error = error;
            }
            out.rate = None;
            i.ended.retain(|t| t.path != p);
            i.ended.insert(0, out);
            i.ended.truncate(500);
            true
        });
        if had {
            self.emit(EngineEvent::Transfers);
        }
    }

    /// The bytes of `p`'s transfer so far, from the API (its speed is averaged over half-second steps).
    fn progress(&self, p: &str) -> Option<Progress> {
        if !self.with(|i| i.xfers.contains_key(p)) {
            return None;
        }
        let me = self.me.clone();
        let p = p.to_string();
        Some(Arc::new(move |bytes: u64| {
            let Some(e) = me.upgrade() else { return };
            e.with(|i| {
                let Some(x) = i.xfers.get_mut(&p) else { return };
                x.moved = true;
                let now = now_ms();
                match x.seen {
                    None => x.seen = Some((now, bytes)),
                    Some((t0, b0)) if now - t0 >= 500 => {
                        let r = (bytes as f64 - b0 as f64) * 1000.0 / (now - t0) as f64;
                        x.t.rate = Some(match x.t.rate {
                            None => r,
                            Some(old) => old * 0.6 + r * 0.4,
                        });
                        x.seen = Some((now, bytes));
                    }
                    _ => {}
                }
                x.t.done = bytes;
            });
        }))
    }

    /// Aborts when the engine stops or pauses, or when this one transfer is cancelled.
    fn signal_for(&self, p: &str) -> CancellationToken {
        self.with(|i| {
            i.xfers
                .get(p)
                .and_then(|x| x.sig.clone())
                .unwrap_or_else(|| i.abort.clone())
        })
    }

    // ---------------------------------------------------------------- badges (file manager)

    /// What the file manager shows on `rel` ("/"-separated; "" = the folder itself). None: no badge (ignored names,
    /// excluded folders, items the scan leaves alone).
    pub fn badge(&self, rel: &str) -> Option<Badge> {
        let rules = self.with(|i| i.rules.clone());
        if !rel.is_empty()
            && (is_ignored(name_of(rel))
                || self.is_excluded(rel)
                || rules.covers(rel)
                || (rules.matches(name_of(rel), true).is_some() && self.is_dir_here(rel)))
        {
            return None;
        }
        let key = self.badge_key(rel);
        let unknown = !rel.is_empty() && self.is_unknown(rel);
        self.with(|i| {
            if i.problem_paths.contains(&key) {
                return Some(Badge::Error); // before "left alone": a name the server refuses is both
            }
            if unknown {
                return None;
            }
            if i.busy.contains(&key) || i.busy_below.contains_key(&key) {
                return Some(Badge::Syncing);
            }
            if key.is_empty() {
                return Some(
                    if i.signed_out || matches!(i.status.phase, Phase::Auth | Phase::Error) {
                        Badge::Error
                    } else {
                        Badge::Synced
                    },
                );
            }
            Some(if i.state.base.contains_key(&key) {
                Badge::Synced
            } else {
                Badge::Syncing
            })
        })
    }

    /// Whether `rel` is a folder: as last synced, else as it is on disk.
    fn is_dir_here(&self, rel: &str) -> bool {
        let key = self.badge_key(rel);
        self.with(|i| i.state.base.get(&key).map(|b| b.dir))
            .unwrap_or_else(|| fsx::lstat_opt(&self.full(rel)).is_some_and(|m| m.is_dir))
    }

    /// Counts what the sync state holds.
    pub fn summary(&self, open: &[String]) -> Summary {
        self.with(|i| {
            let mut top: HashMap<String, FolderStats> = HashMap::new();
            let mut sub: HashMap<String, HashMap<String, FolderStats>> =
                open.iter().map(|o| (o.clone(), HashMap::new())).collect();
            let (mut files, mut bytes) = (0u64, 0u64);
            // Where `k` counts: its top-level item, and the item right below each opened folder it is inside.
            let slots = |k: &str| -> Vec<(Option<String>, String, bool)> {
                let mut out = vec![(
                    None,
                    k.split('/').next().unwrap_or("").to_string(),
                    !k.contains('/'),
                )];
                for o in open {
                    if !under(k, o) {
                        continue;
                    }
                    let rest = &k[o.len() + 1..];
                    match rest.find('/') {
                        None => out.push((Some(o.clone()), rest.to_string(), true)),
                        Some(j) => out.push((Some(o.clone()), rest[..j].to_string(), false)),
                    }
                }
                out
            };
            for (k, e) in &i.state.base {
                if !e.dir {
                    files += 1;
                    bytes += e.size;
                }
                for (map, name, own) in slots(k) {
                    let m = match &map {
                        None => &mut top,
                        Some(o) => sub.get_mut(o).unwrap(),
                    };
                    let t = m.entry(name).or_insert(FolderStats {
                        dir: true,
                        ..Default::default()
                    });
                    if own {
                        t.dir = e.dir;
                    } else {
                        t.items += 1;
                    }
                    if !e.dir {
                        t.bytes += e.size;
                    }
                }
            }
            let mut mark = |p: &str, busy: bool| {
                for (map, name, _) in slots(p) {
                    let m = match &map {
                        None => &mut top,
                        Some(o) => sub.get_mut(o).unwrap(),
                    };
                    if let Some(t) = m.get_mut(&name) {
                        if busy {
                            t.busy += 1;
                        } else {
                            t.problems += 1;
                        }
                    }
                }
            };
            for p in &i.busy {
                mark(p, true);
            }
            for p in &i.problems {
                mark(&p.path, false);
            }
            Summary {
                files,
                bytes,
                top,
                sub,
            }
        })
    }

    /// After "Stop syncing" with "Also remove the files" (the engine is stopped): everything exactly as last synced
    /// goes to the Trash; new, edited or unreadable files stay, and so does what the Trash refuses. Returns how many
    /// of each stayed.
    pub async fn remove_local_copies(&self) -> Left {
        let mut left = Left::default();
        let mut stack: Vec<String> = vec![];
        let Ok(names) = read_names(&self.root).await else {
            return left;
        };
        for n in names.into_iter().rev() {
            if !is_ignored(&n) {
                stack.push(n);
            }
        }
        while let Some(rel) = stack.pop() {
            let file = self.full(&rel);
            let Some(st) = fsx::alstat_opt(&file).await else {
                continue;
            };
            if self.local_tree_unchanged(&rel).await {
                if (self.o.trash)(file.clone()).await.is_ok() {
                    continue;
                }
                if !st.is_dir {
                    left.refused += 1;
                    continue;
                }
            }
            if !st.is_dir {
                left.changed += 1;
                continue;
            }
            match read_names(&file).await {
                Ok(names) => {
                    for n in names.into_iter().rev() {
                        if !is_ignored(&n) {
                            stack.push(format!("{rel}/{n}"));
                        }
                    }
                }
                Err(_) => left.changed += 1,
            }
        }
        left
    }

    /// `rel` as the state spells it: the file manager passes the name on disk, which can differ in form or case.
    fn badge_key(&self, rel: &str) -> String {
        let known = |i: &Inner, k: &str| {
            i.state.base.contains_key(k)
                || i.busy.contains(k)
                || i.busy_below.contains_key(k)
                || i.problem_paths.contains(k)
        };
        if rel.is_empty() || self.with(|i| known(i, rel)) {
            return rel.to_string();
        }
        let nfc: String = rel.nfc().collect();
        if self.with(|i| known(i, &nfc)) {
            return nfc;
        }
        if !self.with(|i| i.case_insensitive) {
            return rel.to_string();
        }
        let need = self.with(|i| i.badge_fold.as_ref().is_none_or(|(p, _)| *p != i.passes));
        if need {
            let keys: Vec<String> = self.with(|i| i.state.base.keys().cloned().collect());
            let map: HashMap<String, String> =
                keys.into_iter().map(|k| (self.fold_path(&k), k)).collect();
            self.with(|i| i.badge_fold = Some((i.passes, map)));
        }
        let f = self.fold_path(rel);
        self.with(|i| i.badge_fold.as_ref().and_then(|(_, m)| m.get(&f).cloned()))
            .unwrap_or_else(|| rel.to_string())
    }

    /// `batch`: collect the changed paths there instead of announcing them.
    fn set_busy(&self, p: &str, on: bool, batch: Option<&mut HashSet<String>>) {
        let changed = self.with(|i| {
            if on == i.busy.contains(p) {
                return None;
            }
            if on {
                i.busy.insert(p.to_string());
            } else {
                i.busy.remove(p);
            }
            let mut changed = vec![p.to_string()];
            let mut d = parent_of(p).to_string();
            loop {
                let n = i.busy_below.get(&d).copied().unwrap_or(0) + if on { 1 } else { -1 };
                if n > 0 {
                    i.busy_below.insert(d.clone(), n);
                } else {
                    i.busy_below.remove(&d);
                }
                changed.push(d.clone());
                if d.is_empty() {
                    break;
                }
                d = parent_of(&d).to_string();
            }
            Some(changed)
        });
        let Some(changed) = changed else { return };
        match batch {
            Some(b) => b.extend(changed),
            None => self.emit(EngineEvent::Badges(Some(changed))),
        }
    }

    fn clear_busy(&self) {
        let changed = self.with(|i| {
            if i.busy.is_empty() {
                return None;
            }
            let mut c: Vec<String> = i.busy.drain().collect();
            c.extend(i.busy_below.drain().map(|(k, _)| k));
            Some(c)
        });
        if let Some(c) = changed {
            self.emit(EngineEvent::Badges(Some(c)));
        }
    }

    /// After a pass: the items with problems (and their folders) show it; those fixed since show their state again.
    fn problem_badges(&self) {
        let changed = self.with(|i| {
            let mut next = HashSet::new();
            for pr in &i.problems {
                next.insert(pr.path.clone());
                add_ancestors(&mut next, &pr.path);
                next.insert(String::new());
            }
            let mut changed: Vec<String> = next
                .iter()
                .filter(|p| !i.problem_paths.contains(*p))
                .cloned()
                .collect();
            changed.extend(
                i.problem_paths
                    .iter()
                    .filter(|p| !next.contains(*p))
                    .cloned(),
            );
            i.problem_paths = next;
            changed
        });
        if !changed.is_empty() {
            self.emit(EngineEvent::Badges(Some(changed)));
        }
    }

    /// `phase`: the phase this update sets, if any. Paused while a cycle runs: what is still winding down must not
    /// put "Syncing 0 of N" back.
    fn set_status(&self, phase: Option<Phase>, f: impl FnOnce(&mut Status)) {
        let s = self.with(|i| {
            if i.paused && i.status.phase == Phase::Paused && phase != Some(Phase::Paused) {
                return None;
            }
            if let Some(ph) = phase {
                i.status.phase = ph;
            }
            f(&mut i.status);
            Some(i.status.clone())
        });
        if let Some(s) = s {
            self.emit(EngineEvent::Status(s));
        }
    }

    fn log(
        &self,
        p: &str,
        kind: &str,
        size: Option<u64>,
        from: Option<String>,
        copy: Option<String>,
    ) {
        let a = Activity {
            time: now_ms(),
            path: p.to_string(),
            kind: kind.to_string(),
            size,
            from,
            copy,
        };
        self.with(|i| {
            i.activity.insert(0, a.clone());
            i.activity.truncate(100);
        });
        self.emit(EngineEvent::Activity(a));
    }

    /// One line per path: a file that fails in several rounds of one pass (a locked file) showed up several times.
    fn problem(&self, p: &str, message: impl Into<String>) {
        let m = message.into();
        // A new problem shows in the file manager at once (the item, its folders and the sync folder), not only when
        // the pass ends: a pass can take minutes. Problems fixed since still clear at the end (`problem_badges`).
        let shown = self.with(|i| {
            match i.problems.iter_mut().find(|x| x.path == p) {
                Some(x) => x.message = m,
                None => i.problems.push(Problem {
                    path: p.to_string(),
                    message: m,
                }),
            }
            let mut these = HashSet::new();
            these.insert(p.to_string());
            add_ancestors(&mut these, p);
            these.insert(String::new());
            let new: Vec<String> = these
                .into_iter()
                .filter(|x| !i.problem_paths.contains(x))
                .collect();
            i.problem_paths.extend(new.iter().cloned());
            new
        });
        if !shown.is_empty() {
            self.emit(EngineEvent::Badges(Some(shown)));
        }
    }

    fn msg(&self, k: &str) -> String {
        self.o.messages.get(k).cloned().unwrap_or_else(|| {
            MESSAGES
                .iter()
                .find(|(key, _)| *key == k)
                .map(|(_, v)| v.to_string())
                .unwrap_or_default()
        })
    }

    async fn save(&self, force: bool) -> Result<()> {
        let st = self.with(|i| {
            if i.stopped || !i.state_dirty {
                return None; // stopped: a replacement engine owns the state file now
            }
            if !force && now_ms() - i.last_save < SAVE_EVERY {
                return None;
            }
            flush_forget(i);
            i.state_dirty = false;
            i.last_save = now_ms();
            Some(i.state.clone())
        });
        let Some(st) = st else { return Ok(()) };
        if let Err(e) = (self.o.save_state)(st).await {
            self.with(|i| i.state_dirty = true);
            return Err(e);
        }
        Ok(())
    }

    // ------------------------------------------------------------ base changes (all of them mark the state dirty)

    fn set_base(&self, p: &str, e: Entry) {
        self.with(|i| {
            i.state.base.insert(p.to_string(), e);
            i.state_dirty = true;
        });
    }

    /// Renames base entries `from` (and below) to `to`.
    fn rebase(&self, from: &str, to: &str) {
        let file = self.with(|i| {
            i.state_dirty = true;
            let base = &mut i.state.base;
            if let Some(e) = base.get(from)
                && !e.dir
            {
                let e = base.remove(from).unwrap();
                base.insert(to.to_string(), e);
                return true;
            }
            let keys: Vec<String> = base
                .keys()
                .filter(|k| k.as_str() == from || under(k, from))
                .cloned()
                .collect();
            for k in keys {
                let v = base.remove(&k).unwrap();
                base.insert(format!("{to}{}", &k[from.len()..]), v);
            }
            false
        });
        if file {
            let mut c = vec![from.to_string(), to.to_string()];
            c.extend(ancestors_of(to));
            self.emit(EngineEvent::Badges(Some(c))); // the file manager asked for the new name before it was synced
        } else {
            self.emit(EngineEvent::Badges(None)); // a folder: everything below it has a new path
        }
    }

    /// Removes `p` from base; the entries below a folder go in one pass over base later (flush_forget).
    fn forget(&self, p: &str) {
        self.with(|i| forget_in(i, p));
    }

    // ------------------------------------------------------------ selective sync

    /// Excluded as of the start of this cycle: the server walk and the local scan must agree.
    pub fn is_excluded(&self, p: &str) -> bool {
        let ex = self.with(|i| {
            i.cycle_excluded
                .clone()
                .unwrap_or_else(|| i.excluded.clone())
        });
        ex.iter().any(|e| p == e || under(p, e))
    }

    /// The server folder `id`, now at `p`, is an excluded folder that was renamed or moved on the server: the list
    /// follows it (saved by the app, event `Excluded`), and it stays out of sync. True when that was the case.
    fn excluded_moved(&self, id: i64, p: &str) -> bool {
        let list = self.with(|i| {
            let old = i.excluded_ids.get(&id)?.clone();
            if old == p {
                return None;
            }
            let list: Vec<String> = i
                .excluded
                .iter()
                .map(|e| {
                    if *e == old {
                        p.to_string()
                    } else if under(e, &old) {
                        format!("{p}{}", &e[old.len()..])
                    } else {
                        e.clone()
                    }
                })
                .collect();
            i.excluded = Arc::new(list.clone());
            i.cycle_excluded = Some(i.excluded.clone());
            i.excluded_ids.insert(id, p.to_string());
            Some(list)
        });
        match list {
            Some(list) => {
                self.emit(EngineEvent::Excluded(list));
                true
            }
            None => false,
        }
    }

    /// Excluded since this cycle started: left alone until the next one.
    fn excluded_meanwhile(&self, p: &str) -> bool {
        self.with(|i| match &i.cycle_excluded {
            Some(c) if !Arc::ptr_eq(c, &i.excluded) => {
                i.excluded.iter().any(|e| p == e || under(p, e))
            }
            _ => false,
        })
    }

    /// Changes which folders are synced. Newly excluded folders are removed from this computer (to the trash) at the
    /// start of the next cycle; a folder holding changes not on the server yet is left where it is (event `Kept`).
    pub fn set_excluded(&self, list: Vec<String>) {
        self.with(|i| {
            let added: Vec<String> = list
                .iter()
                .filter(|e| !i.excluded.contains(e))
                .cloned()
                .collect();
            let mut pending: Vec<String> = i
                .pending_remove
                .iter()
                .filter(|e| list.contains(e))
                .cloned()
                .collect();
            pending.extend(added);
            i.pending_remove = pending;
            i.excluded = Arc::new(list);
            i.full_scan = true; // folders that are synced again must be read
        });
        self.schedule(0);
    }

    /// New ignore rules. Items they now leave out are simply no longer synced (forgotten, never deleted on either
    /// side); items they no longer leave out are compared like a first sync. Everything is read again.
    pub fn set_ignore(&self, list: Vec<String>) {
        self.with(|i| {
            i.rules = Arc::new(Rules::new(&list));
            i.full_scan = true;
        });
        self.schedule(0);
    }

    /// Left out by the ignore rules in force for this cycle.
    fn ruled(&self, name: &str, dir: bool) -> bool {
        self.with(|i| i.cycle_rules.clone().unwrap_or_else(|| i.rules.clone()))
            .matches(name, dir)
            .is_some()
    }

    /// Folders turned off leave this computer. One the trash refuses stays where it is, is listed as a problem and
    /// stays pending: the next cycle tries again.
    async fn remove_excluded(&self) {
        let pending = self.with(|i| std::mem::take(&mut i.pending_remove));
        let mut refused = vec![];
        for e in pending {
            let skip = self.with(|i| {
                !i.excluded.contains(&e) || !i.state.base.keys().any(|k| *k == e || under(k, &e))
            });
            if skip {
                continue;
            }
            if fsx::alstat_opt(&self.full(&e)).await.is_none() {
                // gone already
            } else if self.local_tree_unchanged(&e).await {
                let w = self.begin_write(&[&e]);
                let gone = (self.o.trash)(self.full(&e)).await.is_ok();
                self.end_write(w).await;
                if !gone {
                    self.problem(&e, self.msg("offNotTrashed"));
                    refused.push(e);
                    continue;
                }
            } else {
                self.emit(EngineEvent::Kept(e.clone()));
            }
            self.forget(&e);
            self.with(|i| i.base_index = None);
        }
        self.with(|i| {
            for e in refused {
                if i.excluded.contains(&e) && !i.pending_remove.contains(&e) {
                    i.pending_remove.push(e);
                }
            }
        });
    }

    /// True when everything at `rel` on this computer is exactly what was last synced (matched by inode): removing it
    /// then loses nothing that is not on the server.
    async fn local_tree_unchanged(&self, rel: &str) -> bool {
        self.local_tree_matches(rel, None).await
    }

    /// `local_tree_unchanged`, except that with `ruled` the items the ignore rules leave out (never synced, so never
    /// in the base) are listed there instead of counting as changes.
    async fn local_tree_matches(&self, rel: &str, mut ruled: Option<&mut Vec<PathBuf>>) -> bool {
        let rules = self.with(|i| i.cycle_rules.clone().unwrap_or_else(|| i.rules.clone()));
        if rules.is_empty() {
            ruled = None; // nothing to look for: no extra lstat per item
        }
        let index = self.with(|i| i.base_index.clone());
        let index = match index {
            Some(x) => x,
            None => {
                // filesystems without stable inode numbers (some network and FAT disks) are matched by path
                let entries: Vec<(String, Option<u64>)> = self.with(|i| {
                    i.state
                        .base
                        .iter()
                        .map(|(k, b)| (k.clone(), b.ino))
                        .collect()
                });
                let mut by_ino = HashMap::new();
                let mut by_path = HashMap::new();
                for (k, ino) in entries {
                    if let Some(n) = ino.filter(|n| *n != 0) {
                        by_ino.insert(n, k.clone());
                    }
                    by_path.insert(self.fold_path(&k), k);
                }
                let x = Arc::new((by_ino, by_path));
                self.with(|i| i.base_index = Some(x.clone()));
                x
            }
        };
        let mut stack: Vec<(PathBuf, String)> = vec![(self.full(rel), rel.to_string())];
        while let Some((file, key)) = stack.pop() {
            let Some(st) = fsx::alstat_opt(&file).await else {
                continue;
            }; // already gone
            if !st.is_file && !st.is_dir {
                return false;
            }
            let inside = |k: Option<&String>| -> Option<Entry> {
                let k = k?;
                if k != rel && !under(k, rel) {
                    return None;
                }
                self.with(|i| i.state.base.get(k).cloned())
            };
            let b =
                inside(index.0.get(&st.ino)).or_else(|| inside(index.1.get(&self.fold_path(&key))));
            let Some(b) = b else { return false };
            if b.dir != st.is_dir {
                return false;
            }
            if !b.dir {
                if !(b.size == st.size && b.mtime == st.mtime) {
                    return false;
                }
                continue;
            }
            let Ok(names) = read_names(&file).await else {
                return false;
            };
            for n in names {
                if is_ignored(&n) {
                    continue;
                }
                if let Some(list) = ruled.as_deref_mut() {
                    let dir = fsx::alstat_opt(&file.join(&n))
                        .await
                        .is_some_and(|m| m.is_dir);
                    if rules.matches(&n, dir).is_some() {
                        list.push(file.join(&n));
                        continue;
                    }
                }
                stack.push((file.join(&n), format!("{key}/{n}")));
            }
        }
        true
    }

    /// For a server folder `p` about to be deleted as a whole: the ids to trash instead, when it holds items this
    /// computer does not sync (excluded subfolders, items the ignore rules leave out). Those are never deleted: only
    /// the synced items around them go and the folders on the way stay. None: nothing held, trash the folder itself.
    fn server_trash_around(&self, p: &str) -> Option<Vec<i64>> {
        let (excluded, rules) = self.with(|i| {
            (
                i.cycle_excluded
                    .clone()
                    .unwrap_or_else(|| i.excluded.clone()),
                i.cycle_rules.clone().unwrap_or_else(|| i.rules.clone()),
            )
        });
        let held_here = |q: &str, c: &Child| {
            excluded.iter().any(|e| q == e || under(q, e))
                || rules.matches(&c.name, c.is_dir).is_some()
        };
        self.with(|i| {
            let folders = &i.state.folders;
            folders.get(p)?;
            // first every held item under p, then the ids around them
            let mut held = vec![];
            let mut stack = vec![p.to_string()];
            while let Some(d) = stack.pop() {
                for c in folders
                    .get(&d)
                    .map(|f| f.children.as_slice())
                    .unwrap_or(&[])
                {
                    let q = join(&d, &c.name);
                    if held_here(&q, c) {
                        held.push(q);
                    } else if c.is_dir {
                        stack.push(q);
                    }
                }
            }
            if held.is_empty() {
                return None;
            }
            let mut ids = vec![];
            let mut stack = vec![p.to_string()];
            while let Some(d) = stack.pop() {
                for c in folders
                    .get(&d)
                    .map(|f| f.children.as_slice())
                    .unwrap_or(&[])
                {
                    let q = join(&d, &c.name);
                    if held.contains(&q) {
                        continue;
                    }
                    if c.is_dir && held.iter().any(|h| under(h, &q)) {
                        stack.push(q);
                    } else {
                        ids.push(c.id);
                    }
                }
            }
            Some(ids)
        })
    }

    /// Trashes everything under `dir` except `keep` and the folders on the way to them. False: the trash refused some.
    async fn trash_around(&self, dir: &Path, keep: &[PathBuf]) -> Result<bool> {
        let mut all = true;
        let mut stack = vec![dir.to_path_buf()];
        while let Some(d) = stack.pop() {
            for n in read_names(&d).await? {
                let f = d.join(&n);
                if keep.contains(&f) {
                    continue;
                }
                if keep.iter().any(|k| k.starts_with(&f)) {
                    stack.push(f);
                    continue;
                }
                all &= (self.o.trash)(f).await.is_ok();
            }
        }
        Ok(all)
    }

    /// `p`, deleted on the server, could not be moved to the trash: it stays, and stays in the base, so it is not
    /// taken for a new item and uploaded; the next pass tries again.
    fn refused_by_trash(&self, p: &str) -> Error {
        self.with(|i| i.not_trashed.insert(p.to_string()));
        Error::Other(self.msg("notTrashed"))
    }

    // ------------------------------------------------------------ one cycle

    pub fn full(&self, p: &str) -> PathBuf {
        let mut f = self.root.clone();
        if !p.is_empty() {
            for part in p.split('/') {
                f.push(part);
            }
        }
        f
    }

    /// One pass; true when it moved things around and the trees should be read again.
    pub async fn cycle(&self) -> Result<bool> {
        if self.with(|i| {
            i.cycles += 1;
            i.paused || i.stopped
        }) {
            return Ok(false);
        }
        let r = self.cycle_inner().await;
        self.with(|i| {
            i.cycle_excluded = None;
            i.cycle_rules = None;
        });
        r
    }

    async fn cycle_inner(&self) -> Result<bool> {
        let root_stat = fsx::alstat_opt(&self.root).await;
        if !root_stat.is_some_and(|s| s.is_dir) {
            return Err(Error::Sync {
                code: "missing-folder",
                message: format!("Folder not found: {}", self.root.display()),
            });
        }
        self.set_status(Some(Phase::Syncing), |s| {
            s.done = 0;
            s.total = 0;
            s.current = None;
        });
        self.with(|i| {
            i.unknown.clear();
            i.root_real = None;
            i.base_index = None;
            i.dir_names.clear();
            i.cycle_excluded = Some(i.excluded.clone()); // set_excluded replaces the list, so this one stays as it is
            let ids: HashMap<i64, String> = i
                .excluded
                .iter()
                .filter_map(|e| {
                    let listing = i.state.folders.get(parent_of(e))?;
                    let c = listing
                        .children
                        .iter()
                        .find(|c| c.is_dir && c.name == name_of(e))?;
                    Some((c.id, e.clone()))
                })
                .collect();
            i.excluded_ids = ids;
            i.cycle_rules = Some(i.rules.clone());
            let now = now_ms();
            i.self_writes.retain(|_, w| w.busy > 0 || w.until >= now);
        });
        self.probe_fs().await;
        self.remove_excluded().await;
        self.with(flush_forget);
        let remote = self.scan_remote().await?;
        let full = self.with(|i| {
            let full = i.full_scan || !i.watching;
            i.full_scan = false; // a request arriving during the scan is for the next one
            full
        });
        let local = self.scan_local(full).await?;
        let hook = self.hooks.lock().unwrap().after_scan.clone();
        if let Some(h) = hook {
            h().await;
        }
        self.sync_dir_watchers();
        // Paused (or stopped) while the folders were read: nothing is renamed, deleted or asked any more.
        if self.with(|i| i.paused || i.stopped) {
            return Ok(false);
        }
        let remote = Mutex::new(remote);
        if self.apply_moves(&local, &remote).await? {
            self.save(true).await?;
            return Ok(true);
        }
        let again = self.reconcile(&local, &remote).await?;
        self.note_spellings(&local);
        self.save(true).await?;
        Ok(again)
    }

    /// Finds out whether the sync folder's filesystem treats names that differ in case or in Unicode form as the
    /// same name. Probed with a temp file; if that is not possible the platform's usual filesystem is assumed.
    async fn probe_fs(&self) {
        if self.with(|i| i.fold.is_some()) {
            return;
        }
        let usual = Fold {
            case_fold: self.platform == "darwin" || self.platform == "win32",
            norm_fold: self.platform == "darwin",
        };
        if self.o.platform.is_some() {
            self.with(|i| {
                i.fold = Some(usual);
                i.case_insensitive = usual.case_fold || usual.norm_fold;
            });
            return;
        }
        let mut id = [0u8; 4];
        rand::Rng::fill_bytes(&mut rand::rng(), &mut id);
        let id = hex::encode(id);
        let root = self.root.clone();
        let fold = tokio::task::spawn_blocking(move || {
            let probe = root.join(format!(".cloudy-tmp-{id}-\u{e9}"));
            let r = (|| -> std::io::Result<Fold> {
                std::fs::write(&probe, b"")?;
                let exists = |n: String| std::fs::symlink_metadata(root.join(n)).is_ok();
                Ok(Fold {
                    case_fold: exists(format!(".CLOUDY-TMP-{}-\u{c9}", id.to_uppercase())),
                    norm_fold: exists(format!(".cloudy-tmp-{id}-e\u{301}")),
                })
            })();
            let _ = std::fs::remove_file(&probe);
            r.ok()
        })
        .await
        .ok()
        .flatten()
        .unwrap_or(usual);
        self.with(|i| {
            i.fold = Some(fold);
            i.case_insensitive = fold.case_fold || fold.norm_fold;
        });
    }

    /// A name as the filesystem compares it.
    fn folded(&self, name: &str) -> String {
        let (fold, ci) = self.with(|i| (i.fold, i.case_insensitive));
        folded_with(fold, ci, &self.platform, name)
    }

    fn fold_path(&self, p: &str) -> String {
        let (fold, ci) = self.with(|i| (i.fold, i.case_insensitive));
        if ci {
            folded_with(fold, ci, &self.platform, p)
        } else {
            p.to_string()
        }
    }

    /// Unknown paths are compared the way the filesystem compares names.
    fn is_unknown(&self, p: &str) -> bool {
        if self.with(|i| i.unknown.is_empty()) {
            return false;
        }
        let f = self.fold_path(p);
        self.with(|i| i.unknown.contains(&f) || ancestor_in(&i.unknown, &f))
    }

    fn mark_unknown(&self, p: &str) {
        let f = self.fold_path(p);
        self.with(|i| i.unknown.insert(f));
    }

    fn check_name(&self, name: &str) -> Option<String> {
        // Never let a name (local or from the server) escape the sync folder or break a path.
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', '\0']) {
            return Some(self.msg("badName"));
        }
        if name != js_trim(name) {
            return Some(self.msg("spaces"));
        }
        if self.platform == "win32" && WINDOWS_BAD.is_match(name) {
            return Some(self.msg("windowsName"));
        }
        None
    }

    async fn scan_remote(&self) -> Result<HashMap<String, Remote>> {
        let old = self.with(|i| {
            i.remote_names.clear();
            std::mem::take(&mut i.state.folders)
        });
        let r = self.scan_remote_inner(&old).await;
        match r {
            Ok((remote, folders, fetched)) => {
                self.with(|i| {
                    if fetched || folders.len() != old.len() {
                        i.state_dirty = true;
                    }
                    i.state.folders = folders;
                });
                Ok(remote)
            }
            Err(e) => {
                self.with(|i| i.state.folders = old);
                Err(e)
            }
        }
    }

    async fn scan_remote_inner(
        &self,
        old: &HashMap<String, Folder>,
    ) -> Result<(HashMap<String, Remote>, HashMap<String, Folder>, bool)> {
        let root = match self.api.node(self.root_id).await {
            Ok(r) => r,
            Err(e) if e.status() == Some(404) => {
                return Err(Error::Sync {
                    code: "remote-missing",
                    message: "The server folder no longer exists".into(),
                });
            }
            Err(e) => return Err(e),
        };
        let strip = |c: &crate::api::RemoteNode| Child {
            id: c.id,
            name: c.name.clone(),
            is_dir: c.is_dir,
            size: c.size,
            etag: c.etag.clone(),
            mtime: c.mtime.clone(),
            sha256: c.sha256.clone().filter(|s| !s.is_empty()),
        };
        let fetched = AtomicBool::new(old.get("").is_none_or(|f| f.etag != root.node.etag));
        let remote = Mutex::new(HashMap::new());
        let folders = Mutex::new(HashMap::new());
        let ci = self.with(|i| i.case_insensitive);
        type Job = (String, i64, String, Option<Vec<Child>>);
        let first: Job = (
            String::new(),
            self.root_id,
            root.node.etag.clone(),
            Some(
                root.children
                    .unwrap_or_default()
                    .iter()
                    .map(strip)
                    .collect(),
            ),
        );
        drain(vec![first], REQUESTS, |(rel, id, etag, prefetched): Job| {
            let (remote, folders, fetched) = (&remote, &folders, &fetched);
            async move {
                let children: Vec<Child> = match prefetched {
                    Some(c) => c,
                    None => match old.get(&rel) {
                        Some(cached) if cached.id == id && cached.etag == etag => {
                            cached.children.clone()
                        }
                        _ => match self.api.node(id).await {
                            Ok(l) => {
                                fetched.store(true, Ordering::Relaxed);
                                l.children.unwrap_or_default().iter().map(strip).collect()
                            }
                            // Removed or hidden while walking: its contents are unknown this cycle (not "deleted").
                            Err(e) if matches!(e.status(), Some(404 | 403)) => {
                                self.mark_unknown(&rel);
                                return Ok(vec![]);
                            }
                            Err(e) => return Err(e),
                        },
                    },
                };
                let mut seen: HashMap<String, String> = HashMap::new();
                let mut push = vec![];
                for c in &children {
                    let p = join(&rel, &c.name);
                    if c.is_dir && !self.is_excluded(&p) && self.excluded_moved(c.id, &p) {
                        continue;
                    }
                    if is_ignored(&c.name) || self.is_excluded(&p) || self.ruled(&c.name, c.is_dir)
                    {
                        continue;
                    }
                    if let Some(bad) = self.check_name(&c.name) {
                        self.problem(&p, bad);
                        self.mark_unknown(&p);
                        continue;
                    }
                    if ci {
                        // Two server names that are one name here (case, or "é" composed and decomposed on APFS).
                        let k = self.folded(&c.name);
                        if seen.contains_key(&k) {
                            self.problem(&p, self.msg("case"));
                            self.mark_unknown(&p);
                            continue;
                        }
                        seen.insert(k, c.name.clone());
                    }
                    let r = Remote {
                        dir: c.is_dir,
                        id: c.id,
                        etag: c.etag.clone(),
                        size: c.size,
                        mtime: c.mtime.clone(),
                        sha256: c.sha256.clone(),
                    };
                    remote.lock().unwrap().insert(p.clone(), r);
                    if c.is_dir {
                        push.push((p, c.id, c.etag.clone(), None));
                    }
                }
                folders
                    .lock()
                    .unwrap()
                    .insert(rel.clone(), Folder { id, etag, children });
                if ci {
                    self.with(|i| i.remote_names.insert(rel, seen));
                }
                Ok(push)
            }
        })
        .await?;
        Ok((
            remote.into_inner().unwrap(),
            folders.into_inner().unwrap(),
            fetched.load(Ordering::Relaxed),
        ))
    }

    /// Reads the local folder. On filesystems that fold case or Unicode form, a local name that is the same name as
    /// the server's is keyed by the server's spelling, so both sides line up as one item. Exceptions, so renames
    /// still work: base knows this item under its local spelling (the server renamed it), or base knows it under
    /// the server spelling and its local spelling then was not this one (the user renamed it here, case only).
    ///
    /// `full` false: folders whose listing is cached and that were not reported changed are not read again.
    pub async fn scan_local(&self, full: bool) -> Result<HashMap<String, Local>> {
        let (dirty, old, rules, ci) = self.with(|i| {
            (
                std::mem::take(&mut i.dirty_dirs),
                std::mem::take(&mut i.dir_cache),
                i.cycle_rules.clone().unwrap_or_else(|| i.rules.clone()),
                i.case_insensitive,
            )
        });
        let r = self.scan_local_inner(full, &dirty, &old, &rules, ci).await;
        match r {
            Ok((local, cache, stats, hits)) => {
                self.with(|i| {
                    i.dir_cache = cache;
                    i.last_scan = stats;
                    if let Some(h) = hits {
                        i.ignored_here = h;
                    }
                });
                Ok(local)
            }
            Err(e) => {
                self.with(|i| {
                    i.dirty_dirs.extend(dirty);
                    i.full_scan = true;
                    // the old listings stay usable for the next (full) scan's comparison
                    if i.dir_cache.is_empty() {
                        i.dir_cache = old;
                    }
                });
                Err(e)
            }
        }
    }

    #[allow(clippy::type_complexity)]
    async fn scan_local_inner(
        &self,
        full: bool,
        dirty: &HashSet<String>,
        old: &HashMap<String, Arc<Listing>>,
        rules: &Arc<Rules>,
        ci: bool,
    ) -> Result<(
        HashMap<String, Local>,
        HashMap<String, Arc<Listing>>,
        LastScan,
        Option<HashMap<String, (u64, u64)>>,
    )> {
        let local = Mutex::new(HashMap::new());
        let cache = Mutex::new(HashMap::new());
        let hits: Option<Mutex<HashMap<String, (u64, u64)>>> =
            full.then(|| Mutex::new(HashMap::new()));
        let stats = Mutex::new(LastScan {
            full,
            read: 0,
            dirs: 0,
        });
        let root_ino = fsx::alstat(&self.root).await?.ino;
        type Job = (PathBuf, String, String, u64);
        drain(
            vec![(self.root.clone(), String::new(), String::new(), root_ino)],
            SCAN_DIRS,
            |(dir, rel, disk_rel, ino): Job| {
                let (local, cache, hits, stats) = (&local, &cache, &hits, &stats);
                async move {
                    let ck = self.fold_path(&disk_rel);
                    let mut listing = if full || dirty.contains(&ck) {
                        None
                    } else {
                        old.get(&ck).cloned()
                    };
                    // Same path but another folder (spelled differently, or swapped/recreated): read it.
                    if listing
                        .as_ref()
                        .is_none_or(|l| l.full != dir || l.ino != ino)
                    {
                        stats.lock().unwrap().read += 1;
                        // Linux: watch before reading, so nothing written in between is missed.
                        if self.per_folder_watch() && self.with(|i| i.watching) {
                            self.watch_dir(&dir, ino);
                        }
                        match read_listing(dir.clone(), ino, rules.clone()).await {
                            Ok((l, h)) => {
                                if let Some(hits) = hits {
                                    let mut hm = hits.lock().unwrap();
                                    for (rule, (items, dirs)) in h {
                                        let e = hm.entry(rule).or_insert((0, 0));
                                        e.0 += items;
                                        e.1 += dirs;
                                    }
                                }
                                listing = Some(Arc::new(l));
                            }
                            Err(e) => {
                                if rel.is_empty() {
                                    return Err(Error::from(e));
                                }
                                self.problem(&rel, e.to_string());
                                self.mark_unknown(&rel); // unreadable, not empty: nothing below it may be deleted
                                return Ok(vec![]);
                            }
                        }
                    }
                    let listing = listing.unwrap();
                    cache.lock().unwrap().insert(ck, listing.clone());
                    stats.lock().unwrap().dirs += 1;
                    let mut seen: HashSet<String> = HashSet::new();
                    let server_names = if ci {
                        self.with(|i| i.remote_names.get(&rel).cloned())
                    } else {
                        None
                    };
                    let mut push = vec![];
                    for (name, st) in listing.names.iter().zip(listing.stats.iter()) {
                        let ino = match st {
                            Stat::Item(l) => Some(l.ino),
                            _ => None,
                        };
                        let mut key = name.clone();
                        if ci {
                            let f = self.folded(name);
                            let own = join(&rel, name);
                            if seen.contains(&f) {
                                self.problem(&own, self.msg("case"));
                                self.mark_unknown(&own);
                                continue;
                            }
                            seen.insert(f.clone());
                            if let Some(server) = server_names.as_ref().and_then(|m| m.get(&f))
                                && server != name
                            {
                                let sp = join(&rel, server);
                                let (b_local, b_server) = self.with(|i| {
                                    (
                                        i.state.base.get(&own).cloned(),
                                        i.state.base.get(&sp).cloned(),
                                    )
                                });
                                let only_form = name.nfc().collect::<String>()
                                    == server.nfc().collect::<String>();
                                let server_renamed =
                                    ino.is_some() && b_local.as_ref().and_then(|b| b.ino) == ino;
                                let local_renamed = ino.is_some()
                                    && !only_form
                                    && b_server.as_ref().is_some_and(|b| {
                                        b.ino == ino && b.lname.as_deref() != Some(name.as_str())
                                    });
                                if !server_renamed && !local_renamed {
                                    key = server.clone();
                                }
                            }
                        }
                        let p = join(&rel, &key);
                        if self.is_excluded(&p) {
                            continue;
                        }
                        let Stat::Item(st) = st else {
                            self.mark_unknown(&p); // symlinks and special files are left alone
                            continue;
                        };
                        if let Some(bad) = self.check_name(name) {
                            self.problem(&p, bad);
                            self.mark_unknown(&p);
                            continue;
                        }
                        local.lock().unwrap().insert(p.clone(), st.clone());
                        if st.dir {
                            push.push((dir.join(name), p, join(&disk_rel, name), st.ino));
                        }
                    }
                    Ok(push)
                }
            },
        )
        .await?;
        Ok((
            local.into_inner().unwrap(),
            cache.into_inner().unwrap(),
            stats.into_inner().unwrap(),
            hits.map(|h| h.into_inner().unwrap()),
        ))
    }

    /// Linux: keeps one (non-recursive) watch per local folder, in step with the last scan.
    fn sync_dir_watchers(&self) {
        if !self.per_folder_watch() || !self.with(|i| i.watching && !i.stopped) {
            return;
        }
        // A watch whose path now names another folder (renamed, swapped, recreated) is replaced.
        let stale: Vec<PathBuf> = self.with(|i| {
            let cache = &i.dir_cache;
            i.dir_watchers
                .iter()
                .filter(|(full, ino)| {
                    let rel = rel_of(&self.root, full);
                    let key = fold_with_inner(i, &self.platform, &rel);
                    cache
                        .get(&key)
                        .is_none_or(|l| l.full != **full || l.ino != **ino)
                })
                .map(|(f, _)| f.clone())
                .collect()
        });
        for f in stale {
            self.unwatch(&f);
        }
        // Folders read from the cache whose watch was lost: watch them and read them once more.
        let missing: Vec<(PathBuf, u64)> = self.with(|i| {
            i.dir_cache
                .values()
                .filter(|l| !i.dir_watchers.contains_key(&l.full))
                .map(|l| (l.full.clone(), l.ino))
                .collect()
        });
        let mut added = false;
        for (full, ino) in missing {
            if self.watch_dir(&full, ino) {
                let rel = rel_of(&self.root, &full);
                let f = self.fold_path(&rel);
                self.with(|i| i.dirty_dirs.insert(f));
                added = true;
            }
            if !self.with(|i| i.watching) {
                return;
            }
        }
        if added {
            self.schedule(1500);
        }
    }

    fn unwatch(&self, full: &Path) {
        self.with(|i| i.dir_watchers.remove(full));
        if let Some(w) = self.watcher.lock().unwrap().as_mut() {
            let _ = w.unwatch(full);
        }
    }

    /// One folder's watch (Linux), replacing one for another folder at that path. False if the folder is gone; the
    /// inotify or open-files limit stops all watching.
    fn watch_dir(&self, full: &Path, ino: u64) -> bool {
        enum R {
            Same,
            Ok,
            Gone,
            Failed,
        }
        let r = (|| {
            if self.with(|i| i.dir_watchers.get(full) == Some(&ino)) {
                return R::Same;
            }
            let mut guard = self.watcher.lock().unwrap();
            let Some(w) = guard.as_mut() else {
                return R::Gone;
            };
            if self.with(|i| i.dir_watchers.remove(full).is_some()) {
                let _ = w.unwatch(full);
            }
            match w.watch(full, notify::RecursiveMode::NonRecursive) {
                Ok(()) => {
                    self.with(|i| i.dir_watchers.insert(full.to_path_buf(), ino));
                    R::Ok
                }
                Err(e) => match e.kind {
                    notify::ErrorKind::PathNotFound => R::Gone,
                    notify::ErrorKind::Io(ref io)
                        if matches!(
                            io.kind(),
                            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                        ) =>
                    {
                        R::Gone
                    }
                    _ => R::Failed, // ENOSPC, EMFILE…
                },
            }
        })();
        match r {
            R::Same | R::Ok => true,
            R::Gone => false,
            R::Failed => {
                self.watcher_failed();
                false
            }
        }
    }

    /// Records how `p` is spelled on disk in its base entry (`lname`).
    fn spell(&self, p: &str, disk: &str) {
        self.with(|i| {
            let ci = i.case_insensitive;
            let Some(b) = i.state.base.get_mut(p) else {
                return;
            };
            let lname = (ci && disk != name_of(p)).then(|| disk.to_string());
            if b.lname == lname {
                return;
            }
            b.lname = lname;
            i.state_dirty = true;
        });
    }

    /// The name `p` has on disk (on filesystems that fold names it can differ from `p`'s spelling).
    async fn disk_name(&self, p: &str) -> String {
        let want = name_of(p).to_string();
        if !self.with(|i| i.case_insensitive) {
            return want;
        }
        let full = self.full(p);
        let dir = full.parent().map(Path::to_path_buf).unwrap_or_default();
        if !self.with(|i| i.dir_names.contains_key(&dir)) {
            let names = read_names(&dir).await.unwrap_or_default();
            let map: HashMap<String, String> =
                names.into_iter().map(|n| (self.folded(&n), n)).collect();
            self.with(|i| {
                i.dir_names.entry(dir.clone()).or_insert(map);
            });
        }
        let f = self.folded(&want);
        self.with(|i| {
            let names = i.dir_names.get_mut(&dir).unwrap();
            if let Some(found) = names.get(&f) {
                return found.clone();
            }
            names.insert(f, want.clone()); // created by this cycle after the folder was read: spelled as written
            want
        })
    }

    /// Backstop for `spell`: remembers local spellings seen by this cycle's scan, for the items synced.
    fn note_spellings(&self, local: &HashMap<String, Local>) {
        self.with(|i| {
            for (k, l) in local {
                let Some(b) = i.state.base.get_mut(k) else {
                    continue;
                };
                if b.ino != Some(l.ino) {
                    continue;
                }
                let lname = (l.name != name_of(k)).then(|| l.name.clone());
                if b.lname == lname {
                    continue;
                }
                b.lname = lname;
                i.state_dirty = true;
            }
        });
    }

    /// Local writes must land inside the sync folder: a folder on the way that is a symlink or a junction could send
    /// them elsewhere on the computer.
    async fn inside_root(&self, p: &str) -> bool {
        let root_real = match self.with(|i| i.root_real.clone()) {
            Some(r) => r,
            None => match tokio::fs::canonicalize(&self.root).await {
                Ok(r) => {
                    self.with(|i| i.root_real = Some(r.clone()));
                    r
                }
                Err(_) => return false,
            },
        };
        let full = self.full(p);
        let mut dir = full.parent().map(Path::to_path_buf).unwrap_or_default();
        // The nearest folder that exists (create_dir_all creates the rest inside it).
        loop {
            if let Ok(real) = tokio::fs::canonicalize(&dir).await {
                return real == root_real || real.starts_with(&root_real);
            }
            match dir.parent() {
                Some(up) if up != dir => dir = up.to_path_buf(),
                _ => return false,
            }
        }
    }

    fn local_changed(l: &Local, b: Option<&Entry>) -> bool {
        match b {
            None => true,
            Some(b) => {
                l.dir != b.dir || (!l.dir && !same_file((l.size, l.mtime), (b.size, b.mtime)))
            }
        }
    }

    fn remote_changed(r: &Remote, b: Option<&Entry>) -> bool {
        match b {
            None => true,
            Some(b) => {
                r.dir != b.dir || Some(r.id) != b.id || (!r.dir && Some(&r.etag) != b.etag.as_ref())
            }
        }
    }

    /// Server folder id for `rel`, from this cycle's listing only.
    fn remote_id(&self, rel: &str, remote: &Mutex<HashMap<String, Remote>>) -> Option<i64> {
        if rel.is_empty() {
            return Some(self.root_id);
        }
        remote
            .lock()
            .unwrap()
            .get(rel)
            .filter(|r| r.dir)
            .map(|r| r.id)
    }

    /// Server folder for `rel`, creating it (and its parents) when it only exists here.
    fn ensure_remote_dir<'a>(
        &'a self,
        rel: &'a str,
        remote: &'a Mutex<HashMap<String, Remote>>,
        local: &'a HashMap<String, Local>,
    ) -> BoxFut<'a, Result<Option<i64>>> {
        Box::pin(async move {
            if let Some(id) = self.remote_id(rel, remote) {
                return Ok(Some(id));
            }
            let Some(l) = local.get(rel).filter(|l| l.dir) else {
                return Ok(None);
            };
            if remote.lock().unwrap().contains_key(rel) {
                return Ok(None);
            }
            let Some(parent_id) = self
                .ensure_remote_dir(parent_of(rel), remote, local)
                .await?
            else {
                return Ok(None);
            };
            let d = self.mkdir_remote(parent_id, name_of(rel)).await?;
            remote.lock().unwrap().insert(
                rel.to_string(),
                Remote {
                    dir: true,
                    id: d.id,
                    etag: d.etag.clone(),
                    size: 0,
                    mtime: d.mtime.clone(),
                    sha256: None,
                },
            );
            self.set_base(
                rel,
                Entry {
                    dir: true,
                    id: Some(d.id),
                    size: 0,
                    mtime: 0,
                    ino: Some(l.ino),
                    ..Default::default()
                },
            );
            self.spell(rel, &l.name);
            self.log(rel, "folder", None, None, None);
            Ok(Some(d.id))
        })
    }

    async fn mkdir_remote(&self, parent_id: i64, name: &str) -> Result<crate::api::RemoteNode> {
        match self.api.mkdir(parent_id, name).await {
            Ok(n) => Ok(n),
            Err(e) if e.status() == Some(409) => {
                let existing = self
                    .api
                    .node(parent_id)
                    .await?
                    .children
                    .unwrap_or_default()
                    .into_iter()
                    // The server keeps names in NFC; a name typed on a Mac or Linux is often NFD.
                    .find(|c| c.is_dir && c.name.nfc().eq(name.nfc()));
                existing.ok_or(e)
            }
            Err(e) => Err(e),
        }
    }

    /// Detects renames/moves on either side and repeats them on the other one. True if anything moved.
    async fn apply_moves(
        &self,
        local: &HashMap<String, Local>,
        remote: &Mutex<HashMap<String, Remote>>,
    ) -> Result<bool> {
        struct Move {
            from: String,
            to: String,
            remote_side: bool,
        }
        let moves: Vec<Move> = self.with(|i| {
            let base = &i.state.base;
            let remote = remote.lock().unwrap();
            // Built only when something could be a move (most cycles have none).
            let maybe = local
                .keys()
                .any(|p| !base.contains_key(p) && !remote.contains_key(p))
                || remote
                    .keys()
                    .any(|p| !base.contains_key(p) && !local.contains_key(p));
            if !maybe {
                return vec![];
            }
            let mut by_ino: HashMap<u64, String> = HashMap::new();
            let mut by_id: HashMap<i64, String> = HashMap::new();
            for (p, b) in base {
                if let Some(n) = b.ino.filter(|n| *n != 0) {
                    by_ino.insert(n, p.clone());
                }
                if let Some(id) = b.id.filter(|id| *id != 0) {
                    by_id.insert(id, p.clone());
                }
            }
            let mut moves = vec![];
            for (p, l) in local {
                if base.contains_key(p) || remote.contains_key(p) {
                    continue;
                }
                let Some(from) = by_ino.get(&l.ino).cloned() else {
                    continue;
                };
                if local.contains_key(&from) {
                    continue;
                }
                let b = &base[&from];
                let r = remote.get(&from);
                if b.dir != l.dir || (!l.dir && !same_file((l.size, l.mtime), (b.size, b.mtime))) {
                    continue;
                }
                let Some(r) = r else { continue };
                if Some(r.id) != b.id || (!r.dir && Some(&r.etag) != b.etag.as_ref()) {
                    continue;
                }
                moves.push(Move {
                    from,
                    to: p.clone(),
                    remote_side: true,
                });
            }
            for (p, r) in remote.iter() {
                if base.contains_key(p) || local.contains_key(p) {
                    continue;
                }
                let Some(from) = by_id.get(&r.id).cloned() else {
                    continue;
                };
                if remote.contains_key(&from) {
                    continue;
                }
                let b = &base[&from];
                let l = local.get(&from);
                if b.dir != r.dir
                    || (!r.dir && (r.size != b.size || Some(&r.mtime) != b.rmtime.as_ref()))
                {
                    continue; // moved and edited
                }
                let Some(l) = l else { continue };
                if l.dir != b.dir || (!l.dir && !same_file((l.size, l.mtime), (b.size, b.mtime))) {
                    continue;
                }
                moves.push(Move {
                    from,
                    to: p.clone(),
                    remote_side: false,
                });
            }
            moves
        });
        if moves.is_empty() {
            return Ok(false);
        }
        let mut moves = moves;
        // By where they go, so the folder something moves into is there first (as itself, renamed or moved, not made
        // anew); folders before files.
        moves.sort_by_cached_key(|m| {
            let dir = self.with(|i| i.state.base.get(&m.from).is_some_and(|b| b.dir));
            (depth(&m.to), !dir)
        });
        let mut done: HashSet<String> = HashSet::new();
        for m in moves {
            if self.with(|i| i.paused || i.stopped) {
                break; // the rest waits for the next cycle
            }
            if ancestor_in(&done, &m.from) || ancestor_in(&done, &m.to) {
                continue; // moved along with its folder, or going into one that has just moved: the next cycle sees
            }
            if self.is_unknown(&m.from) || self.is_unknown(&m.to) {
                continue;
            }
            let r: Result<bool> = async {
                if m.remote_side {
                    let Some(parent_id) = self
                        .ensure_remote_dir(parent_of(&m.to), remote, local)
                        .await?
                    else {
                        return Ok(false);
                    };
                    let id = self
                        .with(|i| i.state.base.get(&m.from).and_then(|b| b.id))
                        .unwrap_or(0);
                    let moved = self.api.move_node(id, parent_id, name_of(&m.to)).await?;
                    self.rebase(&m.from, &m.to);
                    self.spell(&m.to, name_of(&m.to)); // the server now has the local spelling
                    // This cycle's listing follows, for the moves into this folder that come next.
                    if moved.is_dir {
                        let mut rem = remote.lock().unwrap();
                        let keys: Vec<String> = rem
                            .keys()
                            .filter(|k| **k == m.from || under(k, &m.from))
                            .cloned()
                            .collect();
                        for k in keys {
                            let v = rem.remove(&k).unwrap();
                            rem.insert(format!("{}{}", m.to, &k[m.from.len()..]), v);
                        }
                    }
                    if !moved.is_dir {
                        self.with(|i| {
                            if let Some(b) = i.state.base.get_mut(&m.to) {
                                b.etag = Some(moved.etag.clone());
                                b.rmtime = Some(moved.mtime.clone());
                            }
                        });
                    }
                } else {
                    // Something already at the destination must not be overwritten: reconcile downloads the moved
                    // file and keeps both. The item itself found there is a rename that only changes case or form.
                    let at = fsx::alstat_opt(&self.full(&m.to)).await;
                    if let Some(at) = at
                        && Some(at.ino) != local.get(&m.from).map(|l| l.ino)
                    {
                        return Ok(false);
                    }
                    if !self.inside_root(&m.to).await {
                        self.problem(&m.to, self.msg("outside"));
                        return Ok(false);
                    }
                    let Some(r) = remote.lock().unwrap().get(&m.to).cloned() else {
                        return Ok(false);
                    };
                    let w = self.begin_write(&[&m.from, &m.to]);
                    let res = async {
                        tokio::fs::create_dir_all(self.full(parent_of(&m.to))).await?;
                        tokio::fs::rename(self.full(&m.from), self.full(&m.to)).await
                    }
                    .await;
                    self.end_write(w).await;
                    res?;
                    self.rebase(&m.from, &m.to);
                    self.spell(&m.to, name_of(&m.to)); // renamed here to the server's spelling
                    if !r.dir {
                        self.with(|i| {
                            if let Some(b) = i.state.base.get_mut(&m.to) {
                                b.etag = Some(r.etag.clone());
                                b.rmtime = Some(r.mtime.clone());
                            }
                        });
                    }
                }
                Ok(true)
            }
            .await;
            match r {
                Ok(true) => {
                    done.insert(m.from.clone());
                    self.log(&m.to, "moved", None, Some(m.from.clone()), None);
                }
                Ok(false) => {}
                Err(e) => {
                    if e.status() == Some(401) || e.is_network() {
                        return Err(e);
                    }
                    self.problem(&m.to, e.message());
                }
            }
        }
        Ok(!done.is_empty())
    }

    /// Works out and carries out what each path needs. True if another pass is needed (conflicts renamed).
    async fn reconcile(
        &self,
        local: &HashMap<String, Local>,
        remote: &Mutex<HashMap<String, Remote>>,
    ) -> Result<bool> {
        let mut ops: Vec<(Op, String)> = vec![];
        {
            let (base, unknown, leaving) = self.with(|i| {
                (
                    i.state.base.clone(),
                    i.unknown.clone(),
                    i.pending_remove.clone(),
                )
            });
            let rem = remote.lock().unwrap().clone();
            let mut keys: Vec<&String> =
                base.keys().chain(local.keys()).chain(rem.keys()).collect();
            keys.sort();
            keys.dedup();
            let mut whole_dir: HashSet<String> = HashSet::new(); // folders deleted as a whole: skip what's inside
            // "Is anything inside this folder changed?" is answered from sets built once. Something unreadable inside
            // a folder counts as a change: deleting the folder as a whole would take it along.
            let mut unknown_above: Option<HashSet<String>> = None;
            let mut local_above: Option<HashSet<String>> = None;
            let mut remote_above: Option<HashSet<String>> = None;
            for p in keys {
                if ancestor_in(&whole_dir, p) {
                    continue;
                }
                if self.is_unknown(p) || self.excluded_meanwhile(p) {
                    continue;
                }
                let l = local.get(p);
                let r = rem.get(p);
                let b = base.get(p);
                let unknown_in = |dir: &str, ua: &mut Option<HashSet<String>>| {
                    let set = ua.get_or_insert_with(|| {
                        let mut s = HashSet::new();
                        for u in &unknown {
                            add_ancestors(&mut s, u);
                        }
                        s
                    });
                    set.contains(&self.fold_path(dir))
                };
                match (l, r) {
                    (None, None) => {
                        // (a folder turned off that the trash refused is still here, just not looked at)
                        if b.is_some() && !leaving.iter().any(|e| p == e || under(p, e)) {
                            ops.push((Op::Forget, p.clone()));
                        }
                    }
                    (Some(l), None) => match b {
                        None => {
                            ops.push((if l.dir { Op::MkdirRemote } else { Op::Upload }, p.clone()))
                        }
                        Some(b) if l.dir => {
                            let la = local_above.get_or_insert_with(|| {
                                let mut s = HashSet::new();
                                for (k, l) in local {
                                    if Self::local_changed(l, base.get(k)) {
                                        add_ancestors(&mut s, k);
                                    }
                                }
                                s
                            });
                            let changed = la.contains(p) || unknown_in(p, &mut unknown_above);
                            let _ = b;
                            if changed {
                                ops.push((Op::MkdirRemote, p.clone()));
                            } else {
                                ops.push((Op::DeleteLocal, p.clone()));
                                whole_dir.insert(p.clone());
                            }
                        }
                        Some(b) => ops.push((
                            if Self::local_changed(l, Some(b)) {
                                Op::Upload
                            } else {
                                Op::DeleteLocal
                            },
                            p.clone(),
                        )),
                    },
                    (None, Some(r)) => match b {
                        None => {
                            ops.push((if r.dir { Op::MkdirLocal } else { Op::Download }, p.clone()))
                        }
                        Some(_) if r.dir => {
                            let ra = remote_above.get_or_insert_with(|| {
                                let mut s = HashSet::new();
                                for (k, r) in &rem {
                                    if Self::remote_changed(r, base.get(k)) {
                                        add_ancestors(&mut s, k);
                                    }
                                }
                                s
                            });
                            let changed = ra.contains(p) || unknown_in(p, &mut unknown_above);
                            if changed {
                                ops.push((Op::MkdirLocal, p.clone()));
                            } else {
                                ops.push((Op::DeleteRemote, p.clone()));
                                whole_dir.insert(p.clone());
                            }
                        }
                        Some(b) => ops.push((
                            if Self::remote_changed(r, Some(b)) {
                                Op::Download
                            } else {
                                Op::DeleteRemote
                            },
                            p.clone(),
                        )),
                    },
                    (Some(l), Some(r)) => {
                        if l.dir && r.dir {
                            if b.is_none_or(|b| b.id != Some(r.id) || b.ino != Some(l.ino)) {
                                ops.push((Op::Record, p.clone()));
                            }
                            continue;
                        }
                        if l.dir != r.dir {
                            ops.push((Op::Conflict, p.clone()));
                            whole_dir.insert(p.clone());
                            continue;
                        }
                        let lc = Self::local_changed(l, b);
                        let rc = Self::remote_changed(r, b);
                        if b.is_none() || (lc && rc) {
                            ops.push((
                                if l.size == r.size {
                                    Op::Compare
                                } else {
                                    Op::Conflict
                                },
                                p.clone(),
                            ));
                        } else if lc {
                            ops.push((Op::Upload, p.clone()));
                        } else if rc {
                            ops.push((Op::Download, p.clone()));
                        }
                    }
                }
            }
        }

        if self.with(|i| i.paused || i.stopped) {
            return Ok(false); // paused meanwhile: no question, nothing carried out
        }

        // What the trash refused before and is still to go: its deletion was agreed to already.
        let refused = {
            let mut to_go = HashSet::new();
            for (_, p) in ops.iter().filter(|(o, _)| *o == Op::DeleteLocal) {
                add_ancestors(&mut to_go, p);
                to_go.insert(p.clone());
            }
            self.with(|i| {
                i.not_trashed.retain(|p| to_go.contains(p));
                i.not_trashed.clone()
            })
        };
        let agreed = |o: Op, p: &str| {
            o == Op::DeleteLocal && (refused.contains(p) || ancestor_in(&refused, p))
        };

        // Many deletions at once usually mean something went wrong (a drive not mounted, a folder emptied).
        if ops
            .iter()
            .any(|(o, _)| matches!(o, Op::DeleteLocal | Op::DeleteRemote))
        {
            let (total, files_below, file_at) = self.with(|i| {
                let mut total = 0usize;
                let mut below: HashMap<String, usize> = HashMap::new();
                for (k, e) in &i.state.base {
                    if e.dir {
                        continue;
                    }
                    total += 1;
                    let mut d = parent_of(k);
                    while !d.is_empty() {
                        *below.entry(d.to_string()).or_insert(0) += 1;
                        d = parent_of(d);
                    }
                }
                let files: HashSet<String> = ops
                    .iter()
                    .filter(|(o, p)| {
                        matches!(o, Op::DeleteLocal | Op::DeleteRemote)
                            && i.state.base.get(p).is_some_and(|b| !b.dir)
                    })
                    .map(|(_, p)| p.clone())
                    .collect();
                (total, below, files)
            });
            let files_at = |p: &str| {
                if file_at.contains(p) {
                    1
                } else {
                    files_below.get(p).copied().unwrap_or(0)
                }
            };
            let (local_len, remote_len) = (local.len(), remote.lock().unwrap().len());
            for (where_, op) in [("local", Op::DeleteLocal), ("remote", Op::DeleteRemote)] {
                let files: usize = ops
                    .iter()
                    .filter(|(o, p)| *o == op && !agreed(*o, p))
                    .map(|(_, p)| files_at(p))
                    .sum();
                // Ask for ≥ 100 files that are a tenth of the account or more, for ≥ 1,000 files in any account, for a
                // small account losing every one of its files, and whenever the side the deletions come from is now
                // completely empty.
                let emptied = files > 0
                    && if where_ == "remote" {
                        local_len == 0
                    } else {
                        remote_len == 0
                    };
                let many =
                    files >= MASS_DELETE && (files * 10 >= total || files >= MASS_DELETE_ALWAYS);
                let suspicious = many || (files == total && total >= 10) || emptied;
                if suspicious
                    && let Some(confirm) = &self.o.confirm_deletes
                    && !confirm(files, where_).await
                {
                    {
                        // Keep them: forgetting the base makes the files "new" on the side that still has them.
                        for o in ops.iter_mut().filter(|(o, p)| *o == op && !agreed(*o, p)) {
                            self.forget(&o.1);
                            o.0 = Op::Forget;
                        }
                    }
                }
            }
        }

        if self.with(|i| i.paused || i.stopped) {
            return Ok(false); // paused while the question was open ("keep the files" is remembered)
        }

        let held = self.with(|i| i.held.clone());
        let work: Vec<(Op, String)> = ops
            .iter()
            .filter(|(o, p)| *o != Op::Forget && !(o.is_transfer() && held.contains(p)))
            .cloned()
            .collect();
        for (o, p) in &ops {
            if *o == Op::Forget {
                self.forget(p);
            }
        }
        for (o, p) in &ops {
            if o.is_transfer() && held.contains(p) {
                self.problem(p, self.msg("cancelled"));
            }
        }
        {
            let rem = remote.lock().unwrap();
            self.with(|i| {
                i.xfers.clear();
                for (o, p) in &work {
                    if !o.is_transfer() {
                        continue;
                    }
                    let up = *o == Op::Upload;
                    let size = if up {
                        local.get(p).map(|l| l.size)
                    } else {
                        rem.get(p).map(|r| r.size)
                    }
                    .unwrap_or(0);
                    i.xfers.insert(
                        p.clone(),
                        Xfer {
                            t: Transfer {
                                path: p.clone(),
                                up,
                                size,
                                done: 0,
                                state: TransferState::Waiting,
                                started: None,
                                ended: None,
                                rate: None,
                                error: None,
                                batch: None,
                            },
                            sig: None,
                            seen: None,
                            moved: false,
                        },
                    );
                }
                flush_forget(i);
            });
        }
        self.emit(EngineEvent::Transfers);
        let ctx = RunCtx {
            done: AtomicUsize::new(0),
            again: AtomicBool::new(false),
            fatal: Mutex::new(None),
            server_errors: AtomicU32::new(0),
        };
        let total = work.len();
        self.set_status(Some(Phase::Syncing), |s| {
            s.done = 0;
            s.total = total;
        });
        let mut marked = HashSet::new();
        for (_, p) in &work {
            self.set_busy(p, true, Some(&mut marked)); // also `record`: a folder not in the state yet answered "syncing"
        }
        if !marked.is_empty() {
            self.emit(EngineEvent::Badges(Some(marked.into_iter().collect())));
        }
        let phase = |names: &[Op]| -> Vec<(Op, String)> {
            work.iter()
                .filter(|(o, _)| names.contains(o))
                .cloned()
                .collect()
        };
        // Folders level by level (a folder's parent exists before it), each level in parallel.
        let dirs = phase(&[Op::MkdirRemote, Op::MkdirLocal, Op::Record]);
        let mut levels: std::collections::BTreeMap<usize, Vec<(Op, String)>> =
            std::collections::BTreeMap::new();
        for o in dirs {
            levels.entry(depth(&o.1)).or_default().push(o);
        }
        for (_, level) in levels {
            pool(level, REQUESTS, |o| self.run(&ctx, o, local, remote)).await;
        }
        // Small uploads go many per request where the server takes batches; bigger files, and anything a batch
        // cannot settle, go one by one.
        let transfers = phase(&[Op::Upload, Op::Download, Op::Compare, Op::Conflict]);
        let uploads: Vec<&(Op, String)> =
            transfers.iter().filter(|(o, _)| *o == Op::Upload).collect();
        let abort = self.with(|i| i.abort.clone());
        let limits = if uploads.len() > 1 {
            self.api.batch_limits(Some(&abort)).await.ok().flatten()
        } else {
            None
        };
        enum Unit {
            One((Op, String)),
            Many(Vec<(Op, String)>),
        }
        let mut units: Vec<Unit> = vec![];
        if let Some(limits) = limits {
            let small: Vec<(Op, String)> = uploads
                .iter()
                .filter(|(_, p)| local.get(p).map_or(u64::MAX, |l| l.size) <= limits.bytes)
                .map(|x| (*x).clone())
                .collect();
            let mut batches: Vec<Vec<(Op, String)>> = vec![];
            let mut cur: Vec<(Op, String)> = vec![];
            let mut bytes = 0u64;
            for o in &small {
                let size = local.get(&o.1).map_or(0, |l| l.size);
                if !cur.is_empty()
                    && (cur.len() as u64 >= limits.files || bytes + size > limits.bytes)
                {
                    batches.push(std::mem::take(&mut cur));
                    bytes = 0;
                }
                cur.push(o.clone());
                bytes += size;
            }
            if !cur.is_empty() {
                batches.push(cur);
            }
            self.with(|i| {
                for b in batches.iter().filter(|b| b.len() > 1) {
                    for (_, p) in b {
                        if let Some(x) = i.xfers.get_mut(p) {
                            x.t.batch = Some(true);
                        }
                    }
                }
            });
            let batched: HashSet<String> = small.iter().map(|(_, p)| p.clone()).collect();
            units.extend(batches.into_iter().map(Unit::Many));
            units.extend(
                transfers
                    .into_iter()
                    .filter(|(_, p)| !batched.contains(p))
                    .map(Unit::One),
            );
        } else {
            units.extend(transfers.into_iter().map(Unit::One));
        }
        pool(units, TRANSFERS, |u| async {
            match u {
                Unit::One(o) => self.run(&ctx, o, local, remote).await,
                Unit::Many(ops) => self.run_batch(&ctx, ops, local, remote).await,
            }
        })
        .await;
        pool(phase(&[Op::DeleteRemote]), REQUESTS, |o| {
            self.run(&ctx, o, local, remote)
        })
        .await;
        for o in phase(&[Op::DeleteLocal]) {
            self.run(&ctx, o, local, remote).await; // the system trash is slow and not made for parallel calls
        }
        self.with(flush_forget);
        if let Some(e) = ctx.fatal.lock().unwrap().take() {
            return Err(e);
        }
        Ok(ctx.again.load(Ordering::Relaxed))
    }

    fn halted(&self, ctx: &RunCtx) -> bool {
        self.with(|i| i.paused || i.stopped) || ctx.fatal()
    }

    async fn run(
        &self,
        ctx: &RunCtx,
        (op, p): (Op, String),
        local: &HashMap<String, Local>,
        remote: &Mutex<HashMap<String, Remote>>,
    ) {
        if self.halted(ctx) {
            return;
        }
        let state = self.with(|i| i.xfers.get(&p).map(|x| x.t.state));
        if state == Some(TransferState::Cancelled) {
            // cancelled while it waited
            self.end_transfer(&p, TransferState::Cancelled, None);
            self.problem(&p, self.msg("cancelled"));
            self.set_busy(&p, false, None);
            let d = ctx.done.fetch_add(1, Ordering::Relaxed) + 1;
            self.set_status(None, |s| s.done = d);
            return;
        }
        if state.is_some() {
            self.with(|i| {
                let abort = i.abort.clone();
                if let Some(x) = i.xfers.get_mut(&p) {
                    x.t.state = TransferState::Active;
                    x.t.started = Some(now_ms());
                    x.t.batch = Some(false); // a file a batch handed back
                    x.sig = Some(abort.child_token());
                }
            });
            self.emit(EngineEvent::Transfers);
        }
        let cur = p.clone();
        self.set_status(None, |s| s.current = Some(cur));
        let writes = matches!(
            op,
            Op::MkdirLocal | Op::Download | Op::Compare | Op::Conflict | Op::DeleteLocal
        )
        .then(|| self.begin_write(&[&p]));
        let rnow = remote.lock().unwrap().get(&p).cloned();
        let r = self
            .execute(op, &p, local.get(&p).cloned(), rnow, remote, local)
            .await;
        let mut stop_here = false;
        match r {
            Ok(again) => {
                if again {
                    ctx.again.store(true, Ordering::Relaxed);
                }
                if !matches!(op, Op::Record | Op::MkdirLocal | Op::DeleteLocal) {
                    ctx.server_errors.store(0, Ordering::Relaxed); // those never ask the server
                }
                self.end_transfer(&p, TransferState::Done, None);
            }
            Err(e) => {
                let cancelled = self.with(|i| {
                    i.xfers
                        .get(&p)
                        .is_some_and(|x| x.t.state == TransferState::Cancelled)
                });
                if cancelled {
                    // cancelled while it ran: nothing of it was kept (see fetch_temp, Api::upload)
                    self.end_transfer(&p, TransferState::Cancelled, None);
                    self.problem(&p, self.msg("cancelled"));
                } else if self.with(|i| i.paused || i.stopped) {
                    stop_here = true; // aborted on purpose
                } else if e.is_fatal()
                    || (e.is_server_error()
                        && ctx.server_errors.fetch_add(1, Ordering::Relaxed) + 1 >= SERVER_ERRORS)
                {
                    ctx.set_fatal(e);
                    stop_here = true;
                } else {
                    let message = if e.is_locked() {
                        self.msg("locked")
                    } else {
                        e.message()
                    };
                    self.problem(&p, message.clone());
                    self.end_transfer(&p, TransferState::Failed, Some(message));
                }
            }
        }
        if let Some(w) = writes {
            self.end_write(w).await;
        }
        self.set_busy(&p, false, None);
        if stop_here {
            return;
        }
        let d = ctx.done.fetch_add(1, Ordering::Relaxed) + 1;
        self.set_status(None, |s| s.done = d);
        let _ = self.save(false).await;
    }

    async fn run_batch(
        &self,
        ctx: &RunCtx,
        ops: Vec<(Op, String)>,
        local: &HashMap<String, Local>,
        remote: &Mutex<HashMap<String, Remote>>,
    ) {
        if self.halted(ctx) {
            return;
        }
        if ops.len() == 1 {
            return self
                .run(ctx, ops.into_iter().next().unwrap(), local, remote)
                .await;
        }
        let first = ops[0].1.clone();
        self.set_status(None, |s| s.current = Some(first));
        let started = now_ms();
        self.with(|i| {
            for (_, p) in &ops {
                if let Some(x) = i.xfers.get_mut(p) {
                    x.t.state = TransferState::Active;
                    x.t.started = Some(started);
                }
            }
        });
        self.emit(EngineEvent::Transfers);
        let paths: Vec<String> = ops.iter().map(|(_, p)| p.clone()).collect();
        let (singles, stored): (HashSet<String>, HashSet<String>) =
            match self.upload_many(&paths, remote, local).await {
                Ok((again, singles, stored)) => {
                    if again {
                        ctx.again.store(true, Ordering::Relaxed);
                    }
                    ctx.server_errors.store(0, Ordering::Relaxed);
                    (singles, stored)
                }
                Err(e) => {
                    let halted = self.with(|i| i.paused || i.stopped);
                    if halted || e.is_fatal() {
                        if !halted {
                            ctx.set_fatal(e);
                        }
                        for (_, p) in &ops {
                            self.set_busy(p, false, None);
                        }
                        return;
                    }
                    (paths.iter().cloned().collect(), HashSet::new()) // refused as a whole: each file on its own
                }
            };
        for (_, p) in &ops {
            if singles.contains(p) {
                self.with(|i| {
                    if let Some(x) = i.xfers.get_mut(p) {
                        x.t.state = TransferState::Waiting;
                    }
                });
                continue;
            }
            // Left out of the batch or refused by the server (Problems says why): not "Uploaded" in Transfers.
            if !stored.contains(p) {
                self.end_transfer(p, TransferState::Failed, None);
                self.set_busy(p, false, None);
                continue;
            }
            self.with(|i| {
                if let Some(x) = i.xfers.get_mut(p) {
                    x.moved = true;
                }
            });
            self.end_transfer(p, TransferState::Done, None);
            self.set_busy(p, false, None);
            let d = ctx.done.fetch_add(1, Ordering::Relaxed) + 1;
            self.set_status(None, |s| s.done = d);
        }
        let _ = self.save(false).await;
        for o in ops.into_iter().filter(|(_, p)| singles.contains(p)) {
            self.run(ctx, o, local, remote).await;
        }
    }

    fn conflict_name(&self, p: &str, n: u32) -> String {
        let d = self
            .o
            .now
            .as_ref()
            .map(|f| f())
            .unwrap_or_else(chrono::Local::now);
        let stamp = d.format("%Y-%m-%d %H%M%S").to_string();
        let name = name_of(p);
        let ext = extname(name);
        let stem = &name[..name.len() - ext.len()];
        let label = self
            .o
            .conflict_label
            .clone()
            .unwrap_or_else(|| "conflicted copy".into());
        let num = if n > 1 {
            format!(" {n}")
        } else {
            String::new()
        };
        // At most 255 bytes, like any name (a long name plus the label could never be made, and the file stayed in
        // conflict for good): the stem gives way, on a character boundary.
        let tail = format!(" ({label} {stamp}{num}){ext}");
        let mut stem = stem;
        while stem.len() + tail.len() > 255 && !stem.is_empty() {
            let cut = stem.char_indices().last().map(|(i, _)| i).unwrap_or(0);
            stem = &stem[..cut];
        }
        let out = format!("{}{tail}", stem.trim_end());
        join(parent_of(p), &out)
    }

    /// Moves the local `p` aside under a conflict name that is free; its path.
    async fn keep_aside(&self, p: &str) -> Result<String> {
        for n in 1..1000 {
            let c = self.conflict_name(p, n);
            if fsx::alstat_opt(&self.full(&c)).await.is_some() {
                continue;
            }
            tokio::fs::rename(self.full(p), self.full(&c)).await?;
            return Ok(c);
        }
        Err(Error::Other("No free name for a conflicted copy".into()))
    }

    fn tmp_for(&self, p: &str) -> PathBuf {
        let mut b = [0u8; 6];
        rand::Rng::fill_bytes(&mut rand::rng(), &mut b);
        let full = self.full(p);
        full.parent()
            .map(Path::to_path_buf)
            .unwrap_or_default()
            .join(format!(".cloudy-tmp-{}", hex::encode(b)))
    }

    /// `disk`: the item's name on disk (see `spell`). `expect`: the file's size and time when it was known to match
    /// `r` (hashed, or the downloaded temp file). If it differs now, the file was edited meanwhile: nothing is
    /// recorded (returns false), so the edit is not taken for the server's version and the next pass sees it.
    async fn record(
        &self,
        p: &str,
        r: &Remote,
        disk: Option<&str>,
        expect: Option<(u64, i64)>,
    ) -> Result<bool> {
        let st = fsx::alstat(&self.full(p)).await?;
        if let Some((size, mtime)) = expect
            && !r.dir
            && (st.is_dir || st.size != size || st.mtime != mtime)
        {
            return Ok(false);
        }
        let e = if r.dir {
            Entry {
                dir: true,
                id: Some(r.id),
                size: 0,
                mtime: 0,
                ino: Some(st.ino),
                ..Default::default()
            }
        } else {
            Entry {
                dir: false,
                id: Some(r.id),
                etag: Some(r.etag.clone()),
                rmtime: Some(r.mtime.clone()),
                size: st.size,
                mtime: st.mtime,
                ino: Some(st.ino),
                lname: None,
            }
        };
        // keep a known spelling while replacing the entry (spell decides it again right below)
        let lname = self.with(|i| i.state.base.get(p).and_then(|b| b.lname.clone()));
        self.set_base(p, Entry { lname, ..e });
        self.spell(p, disk.unwrap_or(name_of(p)));
        Ok(true)
    }

    /// Downloads `r` into a temp file next to `p`, dated like on the server.
    async fn fetch_temp(&self, p: &str, r: &Remote) -> Result<PathBuf> {
        if !self.inside_root(p).await {
            return Err(Error::Other(self.msg("outside")));
        }
        let tmp = self.tmp_for(p);
        let res: Result<()> = async {
            self.api
                .download(
                    r.id,
                    &tmp,
                    Some(r.size),
                    Some(self.signal_for(p)),
                    self.progress(p),
                )
                .await?;
            // A short file must never replace a good one.
            if fsx::alstat(&tmp).await?.size != r.size {
                return Err(Error::Other(self.msg("incomplete")));
            }
            if let Ok(t) = chrono::DateTime::parse_from_rfc3339(&r.mtime) {
                let st: std::time::SystemTime = t.into();
                let tmp2 = tmp.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    std::fs::OpenOptions::new()
                        .write(true)
                        .open(&tmp2)
                        .and_then(|f| {
                            f.set_times(std::fs::FileTimes::new().set_modified(st).set_accessed(st))
                        })
                })
                .await;
            }
            Ok(())
        }
        .await;
        match res {
            Ok(()) => Ok(tmp),
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                Err(e)
            }
        }
    }

    /// Puts a downloaded temp file at `p`. A local file there that changed since the scan is kept as a conflicted
    /// copy. Returns (kept, the name the file has afterwards).
    async fn place(&self, p: &str, tmp: &Path, scanned: Option<&Local>) -> Result<(bool, String)> {
        let dest = self.full(p);
        let now = fsx::alstat_opt(&dest).await;
        let mut kept = false;
        if let Some(now) = now
            && scanned.is_none_or(|s| !now.is_file || now.size != s.size || now.mtime != s.mtime)
        {
            let copy = self.keep_aside(p).await?;
            self.log(p, "conflict", None, None, Some(copy));
            kept = true;
        }
        // Replacing a file spelled differently here: written under the spelling it has here.
        let in_place = now.is_some() && !kept && scanned.is_some_and(|s| s.name != name_of(p));
        let target = if in_place {
            dest.parent()
                .unwrap_or(Path::new(""))
                .join(&scanned.unwrap().name)
        } else {
            dest
        };
        tokio::fs::rename(tmp, target).await?;
        let disk = if in_place {
            self.disk_name(p).await
        } else {
            name_of(p).to_string()
        };
        Ok((kept, disk))
    }

    /// Uploads small files in one request. `singles`: the ones left for the single path (only the time changed, the
    /// file changed while it was read, or it does not fit the limits now). Fails when the request fails as a whole.
    async fn upload_many(
        &self,
        paths: &[String],
        remote: &Mutex<HashMap<String, Remote>>,
        local: &HashMap<String, Local>,
    ) -> Result<(bool, HashSet<String>, HashSet<String>)> {
        let mut singles = HashSet::new();
        let mut stored = HashSet::new();
        let abort = self.with(|i| i.abort.clone());
        let Some(limits) = self.api.batch_limits(Some(&abort)).await? else {
            return Ok((false, paths.iter().cloned().collect(), stored));
        };
        struct Go {
            p: String,
            parent_id: i64,
            before: Meta,
            data: bytes::Bytes,
        }
        let mut go: Vec<Go> = vec![];
        let mut bytes = 0u64;
        for p in paths {
            if !self.inside_root(p).await {
                self.problem(p, self.msg("outside"));
                continue;
            }
            let Some(parent_id) = self.remote_id(parent_of(p), remote) else {
                self.problem(p, self.msg("noParent"));
                continue;
            };
            let Some(before) = fsx::alstat_opt(&self.full(p)).await else {
                singles.insert(p.clone()); // gone since the scan: the single path says so
                continue;
            };
            if !before.is_file {
                continue;
            }
            let b = self.with(|i| i.state.base.get(p).cloned());
            let r = remote.lock().unwrap().get(p).cloned();
            if let (Some(b), Some(r)) = (&b, &r)
                && !b.dir
                && r.sha256.is_some()
                && !r.dir
                && Some(r.id) == b.id
                && Some(&r.etag) == b.etag.as_ref()
                && before.size == b.size
                && before.size == r.size
            {
                singles.insert(p.clone());
                continue;
            }
            if go.len() as u64 >= limits.files || bytes + before.size > limits.bytes {
                singles.insert(p.clone());
                continue;
            }
            let data = tokio::fs::read(self.full(p)).await.ok();
            let Some(data) = data.filter(|d| d.len() as u64 == before.size) else {
                singles.insert(p.clone());
                continue;
            };
            bytes += data.len() as u64;
            go.push(Go {
                p: p.clone(),
                parent_id,
                before,
                data: bytes::Bytes::from(data),
            });
        }
        if go.is_empty() {
            return Ok((false, singles, stored));
        }
        let entries = go
            .iter()
            .map(|g| BatchEntry {
                parent_id: g.parent_id,
                name: name_of(&g.p).to_string(),
                data: g.data.clone(),
            })
            .collect();
        let results = self.api.upload_batch(entries, Some(abort)).await?;
        let mut again = false;
        for (g, res) in go.iter().zip(results) {
            let n = match res {
                BatchResult::Node(n) => n,
                BatchResult::Refused { error, .. } => {
                    self.problem(&g.p, error);
                    continue;
                }
            };
            // As after a single upload: the size/mtime from before reading; if the file changed meanwhile, the next
            // pass sends it again.
            self.set_base(
                &g.p,
                Entry {
                    dir: false,
                    id: Some(n.id),
                    etag: Some(n.etag.clone()),
                    rmtime: Some(n.mtime.clone()),
                    size: g.before.size,
                    mtime: g.before.mtime,
                    ino: Some(g.before.ino),
                    lname: None,
                },
            );
            stored.insert(g.p.clone());
            let disk = local
                .get(&g.p)
                .map(|l| l.name.clone())
                .unwrap_or_else(|| name_of(&g.p).to_string());
            self.spell(&g.p, &disk);
            self.log(&g.p, "uploaded", Some(g.before.size), None, None);
            if let Some(after) = fsx::alstat_opt(&self.full(&g.p)).await
                && (after.size != g.before.size || after.mtime != g.before.mtime)
            {
                again = true;
            }
        }
        Ok((again, singles, stored))
    }

    async fn execute(
        &self,
        op: Op,
        p: &str,
        l: Option<Local>,
        r: Option<Remote>,
        remote: &Mutex<HashMap<String, Remote>>,
        local: &HashMap<String, Local>,
    ) -> Result<bool> {
        // Everything that reads or writes here, before any mkdir/rename/read/trash: a folder on the way that was
        // replaced by a link since the scan must not send it elsewhere on the computer.
        if !matches!(op, Op::DeleteRemote | Op::MkdirRemote) && !self.inside_root(p).await {
            self.problem(p, self.msg("outside"));
            return Ok(false);
        }
        match op {
            Op::Record => {
                self.record(
                    p,
                    r.as_ref().unwrap(),
                    l.as_ref().map(|l| l.name.as_str()),
                    None,
                )
                .await?;
                Ok(false)
            }
            Op::MkdirLocal => {
                tokio::fs::create_dir_all(self.full(p)).await?;
                let disk = self.disk_name(p).await;
                self.record(p, r.as_ref().unwrap(), Some(&disk), None)
                    .await?;
                self.log(p, "folder", None, None, None);
                Ok(false)
            }
            Op::MkdirRemote => {
                if self.ensure_remote_dir(p, remote, local).await?.is_none() {
                    self.problem(p, self.msg("noParent"));
                }
                Ok(false)
            }
            Op::Upload => {
                let Some(parent_id) = self.remote_id(parent_of(p), remote) else {
                    self.problem(p, self.msg("noParent"));
                    return Ok(false);
                };
                // Deleted since the scan: the next pass sees it gone (it showed a "No such file" problem).
                let Some(before) = fsx::alstat_opt(&self.full(p)).await else {
                    return Ok(true);
                };
                if !before.is_file {
                    return Ok(false);
                }
                // Only the time changed and the server still has the file as last synced: with the server's hash the
                // content is compared first, and when it is the same only the new time is noted.
                let b = self.with(|i| i.state.base.get(p).cloned());
                if let (Some(b), Some(r)) = (&b, &r)
                    && !b.dir
                    && !r.dir
                    && Some(r.id) == b.id
                    && Some(&r.etag) == b.etag.as_ref()
                    && before.size == b.size
                    && before.size == r.size
                    && let Some(sha) = &r.sha256
                    && fsx::hash_file(&self.full(p)).await.ok().as_ref() == Some(sha)
                {
                    let now = fsx::alstat_opt(&self.full(p)).await;
                    if now.is_none_or(|n| n.size != before.size || n.mtime != before.mtime) {
                        return Ok(true); // edited while it was read
                    }
                    self.set_base(
                        p,
                        Entry {
                            dir: false,
                            id: Some(r.id),
                            etag: Some(r.etag.clone()),
                            rmtime: Some(r.mtime.clone()),
                            size: before.size,
                            mtime: before.mtime,
                            ino: Some(before.ino),
                            lname: None,
                        },
                    );
                    self.spell(p, l.as_ref().map_or(name_of(p), |l| l.name.as_str()));
                    return Ok(false);
                }
                let up = self
                    .api
                    .upload(
                        parent_id,
                        name_of(p),
                        &self.full(p),
                        before.size,
                        Some(self.signal_for(p)),
                        self.progress(p),
                    )
                    .await?;
                // Servers from 1.16 answer the last chunk with the whole node; older ones only with its id.
                let (id, etag, mtime) = match (&up.etag, &up.mtime) {
                    (Some(e), Some(m)) if !e.is_empty() && !m.is_empty() => {
                        (up.id, e.clone(), m.clone())
                    }
                    _ => {
                        let n = self.api.node(up.id).await?.node;
                        (n.id, n.etag, n.mtime)
                    }
                };
                // The size/mtime from before the upload: if the file changed meanwhile, the next pass uploads it again.
                self.set_base(
                    p,
                    Entry {
                        dir: false,
                        id: Some(id),
                        etag: Some(etag),
                        rmtime: Some(mtime),
                        size: before.size,
                        mtime: before.mtime,
                        ino: Some(before.ino),
                        lname: None,
                    },
                );
                self.spell(p, l.as_ref().map_or(name_of(p), |l| l.name.as_str()));
                self.log(p, "uploaded", Some(before.size), None, None);
                let after = fsx::alstat_opt(&self.full(p)).await;
                Ok(after.is_some_and(|a| a.size != before.size || a.mtime != before.mtime))
            }
            Op::Download => {
                let r = r.unwrap();
                if let Some(dir) = self.full(p).parent() {
                    tokio::fs::create_dir_all(dir).await?;
                }
                replaceable(&self.full(p)).await?;
                let tmp = self.fetch_temp(p, &r).await?;
                let res: Result<bool> = async {
                    let got = fsx::alstat(&tmp).await?; // a rename keeps size and time
                    let (kept, disk) = self.place(p, &tmp, l.as_ref()).await?;
                    let recorded = self
                        .record(p, &r, Some(&disk), Some((got.size, got.mtime)))
                        .await?;
                    self.log(p, "downloaded", Some(r.size), None, None);
                    Ok(kept || !recorded)
                }
                .await;
                let _ = tokio::fs::remove_file(&tmp).await;
                res
            }
            Op::Compare => {
                // Same size on both sides but no shared history (first sync) or both edited: compare the content.
                let r = r.unwrap();
                // Stat before hashing: an edit made while the file is read must not be recorded as the server's.
                let before = fsx::alstat(&self.full(p)).await?;
                let hashed = Some((before.size, before.mtime));
                let ours = fsx::hash_file(&self.full(p)).await?;
                let disk = l.as_ref().map(|l| l.name.clone());
                if r.sha256.as_deref() == Some(ours.as_str()) {
                    return Ok(!self.record(p, &r, disk.as_deref(), hashed).await?);
                }
                replaceable(&self.full(p)).await?;
                let tmp = self.fetch_temp(p, &r).await?;
                let res: Result<bool> = async {
                    if r.sha256.is_none() && fsx::hash_file(&tmp).await? == ours {
                        return Ok(!self.record(p, &r, disk.as_deref(), hashed).await?);
                    }
                    let got = fsx::alstat(&tmp).await?;
                    let copy = self.keep_aside(p).await?;
                    tokio::fs::rename(&tmp, self.full(p)).await?;
                    self.record(p, &r, None, Some((got.size, got.mtime)))
                        .await?;
                    self.log(p, "conflict", None, None, Some(copy));
                    Ok(true)
                }
                .await;
                let _ = tokio::fs::remove_file(&tmp).await;
                res
            }
            Op::Conflict => {
                // Changed on both sides (or a file on one side and a folder on the other): keep ours under a new name.
                if let Some(r) = r.as_ref().filter(|r| !r.dir) {
                    // The server's copy is fetched first and ours renamed only once it is here.
                    replaceable(&self.full(p)).await?;
                    let tmp = self.fetch_temp(p, r).await?;
                    let res: Result<bool> = async {
                        let got = fsx::alstat(&tmp).await?;
                        let (kept, _) = self.place(p, &tmp, None).await?;
                        if !kept {
                            self.log(p, "downloaded", Some(r.size), None, None); // ours was removed meanwhile
                        }
                        self.forget(p); // only now: if ours could not be renamed (in use), the state stays as it was
                        self.record(p, r, None, Some((got.size, got.mtime))).await?;
                        Ok(true)
                    }
                    .await;
                    let _ = tokio::fs::remove_file(&tmp).await;
                    return res;
                }
                let copy = self.keep_aside(p).await?;
                self.forget(p);
                self.log(p, "conflict", None, None, Some(copy));
                Ok(true)
            }
            Op::DeleteRemote => {
                // Back here since the scan (or the scan missed it): never trash on the server what this computer has.
                if fsx::alstat_opt(&self.full(p)).await.is_some() {
                    return Ok(true);
                }
                if let Some(ids) = self.server_trash_around(p) {
                    // It holds what this computer does not sync: only the synced items around them go (see there).
                    for id in ids {
                        match self.api.trash(id).await {
                            Ok(()) => {}
                            Err(e) if e.status() == Some(404) => {}
                            Err(e) => return Err(e),
                        }
                    }
                    self.forget(p);
                    self.log(p, "deleted-remote", None, None, None);
                    self.problem(
                        p,
                        "Kept on the server: it holds items this computer does not sync",
                    );
                    return Ok(false);
                }
                let id = self
                    .with(|i| i.state.base.get(p).and_then(|b| b.id))
                    .unwrap_or(0);
                match self.api.trash(id).await {
                    Ok(()) => {}
                    Err(e) if e.status() == Some(404) => {}
                    Err(e) => return Err(e),
                }
                self.forget(p);
                self.log(p, "deleted-remote", None, None, None);
                Ok(false)
            }
            Op::DeleteLocal => {
                let now = fsx::alstat_opt(&self.full(p)).await;
                if let (Some(now), Some(l)) = (now, l.as_ref())
                    && !now.is_dir
                    && (now.size != l.size || now.mtime != l.mtime)
                {
                    return Ok(true); // edited meanwhile
                }
                // A folder: something added or edited in it since the scan is not deleted.
                let mut ruled = vec![];
                if now.is_some_and(|n| n.is_dir)
                    && !self.local_tree_matches(p, Some(&mut ruled)).await
                {
                    return Ok(false);
                }
                if !ruled.is_empty() {
                    // It holds items the ignore rules leave out: they are never deleted. What was synced goes (it is
                    // in the server's trash); the folder stays with them, and is no longer tracked, so this does not
                    // come back every pass (the next pass makes the folder again on the server, without them).
                    if !self.trash_around(&self.full(p), &ruled).await? {
                        return Err(self.refused_by_trash(p));
                    }
                    self.forget(p);
                    self.log(p, "deleted-local", None, None, None);
                    self.problem(
                        p,
                        "Deleted on the server. Kept here because it holds items your ignore rules leave out",
                    );
                    return Ok(false);
                }
                if now.is_some() && (self.o.trash)(self.full(p)).await.is_err() {
                    return Err(self.refused_by_trash(p));
                }
                self.forget(p);
                self.log(p, "deleted-local", None, None, None);
                Ok(false)
            }
            Op::Forget => Ok(false),
        }
    }
}

/// The live events: reconnects with a growing wait (5 s doubling to 2 min; back to 5 s after a stream that lasted).
async fn listen(me: Weak<SyncEngine>) {
    let mut wait = 5000u64;
    loop {
        let Some(e) = me.upgrade() else { return };
        if e.with(|i| i.stopped) {
            return;
        }
        let token = CancellationToken::new();
        e.with(|i| i.live = Some(token.clone()));
        let started = std::time::Instant::now();
        let api = e.api.clone();
        let weak = me.clone();
        drop(e);
        let r = api
            .events(
                move || {
                    if let Some(e) = weak.upgrade() {
                        e.schedule(500);
                    }
                },
                &token,
                crate::api::EVENTS_IDLE,
            )
            .await;
        let _ = r;
        if token.is_cancelled() || me.upgrade().is_none_or(|e| e.with(|i| i.stopped)) {
            return;
        }
        wait = if started.elapsed() > Duration::from_secs(60) {
            5000
        } else {
            (wait * 2).min(120_000)
        };
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(wait)) => {}
            _ = token.cancelled() => return,
        }
        let Some(e) = me.upgrade() else { return };
        e.schedule(0); // changes made while disconnected
    }
}

fn forget_in(i: &mut Inner, p: &str) {
    let was_file = i.state.base.get(p).is_some_and(|b| !b.dir);
    if i.state.base.remove(p).is_some() {
        i.state_dirty = true;
    }
    if !was_file {
        i.pending_forget.insert(p.to_string());
    }
}

fn flush_forget(i: &mut Inner) {
    if i.pending_forget.is_empty() {
        return;
    }
    let pf = std::mem::take(&mut i.pending_forget);
    let before = i.state.base.len();
    i.state.base.retain(|k, _| !ancestor_in(&pf, k));
    if i.state.base.len() != before {
        i.state_dirty = true;
    }
}

fn folded_with(fold: Option<Fold>, ci: bool, platform: &str, name: &str) -> String {
    let f = fold.unwrap_or(Fold {
        case_fold: ci,
        norm_fold: platform == "darwin",
    });
    let n: String = if f.norm_fold {
        name.nfc().collect()
    } else {
        name.to_string()
    };
    if f.case_fold { n.to_lowercase() } else { n }
}

fn fold_with_inner(i: &Inner, platform: &str, p: &str) -> String {
    if i.case_insensitive {
        folded_with(i.fold, i.case_insensitive, platform, p)
    } else {
        p.to_string()
    }
}

fn rel_of(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .map(|r| {
            r.components()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

/// JavaScript's `trim()`: also Unicode spaces.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// Windows: an "in use" error when a program holds the file open so that nobody else may change it (Excel, Word).
/// Asked before the server's copy is downloaded: placing it would fail anyway, and the whole file used to be
/// downloaded again on every pass until the program was closed. Elsewhere files are never locked like this.
async fn replaceable(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        if let Err(e) = tokio::fs::OpenOptions::new().write(true).open(path).await
            && matches!(e.raw_os_error(), Some(32 | 33))
        {
            return Err(e.into());
        }
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

fn start_of_today() -> i64 {
    use chrono::{Local, TimeZone};
    let now = Local::now();
    let midnight = now.date_naive().and_hms_opt(0, 0, 0).unwrap();
    Local
        .from_local_datetime(&midnight)
        .earliest()
        .map(|d| d.timestamp_millis())
        .unwrap_or(0)
}

async fn read_names(dir: &Path) -> std::io::Result<Vec<String>> {
    let d = dir.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let mut out = vec![];
        for e in std::fs::read_dir(&d)? {
            out.push(e?.file_name().to_string_lossy().to_string());
        }
        Ok(out)
    })
    .await
    .unwrap_or_else(|e| Err(std::io::Error::other(e)))
}

/// Temp names the app layer is writing outside a sync pass (a conflict resolved with "keep this computer's"): a scan
/// must not take them for crash leftovers and delete them. Held by name (random, so unique enough), since the two
/// sides may spell the folder's path differently.
static HELD_TEMPS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Keeps one `.cloudy-tmp-…` name away from the scan's clean-up while it lives.
pub struct HeldTemp(String);

impl HeldTemp {
    pub fn new(name: &str) -> HeldTemp {
        HELD_TEMPS.lock().unwrap().push(name.to_string());
        HeldTemp(name.to_string())
    }
}

impl Drop for HeldTemp {
    fn drop(&mut self) {
        let mut held = HELD_TEMPS.lock().unwrap();
        if let Some(i) = held.iter().position(|n| *n == self.0) {
            held.swap_remove(i);
        }
    }
}

fn is_held_temp(name: &str) -> bool {
    HELD_TEMPS.lock().unwrap().iter().any(|n| n == name)
}

/// `.cloudy-tmp-…` (any case): a temp name of ours left by a crash. Compares bytes, so a name whose 12th byte falls
/// inside a character (emoji, Arabic, CJK) is simply not one, instead of a panic that stopped the folder's sync.
fn is_temp_name(name: &str) -> bool {
    name.as_bytes()
        .get(..12)
        .is_some_and(|h| h.eq_ignore_ascii_case(b".cloudy-tmp-"))
}

/// A temp name as the engine and the app make them: ".cloudy-tmp-" and 12 hex digits, or the start-up probe
/// ".cloudy-tmp-<id>-é" (é composed or decomposed).
fn is_our_temp(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(".cloudy-tmp-") else {
        return false;
    };
    (rest.len() == 12 && rest.bytes().all(|b| b.is_ascii_hexdigit()))
        || rest.ends_with("-\u{e9}")
        || rest.ends_with("-e\u{301}")
}

/// Reads one folder: its names (our own crash leftovers removed, system files left out) with an lstat each, and
/// what the ignore rules left out (per rule: items, folders).
async fn read_listing(
    dir: PathBuf,
    ino: u64,
    rules: Arc<Rules>,
) -> std::io::Result<(Listing, HashMap<String, (u64, u64)>)> {
    tokio::task::spawn_blocking(move || {
        let mut names = vec![];
        for e in std::fs::read_dir(&dir)? {
            let e = e?;
            let name = e.file_name().to_string_lossy().to_string();
            if is_temp_name(&name) {
                // Only names exactly as we make them: a user's own ".cloudy-tmp-notes" is left alone (not synced).
                if is_our_temp(&name) && !is_held_temp(&name) {
                    let p = dir.join(&name);
                    let _ = std::fs::remove_file(&p).or_else(|_| std::fs::remove_dir_all(&p)); // left by a crash
                }
                continue;
            }
            if !is_ignored(&name) {
                names.push(name);
            }
        }
        let mut hits: HashMap<String, (u64, u64)> = HashMap::new();
        let mut keep_names = vec![];
        let mut stats = vec![];
        for name in names {
            let st = match fsx::lstat(&dir.join(&name)) {
                Err(_) => Stat::Gone,
                Ok(m) if m.is_file || m.is_dir => Stat::Item(Local {
                    dir: m.is_dir,
                    size: if m.is_file { m.size } else { 0 },
                    mtime: m.mtime,
                    ino: m.ino,
                    name: name.clone(),
                }),
                Ok(_) => Stat::Other,
            };
            if !rules.is_empty() {
                let is_dir = matches!(&st, Stat::Item(l) if l.dir);
                if let Some(rule) = rules.matches(&name, is_dir) {
                    let h = hits.entry(rule.to_string()).or_insert((0, 0));
                    if is_dir {
                        h.1 += 1;
                    } else {
                        h.0 += 1;
                    }
                    continue;
                }
            }
            keep_names.push(name);
            stats.push(st);
        }
        Ok((
            Listing {
                full: dir,
                ino,
                names: keep_names,
                stats,
            },
            hits,
        ))
    })
    .await
    .unwrap_or_else(|e| Err(std::io::Error::other(e)))
}

#[cfg(test)]
mod temp_name_tests {
    use super::is_temp_name;

    #[test]
    fn temp_names_and_multibyte_names() {
        assert!(is_temp_name(".cloudy-tmp-abc"));
        assert!(super::is_our_temp(".cloudy-tmp-a1b2c3d4e5f6"));
        assert!(super::is_our_temp(".cloudy-tmp-42-\u{e9}"));
        assert!(!super::is_our_temp(".cloudy-tmp-notes"));
        assert!(!super::is_our_temp(".cloudy-tmp-abc"));
        assert!(is_temp_name(".CLOUDY-TMP-abc"));
        assert!(!is_temp_name(".cloudy-tmp"));
        for name in [
            "My photos 😀.jpg",
            "a项目计划书.docx",
            "تقرير الرحلة النهائي.pdf",
            "Résumé final.docx",
            "😀",
        ] {
            assert!(!is_temp_name(name), "{name}");
        }
    }
}

#[cfg(test)]
mod held_temp_tests {
    use super::{HeldTemp, read_listing};
    use crate::ignore::Rules;
    use std::sync::Arc;

    #[tokio::test]
    async fn a_held_temp_survives_the_scan_and_a_leftover_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let held = ".cloudy-tmp-a1b2c3d4e5f6";
        std::fs::write(dir.path().join(held), b"mine").unwrap();
        std::fs::write(dir.path().join(".cloudy-tmp-000000000000"), b"old").unwrap();
        std::fs::write(dir.path().join("Notes.txt"), b"x").unwrap();
        let guard = HeldTemp::new(held);
        let (listing, _) = read_listing(dir.path().to_path_buf(), 0, Arc::new(Rules::new(&[])))
            .await
            .unwrap();
        assert_eq!(listing.names, vec!["Notes.txt".to_string()]);
        assert!(dir.path().join(held).exists());
        assert!(!dir.path().join(".cloudy-tmp-000000000000").exists());
        drop(guard);
        read_listing(dir.path().to_path_buf(), 0, Arc::new(Rules::new(&[])))
            .await
            .unwrap();
        assert!(!dir.path().join(held).exists());
    }
}
