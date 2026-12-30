//! Shared helpers of the integration tests: a sign-in to the test server (CLOUDY_TEST_URL, CLOUDY_TEST_USER,
//! CLOUDY_TEST_PASSWORD) and two "computers" syncing one fresh server folder.
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cloudy_core::api::{Api, BatchLimits, BoxFut, RemoteNode};
use cloudy_core::error::{Error, Result};
use cloudy_core::sync::{EngineOptions, Phase, Problem, SyncEngine, SyncState};

/// The tests run one at a time (they share the server, the global speed limits and the clock-sensitive checks).
pub static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static LOGIN: tokio::sync::OnceCell<(String, i64)> = tokio::sync::OnceCell::const_new();

pub fn url() -> Option<String> {
    std::env::var("CLOUDY_TEST_URL")
        .ok()
        .filter(|s| !s.is_empty())
}

/// The test account, signed in once for all tests.
pub struct Ctx {
    pub url: String,
    pub token: String,
    pub root_id: i64,
    pub api: Arc<Api>,
}

pub async fn ctx() -> Option<Ctx> {
    let url = url()?;
    let server = url.clone();
    let (token, root_id) = LOGIN
        .get_or_init(|| async move {
            let user = std::env::var("CLOUDY_TEST_USER").unwrap_or_else(|_| "admin".into());
            let password = std::env::var("CLOUDY_TEST_PASSWORD").unwrap_or_default();
            let r = Api::login(&server, &user, &password, None, "sync test")
                .await
                .expect("sign-in to the test server");
            (r.token, r.user.root_id)
        })
        .await
        .clone();
    Some(Ctx {
        api: Api::new(&url, &token),
        url,
        token,
        root_id,
    })
}

pub fn tempdir(prefix: &str) -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix(prefix)
        .tempdir()
        .expect("temp dir")
}

pub type Confirm = Arc<dyn Fn(usize) -> bool + Send + Sync>;

#[derive(Default, Clone)]
pub struct SetupOpts {
    pub confirm: Option<Confirm>,
    pub now: Option<Arc<dyn Fn() -> chrono::DateTime<chrono::Local> + Send + Sync>>,
    pub no_batch: bool,
}

/// One computer: its folder, its engine and what it did.
pub struct Side {
    pub dir: PathBuf,
    _tmp: tempfile::TempDir,
    pub engine: Arc<SyncEngine>,
    pub saved: Arc<Mutex<Option<SyncState>>>,
    pub trashed: Arc<Mutex<Vec<String>>>,
    pub confirms: Arc<Mutex<Vec<usize>>>,
    /// True: this computer's trash refuses everything (a network drive without one, a file in use).
    pub no_trash: Arc<AtomicBool>,
}

impl Side {
    /// One sync; it must end idle. Its problems.
    pub async fn sync(&self) -> Vec<Problem> {
        self.engine.sync().await;
        // A sync that set_excluded or set_ignore started may be running already: it then does this one's work too.
        self.engine.wait_idle().await;
        let s = self.engine.status();
        assert_eq!(s.phase, Phase::Idle, "{:?}", s.error);
        self.engine.problems()
    }
    pub fn state(&self) -> SyncState {
        self.saved.lock().unwrap().clone().expect("a saved state")
    }
    pub fn trashed(&self) -> Vec<String> {
        self.trashed.lock().unwrap().clone()
    }
    pub fn trashed_sorted(&self) -> Vec<String> {
        let mut t = self.trashed();
        t.sort();
        t
    }
    pub fn confirms(&self) -> Vec<usize> {
        self.confirms.lock().unwrap().clone()
    }
    pub fn p(&self, rel: &str) -> PathBuf {
        self.dir.join(rel)
    }
}

/// A trash that removes the item and records its path relative to `dir`.
pub fn recording_trash(
    dir: PathBuf,
    trashed: Arc<Mutex<Vec<String>>>,
) -> cloudy_core::sync::TrashFn {
    Arc::new(move |f: PathBuf| -> BoxFut<'static, Result<()>> {
        let rel = f
            .strip_prefix(&dir)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let trashed = trashed.clone();
        Box::pin(async move {
            trashed.lock().unwrap().push(rel);
            let _ = tokio::fs::remove_dir_all(&f).await;
            let _ = tokio::fs::remove_file(&f).await;
            Ok(())
        })
    })
}

pub fn refusing_trash() -> cloudy_core::sync::TrashFn {
    Arc::new(|_| Box::pin(async { Err(Error::Other("must not delete".into())) }))
}

pub fn no_save() -> cloudy_core::sync::SaveStateFn {
    Arc::new(|_| Box::pin(async { Ok(()) }))
}

pub fn no_batches(api: &Arc<Api>) {
    api.hooks.write().unwrap().batch_limits = Some(Arc::new(|_| {
        Box::pin(async { Ok::<Option<BatchLimits>, Error>(None) })
    }));
}

pub struct Setup {
    pub folder: RemoteNode,
    pub a: Side,
    pub b: Side,
}

pub async fn make_side(c: &Ctx, folder_id: i64, label: &str, o: &SetupOpts) -> Side {
    let tmp = tempdir(&format!("cloudy-{label}-"));
    let dir = tmp.path().to_path_buf();
    let saved: Arc<Mutex<Option<SyncState>>> = Arc::default();
    let trashed: Arc<Mutex<Vec<String>>> = Arc::default();
    let confirms: Arc<Mutex<Vec<usize>>> = Arc::default();
    let no_trash: Arc<AtomicBool> = Arc::default();
    let api = Api::new(&c.url, &c.token);
    if o.no_batch {
        no_batches(&api);
    }
    let save = {
        let saved = saved.clone();
        Arc::new(move |s: SyncState| -> BoxFut<'static, Result<()>> {
            *saved.lock().unwrap() = Some(s);
            Box::pin(async { Ok(()) })
        })
    };
    let mut opts = EngineOptions::new(api, dir.clone(), folder_id, save, {
        let (no, yes) = (
            refusing_trash(),
            recording_trash(dir.clone(), trashed.clone()),
        );
        let refuse = no_trash.clone();
        Arc::new(move |f| {
            if refuse.load(Ordering::SeqCst) {
                no(f)
            } else {
                yes(f)
            }
        })
    });
    opts.live = false;
    opts.now = o.now.clone();
    let confirm = o.confirm.clone();
    let rec = confirms.clone();
    opts.confirm_deletes = Some(Arc::new(move |n, _| {
        rec.lock().unwrap().push(n);
        let yes = confirm.as_ref().is_none_or(|f| f(n));
        Box::pin(async move { yes })
    }));
    let engine = SyncEngine::new(opts);
    Side {
        dir,
        _tmp: tmp,
        engine,
        saved,
        trashed,
        confirms,
        no_trash,
    }
}

/// A fresh server folder and two computers syncing it.
pub async fn setup(c: &Ctx, name: &str, o: SetupOpts) -> Setup {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let folder = c
        .api
        .mkdir(c.root_id, &format!("sync-test-{name}-{stamp}"))
        .await
        .expect("test folder");
    let a = make_side(c, folder.id, "a", &o).await;
    let b = make_side(c, folder.id, "b", &o).await;
    Setup { folder, a, b }
}

/// Everything in a folder: "dir/" → "", "file" → content.
pub fn tree(dir: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, rel: &str, out: &mut BTreeMap<String, String>) {
        let full = if rel.is_empty() {
            root.to_path_buf()
        } else {
            root.join(rel)
        };
        for e in std::fs::read_dir(&full).unwrap() {
            let e = e.unwrap();
            let name = e.file_name().to_string_lossy().to_string();
            let p = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            let ft = e.file_type().unwrap();
            if ft.is_dir() {
                out.insert(format!("{p}/"), String::new());
                walk(root, &p, out);
            } else {
                out.insert(
                    p.clone(),
                    String::from_utf8_lossy(&std::fs::read(root.join(&p)).unwrap()).to_string(),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, "", &mut out);
    out
}

pub fn map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

pub fn write(path: impl AsRef<Path>, data: impl AsRef<[u8]>) {
    std::fs::write(path, data).unwrap();
}
pub fn read(path: impl AsRef<Path>) -> String {
    String::from_utf8_lossy(&std::fs::read(path).unwrap()).to_string()
}
pub fn mkdirp(path: impl AsRef<Path>) {
    std::fs::create_dir_all(path).unwrap();
}
pub fn exists(path: impl AsRef<Path>) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}
pub fn names_here(dir: impl AsRef<Path>) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    v.sort();
    v
}
pub fn set_mtime(path: impl AsRef<Path>, t: std::time::SystemTime) {
    let f = std::fs::File::options().write(true).open(path).unwrap();
    f.set_times(std::fs::FileTimes::new().set_modified(t).set_accessed(t))
        .unwrap();
}

/// Distinct modification times.
pub async fn later() {
    tokio::time::sleep(Duration::from_millis(20)).await;
}

/// A server folder's item names, sorted.
pub async fn names(api: &Arc<Api>, id: i64) -> Vec<String> {
    let mut v: Vec<String> = api
        .node(id)
        .await
        .unwrap()
        .children
        .unwrap_or_default()
        .into_iter()
        .map(|c| c.name)
        .collect();
    v.sort();
    v
}

pub async fn wait_for<F, Fut>(what: &str, mut cond: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let end = std::time::Instant::now() + Duration::from_secs(15);
    while !cond().await {
        assert!(
            std::time::Instant::now() < end,
            "timed out waiting for: {what}"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// Starts the engine (watcher) and waits for its first cycle to finish.
pub async fn start_engine(engine: &Arc<SyncEngine>) {
    let before = engine.status().last_sync.unwrap_or(0);
    engine.start();
    wait_for("first cycle after start", || {
        let s = engine.status();
        async move { s.last_sync.unwrap_or(0) > before && s.phase == Phase::Idle }
    })
    .await;
}

/// How the temp folder's filesystem compares names (APFS: both true; ext4: both false).
pub fn folding() -> (bool, bool) {
    let d = tempdir("cloudy-fold-");
    write(d.path().join("x\u{e9}"), "");
    (
        exists(d.path().join("X\u{c9}")),
        exists(d.path().join("xe\u{301}")),
    )
}

/// Whether this account may create symlinks (Windows: only with Developer Mode or as administrator).
pub fn symlinks_allowed() -> bool {
    let d = tempdir("cloudy-link-");
    mkdirp(d.path().join("to"));
    symlink_dir(&d.path().join("to"), &d.path().join("from")).is_ok()
}

pub fn symlink_dir(target: &Path, link: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    return std::os::windows::fs::symlink_dir(target, link);
}
