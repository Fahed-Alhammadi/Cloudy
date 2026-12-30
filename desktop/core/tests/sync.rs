//! The sync engine against a running Cloudy server, with two engines playing two computers sharing one server folder
//! (port of test/sync.test.ts).
//!   CLOUDY_TEST_URL=http://localhost:8080 CLOUDY_TEST_USER=admin CLOUDY_TEST_PASSWORD=… cargo test
//! Without CLOUDY_TEST_URL the tests that need a server only print that they were skipped.

mod common;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use cloudy_core::api::{Api, BatchResult, Fake, Listing, RemoteNode};
use cloudy_core::error::Error;
use cloudy_core::sync::{
    Badge, Child, EngineEvent, EngineOptions, Entry, Folder, Phase, Problem, SyncEngine, SyncState,
    TransferState, pack_state, state_fits_server, unpack_state,
};
use cloudy_core::throttle::{DOWNLOAD_LIMIT, UPLOAD_LIMIT};
use common::*;
use reqwest::Method;
use serde_json::{Value, json};

macro_rules! server {
    () => {{
        let guard = SERIAL.lock().await;
        match ctx().await {
            Some(c) => (guard, c),
            None => {
                eprintln!("skipped: CLOUDY_TEST_URL not set");
                return;
            }
        }
    }};
}

macro_rules! skip_if {
    ($cond:expr, $why:expr) => {
        if $cond {
            eprintln!("skipped: {}", $why);
            return;
        }
    };
}

fn no_case_fold() -> bool {
    !folding().0
}
fn no_norm_fold() -> bool {
    !folding().1
}

fn problem(path: &str, message: &str) -> Problem {
    Problem {
        path: path.into(),
        message: message.into(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn uploads_downloads_and_edits_both_ways() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "basic", SetupOpts::default()).await;
    mkdirp(a.p("Docs/Deep"));
    write(a.p("Docs/hello.txt"), "hello");
    write(a.p("Docs/Deep/empty.txt"), "");
    write(a.p("top.md"), "# top");
    write(a.p(".DS_Store"), "ignored");
    assert_eq!(a.sync().await, vec![]);
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[
            ("Docs/", ""),
            ("Docs/Deep/", ""),
            ("Docs/Deep/empty.txt", ""),
            ("Docs/hello.txt", "hello"),
            ("top.md", "# top")
        ])
    );

    later().await;
    write(b.p("Docs/hello.txt"), "hello from b");
    b.sync().await;
    a.sync().await;
    assert_eq!(read(a.p("Docs/hello.txt")), "hello from b");

    // nothing left to do: another pass changes nothing
    let before = a.state().base;
    a.sync().await;
    assert_eq!(a.state().base, before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn names_with_emoji_arabic_and_chinese_sync_both_ways() {
    // A byte slice of the 12-byte ".cloudy-tmp-" prefix used to panic inside such names and stop the folder's sync.
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "multibyte", SetupOpts::default()).await;
    mkdirp(a.p("项目计划"));
    write(a.p("My photos 😀.txt"), "emoji");
    write(a.p("تقرير الرحلة النهائي.txt"), "arabic");
    write(a.p("项目计划/a项目计划书.txt"), "cjk");
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(b.sync().await, vec![]);
    assert_eq!(
        tree(&b.dir),
        map(&[
            ("My photos 😀.txt", "emoji"),
            ("تقرير الرحلة النهائي.txt", "arabic"),
            ("项目计划/", ""),
            ("项目计划/a项目计划书.txt", "cjk")
        ])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn renames_and_moves_are_repeated_not_retransferred() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "move", SetupOpts::default()).await;
    mkdirp(a.p("Old"));
    write(a.p("Old/one.txt"), "1");
    write(a.p("Old/two.txt"), "2");
    a.sync().await;
    b.sync().await;
    let id = a.state().base["Old/one.txt"].id;

    std::fs::rename(a.p("Old"), a.p("New")).unwrap();
    mkdirp(a.p("Archive"));
    std::fs::rename(a.p("New/two.txt"), a.p("Archive/two.txt")).unwrap();
    a.sync().await;
    assert_eq!(
        a.state().base["New/one.txt"].id,
        id,
        "same server file, moved"
    );
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[
            ("Archive/", ""),
            ("Archive/two.txt", "2"),
            ("New/", ""),
            ("New/one.txt", "1")
        ])
    );
    assert_eq!(
        b.trashed(),
        Vec::<String>::new(),
        "moved, not deleted and downloaded"
    );
    assert_eq!(b.state().base["New/one.txt"].id, id);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn deletions_go_to_the_trash_on_the_other_side() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "delete", SetupOpts::default()).await;
    mkdirp(a.p("Gone"));
    write(a.p("Gone/x.txt"), "x");
    write(a.p("keep.txt"), "k");
    write(a.p("bye.txt"), "b");
    a.sync().await;
    b.sync().await;
    std::fs::remove_dir_all(b.p("Gone")).unwrap();
    std::fs::remove_file(b.p("bye.txt")).unwrap();
    b.sync().await;
    a.sync().await;
    assert_eq!(tree(&a.dir), map(&[("keep.txt", "k")]));
    assert_eq!(a.trashed_sorted(), vec!["Gone", "bye.txt"]);
    let trash: Vec<Value> = c
        .api
        .json(Method::GET, "/api/trash", None, None)
        .await
        .unwrap();
    assert!(
        trash.iter().any(|t| t["name"] == "bye.txt"),
        "in the server trash"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn edits_on_both_sides_keep_both_copies() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "conflict", SetupOpts::default()).await;
    write(a.p("note.txt"), "base");
    a.sync().await;
    b.sync().await;
    later().await;
    write(a.p("note.txt"), "from a!");
    write(b.p("note.txt"), "from b, longer");
    a.sync().await;
    b.sync().await;
    a.sync().await;
    let ta = tree(&a.dir);
    let tb = tree(&b.dir);
    assert_eq!(ta, tb);
    assert_eq!(ta["note.txt"], "from a!");
    let copy = tb
        .keys()
        .find(|k| k.starts_with("note (conflicted copy "))
        .expect("a conflicted copy");
    assert_eq!(
        tb[copy], "from b, longer",
        "b's version kept as a conflicted copy"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_save_made_while_the_server_copy_of_a_conflict_downloads_is_kept_as_a_copy_too() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "conflict-save", SetupOpts::default()).await;
    write(a.p("note.txt"), "base");
    a.sync().await;
    b.sync().await;
    later().await;
    write(a.p("note.txt"), "from a!");
    write(b.p("note.txt"), "from b, longer");
    a.sync().await;
    // The program on b saves once more while the server's copy is on its way (a long download in real life).
    let note = b.p("note.txt");
    b.engine.api.hooks.write().unwrap().download =
        Some(Arc::new(move |api, id, dest, cancel, progress| {
            let note = note.clone();
            Box::pin(async move {
                api.download_direct(id, &dest, cancel, progress).await?;
                write(&note, "saved again on b during the download");
                Ok(())
            })
        }));
    b.sync().await;
    b.engine.api.hooks.write().unwrap().download = None;
    let tb = tree(&b.dir);
    assert_eq!(tb["note.txt"], "from a!");
    let copies: Vec<&String> = tb
        .iter()
        .filter(|(k, _)| k.starts_with("note (conflicted copy "))
        .map(|(_, v)| v)
        .collect();
    assert_eq!(
        copies,
        vec!["saved again on b during the download"],
        "the later save is kept, not replaced by the download"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn first_sync_of_identical_files_compares_them_instead_of_making_copies() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "compare", SetupOpts::default()).await;
    write(a.p("same.txt"), "identical");
    write(a.p("diff.txt"), "version A");
    a.sync().await;
    write(b.p("same.txt"), "identical");
    write(b.p("diff.txt"), "version B");
    b.sync().await;
    let tb = tree(&b.dir);
    assert_eq!(tb.keys().filter(|k| k.starts_with("same")).count(), 1);
    assert_eq!(tb["diff.txt"], "version A");
    assert!(tb.keys().any(|k| k.starts_with("diff (conflicted copy ")));
}

fn big_buffer(len: usize, fill: u8, head: &[u8], tail: &[u8]) -> Vec<u8> {
    let mut v = vec![fill; len];
    v[..head.len()].copy_from_slice(head);
    let n = v.len();
    v[n - tail.len()..].copy_from_slice(tail);
    v
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn large_files_go_up_and_down_in_chunks() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "large", SetupOpts::default()).await;
    let big = big_buffer(9 * 1024 * 1024 + 123, 7, b"start", b"end");
    write(a.p("big.bin"), &big);
    a.sync().await;
    b.sync().await;
    assert!(std::fs::read(b.p("big.bin")).unwrap() == big);
}

fn refuse() -> SetupOpts {
    SetupOpts {
        confirm: Some(Arc::new(|_| false)),
        ..Default::default()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mass_deletions_ask_first_and_no_puts_the_files_back() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "mass", refuse()).await;
    mkdirp(a.p("Many"));
    for i in 0..120 {
        write(a.p(&format!("Many/f{i}.txt")), i.to_string());
    }
    a.sync().await;
    b.sync().await;
    std::fs::remove_dir_all(b.p("Many")).unwrap();
    b.sync().await;
    assert_eq!(b.confirms(), vec![120]);
    b.sync().await;
    assert_eq!(names_here(b.p("Many")).len(), 120, "downloaded again");
    a.sync().await;
    assert_eq!(names_here(a.p("Many")).len(), 120);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn deleting_well_under_half_of_the_files_at_once_asks_too() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "mass-part", refuse()).await;
    mkdirp(a.p("Many"));
    mkdirp(a.p("Rest"));
    for i in 0..100 {
        write(a.p(&format!("Many/f{i}.txt")), i.to_string());
    }
    for i in 0..150 {
        write(a.p(&format!("Rest/f{i}.txt")), i.to_string());
    }
    a.sync().await;
    b.sync().await;
    for i in 0..5 {
        std::fs::remove_file(b.p(&format!("Rest/f{i}.txt"))).unwrap();
    }
    b.sync().await;
    assert_eq!(
        b.confirms(),
        Vec::<usize>::new(),
        "a few files: no question"
    );
    // 100 of 245 files: a folder on a disk that was unplugged looks like this.
    std::fs::remove_dir_all(b.p("Many")).unwrap();
    b.sync().await;
    assert_eq!(b.confirms(), vec![100]);
    b.sync().await;
    assert_eq!(
        names_here(b.p("Many")).len(),
        100,
        "\"Keep the files\": downloaded again"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn server_side_rename_and_selective_sync() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "remote", SetupOpts::default()).await;
    mkdirp(a.p("Photos"));
    mkdirp(a.p("Work"));
    write(a.p("Photos/p.jpg"), "jpg");
    write(a.p("Work/w.txt"), "w");
    a.sync().await;
    let st = a.state();
    c.api
        .move_node(
            st.base["Work/w.txt"].id.unwrap(),
            st.base["Photos"].id.unwrap(),
            "renamed.txt",
        )
        .await
        .unwrap();
    a.sync().await;
    assert_eq!(
        tree(&a.dir),
        map(&[
            ("Photos/", ""),
            ("Photos/p.jpg", "jpg"),
            ("Photos/renamed.txt", "w"),
            ("Work/", "")
        ])
    );
    assert_eq!(a.trashed(), Vec::<String>::new());

    a.engine.set_excluded(vec!["Photos".into()]);
    a.sync().await;
    assert_eq!(
        tree(&a.dir),
        map(&[("Work/", "")]),
        "excluded folder removed here only"
    );
    assert!(
        names(&c.api, a.state().root_id)
            .await
            .contains(&"Photos".to_string()),
        "still on the server"
    );
    a.engine.set_excluded(vec![]);
    a.sync().await;
    assert_eq!(read(a.p("Photos/renamed.txt")), "w");
}

fn keep_state() -> SyncState {
    SyncState {
        root_id: 1,
        root: None,
        base: HashMap::from([(
            "keep.txt".to_string(),
            Entry {
                dir: false,
                id: Some(5),
                etag: Some("e".into()),
                size: 1,
                mtime: 1,
                ..Default::default()
            },
        )]),
        folders: HashMap::new(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn no_server_offline_nothing_touched() {
    let _g = SERIAL.lock().await;
    let tmp = tempdir("cloudy-offline-");
    write(tmp.path().join("keep.txt"), "k");
    let mut o = EngineOptions::new(
        Api::new("http://127.0.0.1:9", "token"),
        tmp.path().into(),
        1,
        no_save(),
        refusing_trash(),
    );
    o.live = false;
    o.state = Some(keep_state());
    let engine = SyncEngine::new(o);
    engine.sync().await;
    engine.stop(false).await;
    assert_eq!(engine.status().phase, Phase::Offline);
    assert_eq!(read(tmp.path().join("keep.txt")), "k");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sync_folder_missing_stops_instead_of_deleting_on_the_server() {
    let _g = SERIAL.lock().await;
    let deleted = Arc::new(AtomicBool::new(false));
    let api = Api::new("http://127.0.0.1:9", "token");
    let d = deleted.clone();
    api.hooks.write().unwrap().trash = Some(Arc::new(move |_, _| {
        d.store(true, Ordering::SeqCst);
        Box::pin(async { Ok(()) })
    }));
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let root = std::env::temp_dir().join(format!("cloudy-missing-{stamp}"));
    let mut o = EngineOptions::new(
        api,
        root,
        1,
        no_save(),
        Arc::new(|_| Box::pin(async { Ok(()) })),
    );
    o.live = false;
    let mut st = keep_state();
    st.base = HashMap::from([("a.txt".to_string(), st.base["keep.txt"].clone())]);
    o.state = Some(st);
    let engine = SyncEngine::new(o);
    engine.sync().await;
    engine.stop(false).await;
    let s = engine.status();
    assert_eq!(s.phase, Phase::Error);
    assert!(s.error.unwrap_or_default().contains("Folder not found"));
    assert!(!deleted.load(Ordering::SeqCst));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn paths_the_scan_cannot_read_are_left_alone_on_the_server() {
    use std::os::unix::fs::PermissionsExt;
    let (_g, c) = server!();
    skip_if!(!symlinks_allowed(), "this account may not create symlinks");
    let Setup { a, b, .. } = setup(&c, "unknown", SetupOpts::default()).await;
    mkdirp(a.p("Photos"));
    write(a.p("Photos/p.txt"), "p");
    mkdirp(a.p("Locked"));
    write(a.p("Locked/l.txt"), "l");
    write(a.p("note.txt"), "n");
    a.sync().await;

    // Photos moved to an external disk and replaced by a symlink; Locked made unreadable: neither is "deleted".
    let elsewhere = tempdir("cloudy-elsewhere-");
    std::fs::rename(a.p("Photos"), elsewhere.path().join("Photos")).unwrap();
    symlink_dir(&elsewhere.path().join("Photos"), &a.p("Photos")).unwrap();
    std::fs::set_permissions(a.p("Locked"), std::fs::Permissions::from_mode(0o000)).unwrap();
    let locked = std::fs::read_dir(a.p("Locked")).is_err();
    let problems = a.sync().await;
    std::fs::set_permissions(a.p("Locked"), std::fs::Permissions::from_mode(0o755)).unwrap();
    if locked {
        assert!(
            problems.iter().any(|p| p.path == "Locked"),
            "unreadable folder is reported"
        );
    }
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[
            ("Locked/", ""),
            ("Locked/l.txt", "l"),
            ("Photos/", ""),
            ("Photos/p.txt", "p"),
            ("note.txt", "n")
        ]),
        "still all on the server"
    );
    // readable again: back to normal, nothing lost
    a.sync().await;
    assert_eq!(a.trashed(), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_second_spelling_of_a_name_on_the_server_does_not_delete_the_local_file() {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "case", SetupOpts::default()).await;
    write(a.p("Photo.jpg"), "one");
    a.sync().await;
    let dup = c.api.mkdir(folder.id, "photo.jpg").await.unwrap(); // the web app allows it; macOS/Windows cannot hold both
    let mut o = EngineOptions::new(
        c.api.clone(),
        a.dir.clone(),
        folder.id,
        no_save(),
        refusing_trash(),
    );
    o.live = false;
    o.platform = Some("darwin".into());
    o.state = Some(a.state());
    let engine = SyncEngine::new(o);
    engine.sync().await;
    assert_eq!(
        engine.status().phase,
        Phase::Idle,
        "{:?}",
        engine.status().error
    );
    assert!(
        engine
            .problems()
            .iter()
            .any(|p| p.path.to_lowercase() == "photo.jpg"),
        "the duplicate is reported"
    );
    assert_eq!(read(a.p("Photo.jpg")), "one");
    let n = names(&c.api, folder.id).await;
    assert_eq!(
        n.iter().filter(|x| x.to_lowercase() == "photo.jpg").count(),
        2,
        "nothing removed on the server"
    );
    c.api.trash(dup.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn network_errors_mean_offline_and_nothing_is_touched() {
    let _g = SERIAL.lock().await;
    let tmp = tempdir("cloudy-netfail-");
    write(tmp.path().join("keep.txt"), "k");
    let api = Api::new("https://cloud.example", "token");
    api.hooks.write().unwrap().request = Some(Arc::new(|_, _| Fake::Fail));
    let mut o = EngineOptions::new(api, tmp.path().into(), 1, no_save(), refusing_trash());
    o.live = false;
    o.state = Some(keep_state());
    let engine = SyncEngine::new(o);
    engine.sync().await;
    engine.stop(false).await;
    assert_eq!(engine.status().phase, Phase::Offline);
    assert_eq!(read(tmp.path().join("keep.txt")), "k");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn live_events_a_stream_that_goes_silent_ends_instead_of_hanging() {
    let _g = SERIAL.lock().await;
    // A server that sends one comment block and then nothing, keeping the connection open.
    let app = axum::Router::new().route(
        "/api/events",
        axum::routing::get(|| async {
            let stream = futures::stream::once(async {
                Ok::<_, std::io::Error>(bytes::Bytes::from_static(b"retry: 5000\n\n"))
            })
            .chain(futures::stream::pending());
            axum::response::Response::builder()
                .header("content-type", "text/event-stream")
                .body(axum::body::Body::from_stream(stream))
                .unwrap()
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await });
    let api = Api::new(&format!("http://{addr}"), "t");
    let t0 = Instant::now();
    let token = tokio_util::sync::CancellationToken::new();
    let r = api.events(|| {}, &token, Duration::from_millis(300)).await;
    assert!(matches!(r, Err(Error::Network(_))), "{r:?}");
    assert!(t0.elapsed() < Duration::from_secs(5));
    server.abort();
}

use futures::StreamExt as _;

fn fail_uploads(api: &Arc<Api>, f: impl Fn(&str) -> Option<Error> + Send + Sync + 'static) {
    let f = Arc::new(f);
    api.hooks.write().unwrap().upload = Some(Arc::new(
        move |api, parent, name, file, size, cancel, progress| {
            let f = f.clone();
            Box::pin(async move {
                if let Some(e) = f(&name) {
                    return Err(e);
                }
                api.upload_direct(parent, &name, &file, size, cancel, progress)
                    .await
            })
        },
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn storage_full_on_one_upload_does_not_stop_the_downloads_of_the_same_cycle() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(
        &c,
        "quota",
        SetupOpts {
            no_batch: true,
            ..Default::default()
        },
    )
    .await;
    write(a.p("from-a.txt"), "a");
    a.sync().await;
    write(b.p("from-b.txt"), "b");
    fail_uploads(&b.engine.api, |_| {
        Some(Error::api(507, "Storage quota exceeded"))
    });
    let problems = b.sync().await; // asserts phase idle, not "error"
    assert!(
        problems
            .iter()
            .any(|p| p.path == "from-b.txt" && p.message.to_lowercase().contains("quota"))
    );
    assert_eq!(read(b.p("from-a.txt")), "a", "downloaded anyway");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_deleted_on_the_server_while_a_file_was_added_to_it_here_comes_back_with_that_file()
 {
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "trashed-parent", SetupOpts::default()).await;
    mkdirp(a.p("Proj"));
    write(a.p("Proj/old.txt"), "old");
    a.sync().await;
    c.api
        .trash(a.state().base["Proj"].id.unwrap())
        .await
        .unwrap();
    write(a.p("Proj/new.txt"), "new");
    assert_eq!(a.sync().await, vec![]);
    a.sync().await;
    assert_eq!(names(&c.api, folder.id).await, vec!["Proj"]);
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[("Proj/", ""), ("Proj/new.txt", "new")]),
        "the new file reached the server"
    );
    assert_eq!(
        a.trashed(),
        vec!["Proj/old.txt"],
        "the file deleted on the server went to the trash here"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_conflicts_on_the_same_file_in_the_same_second_keep_every_copy() {
    use chrono::TimeZone;
    let (_g, c) = server!();
    let fixed = Arc::new(|| {
        chrono::Local
            .with_ymd_and_hms(2026, 11, 4, 12, 0, 0)
            .unwrap()
    });
    let Setup { a, b, .. } = setup(
        &c,
        "conflict-twice",
        SetupOpts {
            now: Some(fixed),
            ..Default::default()
        },
    )
    .await;
    write(a.p("note.txt"), "base");
    a.sync().await;
    b.sync().await;
    for round in ["1", "2"] {
        later().await;
        write(a.p("note.txt"), format!("a{round}"));
        write(b.p("note.txt"), format!("from b, round {round}"));
        a.sync().await;
        b.sync().await;
    }
    let tb = tree(&b.dir);
    let mut copies: Vec<&String> = tb
        .iter()
        .filter(|(k, _)| k.starts_with("note (conflicted copy "))
        .map(|(_, v)| v)
        .collect();
    copies.sort();
    assert_eq!(copies, vec!["from b, round 1", "from b, round 2"]);
    assert_eq!(tb["note.txt"], "a2");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_short_download_never_replaces_the_local_file() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "short", SetupOpts::default()).await;
    write(a.p("doc.txt"), "first version");
    a.sync().await;
    b.sync().await;
    later().await;
    write(a.p("doc.txt"), "second version, longer");
    a.sync().await;
    b.engine.api.hooks.write().unwrap().download = Some(Arc::new(|_, _, dest, _, _| {
        Box::pin(async move {
            write(&dest, "second"); // cut off, but "successful"
            Ok(())
        })
    }));
    let problems = b.sync().await;
    assert!(problems.iter().any(|p| p.path == "doc.txt"), "reported");
    assert_eq!(
        read(b.p("doc.txt")),
        "first version",
        "not replaced by the short copy"
    );
    b.engine.api.hooks.write().unwrap().download = None;
    b.sync().await;
    assert_eq!(read(b.p("doc.txt")), "second version, longer");
}

/// Runs `f` once, right after the engine's next local scan.
fn after_next_scan(engine: &Arc<SyncEngine>, f: impl Fn() + Send + Sync + 'static) {
    let f = Arc::new(f);
    let weak = Arc::downgrade(engine);
    engine.hooks.lock().unwrap().after_scan = Some(Arc::new(move || {
        let f = f.clone();
        let weak = weak.clone();
        Box::pin(async move {
            if let Some(e) = weak.upgrade() {
                e.hooks.lock().unwrap().after_scan = None;
            }
            f();
        })
    }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_deleted_on_the_server_is_not_removed_here_when_a_file_was_added_to_it_during_the_cycle()
 {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "late-add", SetupOpts::default()).await;
    mkdirp(a.p("Gone"));
    write(a.p("Gone/x.txt"), "x");
    a.sync().await;
    b.sync().await;
    std::fs::remove_dir_all(b.p("Gone")).unwrap();
    b.sync().await;
    let late = a.p("Gone/late.txt");
    after_next_scan(&a.engine, move || write(&late, "written after the scan")); // e.g. saved while files transfer
    a.sync().await;
    assert!(
        !a.trashed().contains(&"Gone".to_string()),
        "the folder was not removed as a whole"
    );
    assert_eq!(read(a.p("Gone/late.txt")), "written after the scan");
    a.sync().await;
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[("Gone/", ""), ("Gone/late.txt", "written after the scan")])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn excluding_a_folder_that_has_changes_not_on_the_server_yet_keeps_it_on_this_computer() {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "exclude-kept", SetupOpts::default()).await;
    mkdirp(a.p("Photos"));
    write(a.p("Photos/p.jpg"), "p");
    mkdirp(a.p("Work"));
    write(a.p("Work/w.txt"), "w");
    a.sync().await;
    write(a.p("Photos/new.jpg"), "not uploaded yet");
    let kept: Arc<Mutex<Vec<String>>> = Arc::default();
    let k = kept.clone();
    a.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Kept(f) = ev {
            k.lock().unwrap().push(f.clone());
        }
    }));
    a.engine.set_excluded(vec!["Photos".into(), "Work".into()]);
    a.sync().await;
    assert_eq!(*kept.lock().unwrap(), vec!["Photos"]);
    assert_eq!(
        a.trashed(),
        vec!["Work"],
        "the unchanged folder is removed here"
    );
    assert_eq!(read(a.p("Photos/new.jpg")), "not uploaded yet");
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["Photos", "Work"],
        "both stay on the server"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_emptied_sync_folder_asks_before_deleting_on_the_server_even_with_few_files() {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "emptied", refuse()).await;
    for n in ["1.txt", "2.txt", "3.txt"] {
        write(a.p(n), n);
    }
    a.sync().await;
    for n in ["1.txt", "2.txt", "3.txt"] {
        std::fs::remove_file(a.p(n)).unwrap();
    }
    a.sync().await;
    assert_eq!(a.confirms(), vec![3]);
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["1.txt", "2.txt", "3.txt"]
    );
    a.sync().await;
    assert_eq!(
        tree(&a.dir).keys().cloned().collect::<Vec<_>>(),
        vec!["1.txt", "2.txt", "3.txt"],
        "copied back"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_listing_that_fails_while_walking_leaves_the_files_in_that_folder_alone() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "walk-404", SetupOpts::default()).await;
    mkdirp(a.p("F"));
    write(a.p("F/one.txt"), "1");
    a.sync().await;
    let fid = a.state().base["F"].id.unwrap();
    a.engine.api.hooks.write().unwrap().node = Some(Arc::new(move |api, id| {
        Box::pin(async move {
            if id == fid {
                Err(Error::api(404, "Not found"))
            } else {
                api.node_direct(id).await
            }
        })
    }));
    a.engine.clear_listings(); // listings are read again
    a.sync().await;
    a.engine.api.hooks.write().unwrap().node = None;
    assert_eq!(a.trashed(), Vec::<String>::new());
    assert_eq!(read(a.p("F/one.txt")), "1");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sync_state_from_another_folder_is_not_applied_to_this_one() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "other-root", SetupOpts::default()).await;
    write(a.p("a.txt"), "a");
    a.sync().await;
    let other = tempdir("cloudy-other-");
    let st = a.state();
    let mut o = EngineOptions::new(
        c.api.clone(),
        other.path().into(),
        st.root_id,
        no_save(),
        refusing_trash(),
    );
    o.live = false;
    o.state = Some(st);
    let engine = SyncEngine::new(o);
    engine.sync().await;
    assert_eq!(
        engine.status().phase,
        Phase::Idle,
        "{:?}",
        engine.status().error
    );
    assert_eq!(
        read(other.path().join("a.txt")),
        "a",
        "downloaded, not deleted on the server"
    );
    b.sync().await;
    assert_eq!(read(b.p("a.txt")), "a");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stop_aborts_a_running_download_at_once_and_does_not_report_it_as_an_error() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "stop", SetupOpts::default()).await;
    write(a.p("slow.bin"), "x");
    a.sync().await;
    let begun = Arc::new(tokio::sync::Notify::new());
    let n = begun.clone();
    b.engine.api.hooks.write().unwrap().download = Some(Arc::new(move |_, _, _, cancel, _| {
        let n = n.clone();
        Box::pin(async move {
            n.notify_one();
            cancel.expect("a signal").cancelled().await;
            Err(Error::Cancelled("aborted".into()))
        })
    }));
    let engine = b.engine.clone();
    let running = tokio::spawn(async move { engine.sync().await });
    begun.notified().await;
    let t0 = Instant::now();
    b.engine.stop(true).await;
    running.await.unwrap();
    assert!(t0.elapsed() < Duration::from_secs(2), "stopped quickly");
    assert_ne!(b.engine.status().phase, Phase::Error);
    let st = b.saved.lock().unwrap().clone().expect("saved once on stop");
    assert!(
        !st.base.contains_key("slow.bin"),
        "the aborted download is not recorded"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_upload_chunk_that_fails_on_the_way_is_retried_from_what_the_server_stored() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "retry", SetupOpts::default()).await;
    let cut = Arc::new(AtomicUsize::new(0));
    let k = cut.clone();
    a.engine.api.hooks.write().unwrap().request = Some(Arc::new(move |m, path| {
        // The first chunk reaches the server, but its answer is lost.
        if *m == Method::PUT
            && path.starts_with("/api/uploads/")
            && k.fetch_add(1, Ordering::SeqCst) == 0
        {
            return Fake::LoseAnswer;
        }
        Fake::Pass
    }));
    let big = big_buffer(9 * 1024 * 1024, 3, b"", b"tail");
    write(a.p("big.bin"), &big);
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(
        cut.load(Ordering::SeqCst),
        2,
        "one retry, then the second (last) chunk"
    );
    b.sync().await;
    assert!(std::fs::read(b.p("big.bin")).unwrap() == big);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_case_only_rename_on_the_server_is_repeated_here_without_a_conflicted_copy() {
    let (_g, c) = server!();
    skip_if!(no_case_fold(), "the temp folder is case-sensitive");
    let Setup { a, folder, .. } = setup(&c, "case-rename", SetupOpts::default()).await;
    write(a.p("Photo.jpg"), "one");
    a.sync().await;
    c.api
        .move_node(
            a.state().base["Photo.jpg"].id.unwrap(),
            folder.id,
            "photo.jpg",
        )
        .await
        .unwrap();
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(names_here(&a.dir), vec!["photo.jpg"]);
    assert_eq!(names(&c.api, folder.id).await, vec!["photo.jpg"]);
    assert_eq!(a.trashed(), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_case_only_rename_here_is_repeated_on_the_server() {
    let (_g, c) = server!();
    skip_if!(no_case_fold(), "the temp folder is case-sensitive");
    let Setup { a, folder, .. } = setup(&c, "case-rename-local", SetupOpts::default()).await;
    write(a.p("report.pdf"), "r");
    a.sync().await;
    std::fs::rename(a.p("report.pdf"), a.p("Report.pdf")).unwrap();
    a.sync().await;
    assert_eq!(names(&c.api, folder.id).await, vec!["Report.pdf"]);
    a.sync().await;
    assert_eq!(names(&c.api, folder.id).await, vec!["Report.pdf"], "stable");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn first_sync_a_local_folder_spelled_differently_from_the_server_folder_is_merged_into_it() {
    let (_g, c) = server!();
    skip_if!(no_case_fold(), "the temp folder is case-sensitive");
    let Setup { a, b, folder } = setup(&c, "case-merge", SetupOpts::default()).await;
    mkdirp(b.p("Docs"));
    write(b.p("Docs/theirs.txt"), "theirs");
    b.sync().await;
    mkdirp(a.p("docs"));
    write(a.p("docs/mine.txt"), "mine");
    for _ in 0..3 {
        assert_eq!(a.sync().await, vec![]);
    }
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["Docs"],
        "one folder on the server, not renamed, nothing trashed"
    );
    assert_eq!(a.trashed(), Vec::<String>::new());
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[
            ("Docs/", ""),
            ("Docs/mine.txt", "mine"),
            ("Docs/theirs.txt", "theirs")
        ])
    );
    assert_eq!(
        tree(&a.dir).keys().cloned().collect::<Vec<_>>(),
        vec!["docs/", "docs/mine.txt", "docs/theirs.txt"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_decomposed_local_name_is_the_same_file_as_the_composed_server_name() {
    let (_g, c) = server!();
    skip_if!(
        no_norm_fold(),
        "the temp folder does not fold Unicode forms"
    );
    let Setup { a, b, folder } = setup(&c, "nfd", SetupOpts::default()).await;
    write(b.p("caf\u{e9}.txt"), "same");
    b.sync().await;
    write(a.p("cafe\u{301}.txt"), "same");
    for _ in 0..2 {
        assert_eq!(a.sync().await, vec![]);
    }
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["caf\u{e9}.txt"],
        "no duplicate, not renamed"
    );
    assert_eq!(a.trashed(), Vec::<String>::new());
}

// Servers from 1.19 store every name composed (NFC). Where the disk keeps both forms (Linux), a decomposed local name
// comes back from the server composed: the file is renamed here once, never uploaded again or duplicated.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_decomposed_local_name_takes_the_servers_composed_spelling_once_where_the_disk_keeps_both_forms()
 {
    let (_g, c) = server!();
    skip_if!(!no_norm_fold(), "the temp folder folds Unicode forms");
    let Setup { a, folder, .. } = setup(&c, "nfd-keep", SetupOpts::default()).await;
    write(a.p("cafe\u{301}.txt"), "same");
    for _ in 0..3 {
        assert_eq!(a.sync().await, vec![]);
    }
    assert_eq!(
        names_here(&a.dir),
        vec!["caf\u{e9}.txt"],
        "renamed to the composed form, no duplicate"
    );
    assert_eq!(names(&c.api, folder.id).await, vec!["caf\u{e9}.txt"]);
    let file = c
        .api
        .node(folder.id)
        .await
        .unwrap()
        .children
        .unwrap()
        .remove(0);
    let versions: Vec<Value> = c
        .api
        .json(
            Method::GET,
            &format!("/api/nodes/{}/versions", file.id),
            None,
            None,
        )
        .await
        .unwrap();
    assert_eq!(versions, Vec::<Value>::new(), "uploaded once");
    assert_eq!(a.trashed(), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_local_symlink_spelled_differently_from_a_server_folder_is_never_written_through() {
    let (_g, c) = server!();
    skip_if!(
        no_case_fold() || !symlinks_allowed(),
        "case-sensitive temp folder or no symlinks"
    );
    let Setup { a, b, .. } = setup(&c, "case-symlink", SetupOpts::default()).await;
    let outside = tempdir("cloudy-outside-");
    symlink_dir(outside.path(), &a.p("Photos")).unwrap();
    mkdirp(b.p("photos"));
    write(b.p("photos/x.txt"), "x");
    b.sync().await;
    a.sync().await;
    assert_eq!(
        names_here(outside.path()),
        Vec::<String>::new(),
        "nothing written outside the sync folder"
    );
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[("photos/", ""), ("photos/x.txt", "x")]),
        "and nothing deleted on the server"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_replaced_by_a_symlink_after_the_scan_is_not_written_through() {
    let (_g, c) = server!();
    skip_if!(!symlinks_allowed(), "no symlinks");
    let Setup { a, b, .. } = setup(&c, "swap-symlink", SetupOpts::default()).await;
    mkdirp(a.p("Sub"));
    a.sync().await;
    b.sync().await;
    write(b.p("Sub/new.txt"), "n");
    b.sync().await;
    let outside = tempdir("cloudy-outside-");
    let (sub, target) = (a.p("Sub"), outside.path().to_path_buf());
    after_next_scan(&a.engine, move || {
        std::fs::remove_dir_all(&sub).unwrap();
        symlink_dir(&target, &sub).unwrap();
    });
    let problems = a.sync().await;
    assert_eq!(
        names_here(outside.path()),
        Vec::<String>::new(),
        "nothing written outside the sync folder"
    );
    assert!(problems.iter().any(|p| p.path == "Sub/new.txt"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edit_on_the_server_of_a_file_spelled_differently_here_is_not_turned_into_a_rename() {
    let (_g, c) = server!();
    skip_if!(no_case_fold(), "the temp folder is case-sensitive");
    let Setup { a, b, folder } = setup(&c, "case-edit", SetupOpts::default()).await;
    write(b.p("Report.txt"), "v1");
    b.sync().await;
    write(a.p("report.txt"), "v1"); // the same file, already here in another case
    a.sync().await;
    later().await;
    write(b.p("Report.txt"), "v2, edited elsewhere");
    b.sync().await;
    for _ in 0..2 {
        assert_eq!(a.sync().await, vec![]);
    }
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["Report.txt"],
        "the server spelling is kept"
    );
    assert_eq!(names_here(&a.dir), vec!["report.txt"]);
    assert_eq!(read(a.p("report.txt")), "v2, edited elsewhere");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_interrupted_first_sync_keeps_the_server_spelling_of_a_folder_spelled_differently_here()
{
    let (_g, c) = server!();
    skip_if!(no_case_fold(), "the temp folder is case-sensitive");
    let Setup { a, b, folder } = setup(
        &c,
        "case-interrupted",
        SetupOpts {
            no_batch: true,
            ..Default::default()
        },
    )
    .await;
    mkdirp(b.p("Photos"));
    write(b.p("Photos/a.txt"), "aaa");
    b.sync().await;
    mkdirp(a.p("photos"));
    write(a.p("photos/b.txt"), "bbbb");
    fail_uploads(&a.engine.api, |_| {
        Some(Error::Network("fetch failed".into()))
    }); // the network drops mid-cycle
    a.engine.sync().await;
    assert_eq!(a.engine.status().phase, Phase::Offline);
    // The app restarts from what was saved (as after quitting mid-cycle).
    let mut o = EngineOptions::new(
        c.api.clone(),
        a.dir.clone(),
        folder.id,
        no_save(),
        refusing_trash(),
    );
    o.live = false;
    o.state = Some(a.state());
    let again = SyncEngine::new(o);
    for _ in 0..2 {
        again.sync().await;
        assert_eq!(
            again.status().phase,
            Phase::Idle,
            "{:?}",
            again.status().error
        );
    }
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["Photos"],
        "not renamed to \"photos\""
    );
    let photos = c
        .api
        .node(folder.id)
        .await
        .unwrap()
        .children
        .unwrap()
        .into_iter()
        .find(|c| c.name == "Photos")
        .unwrap();
    assert_eq!(names(&c.api, photos.id).await, vec!["a.txt", "b.txt"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_two_levels_up_replaced_by_a_symlink_after_the_scan_gets_nothing_created_through_it()
 {
    let (_g, c) = server!();
    skip_if!(!symlinks_allowed(), "no symlinks");
    let Setup { a, b, .. } = setup(&c, "swap-symlink-deep", SetupOpts::default()).await;
    mkdirp(a.p("Top/Sub"));
    a.sync().await;
    b.sync().await;
    write(b.p("Top/Sub/new.txt"), "n");
    b.sync().await;
    let outside = tempdir("cloudy-outside-");
    let (top, target) = (a.p("Top"), outside.path().to_path_buf());
    after_next_scan(&a.engine, move || {
        std::fs::remove_dir_all(&top).unwrap();
        symlink_dir(&target, &top).unwrap();
    });
    let problems = a.sync().await;
    assert_eq!(
        names_here(outside.path()),
        Vec::<String>::new(),
        "no folders or files created at the link target"
    );
    assert!(problems.iter().any(|p| p.path == "Top/Sub/new.txt"));
}

/// An API that answers only the root listing (for state_fits_server).
fn fake_root(children: &[(i64, &str, bool, &str)]) -> Arc<Api> {
    let api = Api::new("http://127.0.0.1:9", "t");
    let kids: Vec<RemoteNode> = children
        .iter()
        .map(|(id, name, dir, etag)| RemoteNode {
            id: *id,
            name: name.to_string(),
            is_dir: *dir,
            etag: etag.to_string(),
            parent_id: Some(1),
            ..Default::default()
        })
        .collect();
    api.hooks.write().unwrap().node = Some(Arc::new(move |_, _| {
        let kids = kids.clone();
        Box::pin(async move {
            Ok(Listing {
                node: RemoteNode {
                    id: 1,
                    is_dir: true,
                    etag: "r".into(),
                    ..Default::default()
                },
                children: Some(kids),
            })
        })
    }));
    api
}

fn saved_state(children: &[(i64, &str, bool, &str)]) -> SyncState {
    SyncState {
        root_id: 1,
        root: None,
        base: children
            .iter()
            .map(|(id, name, dir, etag)| {
                (
                    name.to_string(),
                    Entry {
                        dir: *dir,
                        id: Some(*id),
                        etag: Some(etag.to_string()),
                        ..Default::default()
                    },
                )
            })
            .collect(),
        folders: HashMap::from([(
            String::new(),
            Folder {
                id: 1,
                etag: "r".into(),
                children: children
                    .iter()
                    .map(|(id, name, dir, etag)| Child {
                        id: *id,
                        name: name.to_string(),
                        is_dir: *dir,
                        etag: etag.to_string(),
                        ..Default::default()
                    })
                    .collect(),
            },
        )]),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn signing_in_again_a_state_that_still_fits_the_server_is_kept_one_from_a_reset_server_is_not()
 {
    let before: [(i64, &str, bool, &str); 3] = [
        (2, "Photos", true, "p"),
        (3, "Work", true, "w"),
        (4, "notes.txt", false, "n"),
    ];
    let state = saved_state(&before);
    let fits = |c: &[(i64, &str, bool, &str)], s: &SyncState| {
        let api = fake_root(c);
        let s = s.clone();
        async move { state_fits_server(&api, Some(&s)).await.unwrap() }
    };
    assert!(fits(&before, &state).await, "unchanged");
    assert!(
        fits(
            &[(2, "Photos", true, "p2"), (3, "Jobs", true, "w"), before[2]],
            &state
        )
        .await,
        "a folder edited and one renamed meanwhile"
    );
    assert!(
        fits(
            &[before[0], before[1], before[2], (9, "New", true, "x")],
            &state
        )
        .await,
        "something added"
    );
    // Reset server, account recreated: ids start again and now name other things.
    assert!(!fits(&[(2, "Work", true, "a"), (3, "Photos", true, "b")], &state).await);
    assert!(
        !fits(
            &[
                (2, "Photos", true, "a"),
                (3, "Work", true, "b"),
                (4, "notes", true, "c")
            ],
            &state
        )
        .await,
        "an id that changed between file and folder"
    );
    assert!(!fits(&[], &state).await, "empty server");
    assert!(
        !fits(&[(4, "notes.txt", false, "other")], &state).await,
        "same name, new content id"
    );
    assert!(
        fits(
            &[],
            &SyncState {
                root_id: 1,
                ..Default::default()
            }
        )
        .await,
        "nothing synced yet"
    );
    assert!(
        !fits(
            &before,
            &SyncState {
                root_id: 1,
                root: None,
                base: state.base.clone(),
                folders: HashMap::new()
            }
        )
        .await,
        "no listing to compare with"
    );
}

// ---------------------------------------------------------------- watcher, incremental scans, own writes

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_the_watcher_local_changes_are_synced_by_reading_only_the_folders_that_changed() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "watch", SetupOpts::default()).await;
    for i in 0..20 {
        mkdirp(a.p(&format!("F{i}")));
        write(a.p(&format!("F{i}/x.txt")), format!("x{i}"));
    }
    a.sync().await;
    start_engine(&a.engine).await;
    let synced = |want: Vec<(&'static str, &'static str)>| {
        let b = &b;
        async move {
            b.sync().await;
            let t = tree(&b.dir);
            want.iter().all(|(k, v)| {
                if *v == "<gone>" {
                    !t.contains_key(*k)
                } else {
                    t.get(*k).map(String::as_str) == Some(*v)
                }
            })
        }
    };

    write(a.p("F3/new.txt"), "new");
    wait_for("new file uploaded", || synced(vec![("F3/new.txt", "new")])).await;
    let ls = a.engine.last_scan();
    assert!(!ls.full, "an incremental scan");
    assert!(ls.read <= 3, "read {} of {} folders", ls.read, ls.dirs);

    later().await;
    write(a.p("F4/x.txt"), "edited");
    wait_for("edit uploaded", || synced(vec![("F4/x.txt", "edited")])).await;

    mkdirp(a.p("New/Sub"));
    write(a.p("New/Sub/deep.txt"), "deep");
    wait_for("new nested folder uploaded", || {
        synced(vec![("New/Sub/deep.txt", "deep")])
    })
    .await;

    std::fs::rename(a.p("F5"), a.p("Renamed")).unwrap();
    wait_for("folder rename", || {
        synced(vec![("Renamed/x.txt", "x5"), ("F5/x.txt", "<gone>")])
    })
    .await;

    std::fs::remove_dir_all(a.p("F6")).unwrap();
    wait_for("folder deletion", || synced(vec![("F6/x.txt", "<gone>")])).await;
    assert_eq!(a.engine.problems(), vec![]);
    a.engine.stop(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_engines_own_downloads_do_not_start_another_cycle() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "echo", SetupOpts::default()).await;
    write(a.p("one.txt"), "1");
    a.sync().await;
    b.sync().await;
    start_engine(&a.engine).await;
    mkdirp(b.p("Dir"));
    write(b.p("Dir/two.txt"), "2");
    write(b.p("one.txt"), "one, edited");
    b.sync().await;
    a.engine.schedule(0); // what the server's live event does
    wait_for("downloads", || {
        let ok = tree(&a.dir).get("Dir/two.txt").map(String::as_str) == Some("2")
            && a.engine.status().phase == Phase::Idle;
        async move { ok }
    })
    .await;
    assert_eq!(read(a.p("one.txt")), "one, edited");
    let after = a.engine.cycles();
    tokio::time::sleep(Duration::from_secs(4)).await; // the watcher's events for those writes arrive meanwhile
    assert_eq!(a.engine.cycles(), after, "no cycle for its own writes");

    // A real edit right after is still seen.
    later().await;
    write(a.p("Dir/two.txt"), "two, edited by the user");
    wait_for("user edit uploaded", || async {
        b.sync().await;
        tree(&b.dir).get("Dir/two.txt").map(String::as_str) == Some("two, edited by the user")
    })
    .await;
    a.engine.stop(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn when_the_watcher_fails_every_cycle_reads_the_whole_folder_again() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "watch-failed", SetupOpts::default()).await;
    mkdirp(a.p("D"));
    start_engine(&a.engine).await;
    a.engine.watcher_failed();
    write(a.p("D/f.txt"), "f");
    wait_for("cycle after the failure", || {
        let (s, l) = (a.engine.status(), a.engine.last_scan());
        async move { s.phase == Phase::Idle && l.full && l.read == l.dirs }
    })
    .await;
    a.engine.schedule(0);
    wait_for("uploaded", || async {
        names(&c.api, a.engine.root_id)
            .await
            .contains(&"D".to_string())
    })
    .await;
    a.engine.stop(false).await;
}

async fn server_has_hashes(api: &Arc<Api>, id: i64) -> bool {
    api.node(id)
        .await
        .unwrap()
        .children
        .unwrap_or_default()
        .iter()
        .any(|c| c.sha256.is_some())
}

fn count_downloads(api: &Arc<Api>) -> Arc<AtomicUsize> {
    let n = Arc::new(AtomicUsize::new(0));
    let k = n.clone();
    api.hooks.write().unwrap().download = Some(Arc::new(move |api, id, dest, cancel, progress| {
        k.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move { api.download_direct(id, &dest, cancel, progress).await })
    }));
    n
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn files_that_are_the_same_on_both_sides_are_not_downloaded_when_the_server_knows_their_hash()
{
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "hash", SetupOpts::default()).await;
    write(a.p("same.txt"), "same content");
    write(a.p("differs.txt"), "version A");
    a.sync().await;
    skip_if!(
        !server_has_hashes(&c.api, a.engine.root_id).await,
        "a server before 1.16"
    );
    later().await;
    write(b.p("same.txt"), "same content"); // already there (another copy, other time)
    write(b.p("differs.txt"), "version B"); // same size, other content
    let downloads = count_downloads(&b.engine.api);
    b.sync().await;
    assert_eq!(
        downloads.load(Ordering::SeqCst),
        1,
        "only the file that differs"
    );
    let t = tree(&b.dir);
    assert_eq!(t["same.txt"], "same content");
    assert_eq!(t["differs.txt"], "version A");
    assert_eq!(
        t.values().filter(|v| *v == "version B").count(),
        1,
        "ours kept as a conflicted copy"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn many_folders_deleted_at_once_are_synced_in_one_go() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "many-deletes", SetupOpts::default()).await;
    for i in 0..150 {
        mkdirp(a.p(&format!("Top/D{i}")));
        write(a.p(&format!("Top/D{i}/f.txt")), i.to_string());
    }
    write(a.p("Top/keep.txt"), "keep");
    a.sync().await;
    b.sync().await;
    for i in 0..150 {
        std::fs::remove_dir_all(a.p(&format!("Top/D{i}"))).unwrap();
    }
    a.sync().await;
    assert_eq!(a.confirms(), vec![150], "asked once for the 150 files");
    b.sync().await;
    assert_eq!(tree(&b.dir), map(&[("Top/", ""), ("Top/keep.txt", "keep")]));
    assert_eq!(a.state().base.len(), 2, "base holds only what is left");
}

#[test]
fn the_state_is_stored_compactly_and_reads_back_the_same_also_the_older_form() {
    let state = SyncState {
        root_id: 7,
        root: Some("/x".into()),
        base: HashMap::from([
            (
                "a".to_string(),
                Entry {
                    dir: true,
                    id: Some(2),
                    size: 0,
                    mtime: 0,
                    ino: Some(11),
                    ..Default::default()
                },
            ),
            (
                "a/f.txt".to_string(),
                Entry {
                    dir: false,
                    id: Some(3),
                    etag: Some("e".into()),
                    rmtime: Some("m".into()),
                    size: 5,
                    mtime: 9,
                    ino: Some(12),
                    lname: Some("F.txt".into()),
                },
            ),
            (
                "new".to_string(),
                Entry {
                    dir: false,
                    size: 1,
                    mtime: 2,
                    ..Default::default()
                },
            ),
        ]),
        folders: HashMap::from([
            (
                String::new(),
                Folder {
                    id: 7,
                    etag: "r".into(),
                    children: vec![Child {
                        id: 2,
                        name: "a".into(),
                        is_dir: true,
                        size: 0,
                        etag: "x".into(),
                        mtime: "t".into(),
                        sha256: None,
                    }],
                },
            ),
            (
                "a".to_string(),
                Folder {
                    id: 2,
                    etag: "x".into(),
                    children: vec![Child {
                        id: 3,
                        name: "f.txt".into(),
                        is_dir: false,
                        size: 5,
                        etag: "e".into(),
                        mtime: "m".into(),
                        sha256: Some("abc".into()),
                    }],
                },
            ),
        ]),
    };
    let packed: Value =
        serde_json::from_str(&serde_json::to_string(&pack_state(&state)).unwrap()).unwrap();
    assert_eq!(unpack_state(&packed), Some(state.clone()));
    let plain = serde_json::to_string(&state).unwrap();
    assert!(
        (packed.to_string().len() as f64) < plain.len() as f64 * 0.75,
        "{} vs {}",
        packed.to_string().len(),
        plain.len()
    );
    assert_eq!(
        unpack_state(&serde_json::from_str(&plain).unwrap()),
        Some(state),
        "version 1 file"
    );
    assert_eq!(unpack_state(&Value::Null), None);
    assert_eq!(
        unpack_state(&json!({ "v": 2, "rootId": 1, "base": 5, "folders": {} })),
        None,
        "damaged"
    );
}

async fn list_path(api: &Arc<Api>, root: i64, p: &str) -> Vec<String> {
    let mut id = root;
    for n in p.split('/') {
        id = api
            .node(id)
            .await
            .unwrap()
            .children
            .unwrap()
            .into_iter()
            .find(|c| c.name == n)
            .unwrap()
            .id;
    }
    names(api, id).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_folders_swapped_by_renames_while_the_watcher_runs_nothing_is_deleted_on_the_server() {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "swap", SetupOpts::default()).await;
    mkdirp(a.p("A/x"));
    mkdirp(a.p("B/x"));
    write(a.p("A/x/f1.txt"), "one");
    write(a.p("B/x/f2.txt"), "two");
    a.sync().await;
    start_engine(&a.engine).await;
    std::fs::rename(a.p("A"), a.p("T")).unwrap();
    std::fs::rename(a.p("B"), a.p("A")).unwrap();
    std::fs::rename(a.p("T"), a.p("B")).unwrap();
    let swapped = || async {
        list_path(&c.api, folder.id, "A/x").await == ["f2.txt"]
            && list_path(&c.api, folder.id, "B/x").await == ["f1.txt"]
    };
    wait_for("swap synced", swapped).await;
    later().await;
    write(a.p("A/x/f2.txt"), "two, edited"); // an edit in a folder whose path was cached
    wait_for("edit synced", || async {
        let (s, l) = (a.engine.status(), a.engine.last_scan());
        s.phase == Phase::Idle && !l.full && swapped().await
    })
    .await;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(list_path(&c.api, folder.id, "A/x").await, vec!["f2.txt"]);
    assert_eq!(
        list_path(&c.api, folder.id, "B/x").await,
        vec!["f1.txt"],
        "f1 still on the server"
    );
    a.engine.stop(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_excluded_while_a_cycle_reads_the_server_is_not_deleted_on_the_server() {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "exclude-race", SetupOpts::default()).await;
    mkdirp(a.p("Keep"));
    for i in 0..5 {
        write(a.p(&format!("Keep/f{i}.txt")), format!("f{i}"));
    }
    for i in 0..20 {
        write(a.p(&format!("other{i}.txt")), format!("o{i}"));
    }
    a.sync().await;
    let keep_id = c
        .api
        .node(folder.id)
        .await
        .unwrap()
        .children
        .unwrap()
        .into_iter()
        .find(|c| c.name == "Keep")
        .unwrap()
        .id;
    c.api.mkdir(keep_id, "sub").await.unwrap(); // changes Keep's etag, so the next walk lists it
    let fired = Arc::new(AtomicBool::new(false));
    let (f, weak) = (fired.clone(), Arc::downgrade(&a.engine));
    a.engine.api.hooks.write().unwrap().node = Some(Arc::new(move |api, id| {
        let (f, weak) = (f.clone(), weak.clone());
        Box::pin(async move {
            let out = api.node_direct(id).await;
            if id == keep_id
                && !f.swap(true, Ordering::SeqCst)
                && let Some(e) = weak.upgrade()
            {
                e.set_excluded(vec!["Keep".into()]); // unticked in Settings right now
            }
            out
        })
    }));
    a.sync().await;
    assert!(fired.load(Ordering::SeqCst));
    assert!(
        names(&c.api, folder.id).await.contains(&"Keep".to_string()),
        "Keep is still on the server"
    );
    a.sync().await; // the next cycle removes it here (unchanged), as excluding does
    assert!(
        names(&c.api, folder.id).await.contains(&"Keep".to_string()),
        "and still on the server"
    );
    assert_eq!(a.trashed(), vec!["Keep"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn badges_new_items_wait_synced_ones_are_synced_problems_show_up_to_the_top_ignored_and_excluded_have_none()
 {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "badges", SetupOpts::default()).await;
    mkdirp(a.p("Docs/Deep"));
    mkdirp(a.p("Off"));
    write(a.p("Docs/Deep/note.txt"), "note");
    write(a.p(".DS_Store"), "ignored");
    assert_eq!(a.engine.badge("Docs/Deep/note.txt"), Some(Badge::Syncing)); // not synced yet
    let seen: Arc<Mutex<HashSet<String>>> = Arc::default();
    let during: Arc<Mutex<Vec<Option<Badge>>>> = Arc::default();
    let (s, d, weak) = (seen.clone(), during.clone(), Arc::downgrade(&a.engine));
    a.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Badges(Some(paths)) = ev {
            s.lock().unwrap().extend(paths.iter().cloned());
            if paths.iter().any(|p| p == "Docs/Deep/note.txt")
                && let Some(e) = weak.upgrade()
            {
                d.lock().unwrap().push(e.badge("Docs"));
            }
        }
    }));
    assert_eq!(a.sync().await, vec![]);
    assert!(
        during.lock().unwrap().contains(&Some(Badge::Syncing)),
        "its folders show \"syncing\" while it is uploaded"
    );
    for p in ["Docs/Deep/note.txt", "Docs/Deep", "Docs", ""] {
        assert!(
            seen.lock().unwrap().contains(p),
            "a change is announced for \"{p}\""
        );
    }
    for p in ["", "Docs", "Docs/Deep", "Docs/Deep/note.txt", "Off"] {
        assert_eq!(a.engine.badge(p), Some(Badge::Synced), "{p}");
    }
    assert_eq!(a.engine.badge(".DS_Store"), None);
    use unicode_normalization::UnicodeNormalization;
    let nfd: String = "Docs/Deep/NOTE.TXT".nfd().collect();
    assert_eq!(
        a.engine.badge(&nfd),
        Some(if a.engine.case_insensitive() {
            Badge::Synced
        } else {
            Badge::Syncing
        })
    );

    // A name the server refuses: the file and every folder above it show the problem.
    write(a.p("Docs/Deep/ trailing.txt"), "x");
    a.sync().await;
    assert!(!a.engine.problems().is_empty());
    assert_eq!(
        a.engine.badge("Docs/Deep/ trailing.txt"),
        Some(Badge::Error)
    );
    assert_eq!(a.engine.badge("Docs"), Some(Badge::Error));
    assert_eq!(a.engine.badge(""), Some(Badge::Error));
    assert_eq!(a.engine.badge("Off"), Some(Badge::Synced));
    std::fs::remove_file(a.p("Docs/Deep/ trailing.txt")).unwrap();
    a.sync().await;
    assert_eq!(a.engine.badge("Docs"), Some(Badge::Synced));

    a.engine.set_excluded(vec!["Off".into()]);
    assert_eq!(a.engine.badge("Off"), None);
    a.engine.stop(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn badges_a_refused_name_shows_its_problem_while_the_rest_of_the_pass_still_runs() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "badges-early", SetupOpts::default()).await;
    mkdirp(a.p("Docs"));
    write(a.p("Docs/ refused.txt"), "x");
    write(a.p("other.txt"), "other");
    // While other.txt uploads (the same pass), what does the file manager get for the refused name and its folders?
    // (the refused file, its folder, the sync folder)
    type Seen = Vec<(Option<Badge>, Option<Badge>, Option<Badge>)>;
    let during: Arc<Mutex<Seen>> = Arc::default();
    let announced: Arc<Mutex<HashSet<String>>> = Arc::default();
    let n = announced.clone();
    a.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Badges(Some(paths)) = ev {
            n.lock().unwrap().extend(paths.iter().cloned());
        }
    }));
    let look = {
        let (d, n, weak) = (during.clone(), announced.clone(), Arc::downgrade(&a.engine));
        move || {
            if let Some(e) = weak.upgrade() {
                d.lock().unwrap().push((
                    e.badge("Docs/ refused.txt"),
                    e.badge("Docs"),
                    e.badge(""),
                ));
                assert!(
                    n.lock().unwrap().contains("Docs/ refused.txt"),
                    "the problem is announced before the pass ends"
                );
            }
        }
    };
    let l = look.clone();
    a.engine.api.hooks.write().unwrap().upload = Some(Arc::new(
        move |api, parent, name, file, size, cancel, progress| {
            l();
            Box::pin(async move {
                api.upload_direct(parent, &name, &file, size, cancel, progress)
                    .await
            })
        },
    ));
    a.engine.api.hooks.write().unwrap().upload_batch = Some(Arc::new(move |api, files, cancel| {
        look();
        Box::pin(async move { api.upload_batch_direct(files, cancel).await })
    }));
    a.sync().await;
    let during = during.lock().unwrap().clone();
    assert!(!during.is_empty(), "other.txt was uploaded");
    for (file, folder, top) in during {
        assert_eq!(file, Some(Badge::Error), "the refused file");
        assert_eq!(folder, Some(Badge::Error), "its folder");
        assert_eq!(top, Some(Badge::Error), "the sync folder");
    }
    // Renamed to a good name: the problem goes at the end of that pass, as before.
    std::fs::rename(a.p("Docs/ refused.txt"), a.p("Docs/fine.txt")).unwrap();
    {
        let mut hooks = a.engine.api.hooks.write().unwrap();
        hooks.upload = None;
        hooks.upload_batch = None;
    }
    a.sync().await;
    assert_eq!(a.engine.badge("Docs"), Some(Badge::Synced));
    assert_eq!(a.engine.badge(""), Some(Badge::Synced));
    a.engine.stop(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn badges_a_renamed_file_and_a_folder_already_on_both_sides_are_announced_once_synced() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "badges-moves", SetupOpts::default()).await;
    mkdirp(a.p("Empty"));
    write(a.p("a.txt"), "a");
    a.sync().await;

    // Renamed here: the file manager asks for the new name at once ("syncing"); the move must announce it.
    std::fs::rename(a.p("a.txt"), a.p("b.txt")).unwrap();
    assert_eq!(a.engine.badge("b.txt"), Some(Badge::Syncing));
    let seen: Arc<Mutex<HashSet<Option<String>>>> = Arc::default();
    let s = seen.clone();
    a.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Badges(paths) = ev {
            match paths {
                None => {
                    s.lock().unwrap().insert(None);
                }
                Some(p) => s.lock().unwrap().extend(p.iter().cloned().map(Some)),
            }
        }
    }));
    a.sync().await;
    assert_eq!(a.engine.badge("b.txt"), Some(Badge::Synced));
    assert!(
        seen.lock().unwrap().contains(&Some("b.txt".into())),
        "the new name is announced"
    );

    // A folder that exists on both sides but not in the state (a re-linked folder): recorded, and announced.
    mkdirp(b.p("Empty"));
    assert_eq!(b.engine.badge("Empty"), Some(Badge::Syncing));
    let seen_b: Arc<Mutex<HashSet<String>>> = Arc::default();
    let s = seen_b.clone();
    b.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Badges(Some(p)) = ev {
            s.lock().unwrap().extend(p.iter().cloned());
        }
    }));
    b.sync().await;
    assert_eq!(b.engine.badge("Empty"), Some(Badge::Synced));
    assert!(
        seen_b.lock().unwrap().contains("Empty"),
        "the recorded folder is announced"
    );
    a.engine.stop(false).await;
    b.engine.stop(false).await;
}

// ---------------------------------------------------------------- retries, server errors, touched files, pausing

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn failed_passes_leave_one_retry_pending_and_wait_longer_each_time_a_pass_that_works_starts_over()
 {
    let _g = SERIAL.lock().await;
    let tmp = tempdir("cloudy-retry-");
    let online = Arc::new(AtomicBool::new(false));
    let api = Api::new("https://cloud.example", "token");
    let on = online.clone();
    api.hooks.write().unwrap().request = Some(Arc::new(move |_, _| {
        if !on.load(Ordering::SeqCst) {
            return Fake::Fail;
        }
        let body = json!({ "node": { "id": 1, "name": "root", "isDir": true, "size": 0, "etag": "e", "mtime": "", "parentId": null }, "children": [] });
        Fake::Respond(200, body.to_string())
    }));
    let mut o = EngineOptions::new(api, tmp.path().into(), 1, no_save(), refusing_trash());
    o.live = false;
    let engine = SyncEngine::new(o);
    // Offline: the periodic check, every reconnect of the live events and every file event fail one after the other.
    for wait in [30_000, 60_000, 120_000, 240_000, 300_000, 300_000] {
        engine.sync().await;
        assert_eq!(engine.status().phase, Phase::Offline);
        assert_eq!(
            engine.pending_retry(),
            Some(wait),
            "one retry, not one more per failed pass"
        );
    }
    online.store(true, Ordering::SeqCst);
    engine.sync().await; // "Sync now", waking up, a change: not held back by the wait
    assert_eq!(
        engine.status().phase,
        Phase::Idle,
        "{:?}",
        engine.status().error
    );
    assert_eq!(
        engine.pending_retry(),
        None,
        "nothing to retry after a pass that worked"
    );
    online.store(false, Ordering::SeqCst);
    engine.sync().await;
    assert_eq!(
        engine.pending_retry(),
        Some(30_000),
        "the next failure starts with the short wait"
    );
    engine.stop(false).await;
    assert_eq!(
        engine.pending_retry(),
        None,
        "stop() leaves no retry behind"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_server_error_for_one_file_is_that_files_problem_the_others_are_synced_and_it_is_tried_again()
 {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(
        &c,
        "one-500",
        SetupOpts {
            no_batch: true,
            ..Default::default()
        },
    )
    .await;
    for n in ["one.txt", "bad.txt", "two.txt"] {
        write(a.p(n), n);
    }
    fail_uploads(&a.engine.api, |name| {
        (name == "bad.txt").then(|| Error::api(500, "Internal error"))
    });
    let problems = a.sync().await; // asserts phase idle: the cycle was not stopped
    assert_eq!(
        problems,
        vec![problem("bad.txt", "Internal error")],
        "listed with its path"
    );
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[("one.txt", "one.txt"), ("two.txt", "two.txt")]),
        "the other files went up"
    );
    a.engine.api.hooks.write().unwrap().upload = None;
    assert_eq!(a.sync().await, vec![], "tried again by the next pass");
    b.sync().await;
    assert_eq!(read(b.p("bad.txt")), "bad.txt");

    // File after file answered like that: the server is unwell, and the pass stops as it does for a restarting one.
    for i in 0..30 {
        write(a.p(&format!("more{i}.txt")), i.to_string());
    }
    let tried = Arc::new(AtomicUsize::new(0));
    let t = tried.clone();
    fail_uploads(&a.engine.api, move |_| {
        t.fetch_add(1, Ordering::SeqCst);
        Some(Error::api(500, "Internal error"))
    });
    a.engine.sync().await;
    assert_eq!(a.engine.status().phase, Phase::Error);
    let n = tried.load(Ordering::SeqCst);
    assert!((5..30).contains(&n), "stopped after {n} files");
    tried.store(0, Ordering::SeqCst);
    let t = tried.clone();
    fail_uploads(&a.engine.api, move |_| {
        t.fetch_add(1, Ordering::SeqCst);
        Some(Error::api(503, "Service unavailable"))
    });
    a.engine.sync().await;
    assert_eq!(a.engine.status().phase, Phase::Error);
    let n = tried.load(Ordering::SeqCst);
    assert!(n <= 6, "a 503 stops at once ({n} uploads were running)");
    a.engine.api.hooks.write().unwrap().upload = None;
    assert_eq!(a.sync().await, vec![]);
    a.engine.stop(false).await;
}

/// Counts what the engine sends: single uploads, batches and the files in them.
#[derive(Default)]
struct Sent {
    single: AtomicUsize,
    batches: AtomicUsize,
    batched: AtomicUsize,
}

impl Sent {
    fn get(&self) -> (usize, usize, usize) {
        (
            self.single.load(Ordering::SeqCst),
            self.batches.load(Ordering::SeqCst),
            self.batched.load(Ordering::SeqCst),
        )
    }
}

fn count_uploads(api: &Arc<Api>) -> Arc<Sent> {
    let n = Arc::new(Sent::default());
    let (k1, k2) = (n.clone(), n.clone());
    let mut h = api.hooks.write().unwrap();
    h.upload = Some(Arc::new(
        move |api, parent, name, file, size, cancel, progress| {
            k1.single.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                api.upload_direct(parent, &name, &file, size, cancel, progress)
                    .await
            })
        },
    ));
    h.upload_batch = Some(Arc::new(move |api, entries, cancel| {
        k2.batches.fetch_add(1, Ordering::SeqCst);
        k2.batched.fetch_add(entries.len(), Ordering::SeqCst);
        Box::pin(async move { api.upload_batch_direct(entries, cancel).await })
    }));
    n
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_whose_time_alone_changed_is_not_uploaded_again_when_the_server_knows_its_hash() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(
        &c,
        "touch",
        SetupOpts {
            no_batch: true,
            ..Default::default()
        },
    )
    .await;
    let file = a.p("doc.txt");
    write(&file, "the same content");
    a.sync().await;
    skip_if!(
        !server_has_hashes(&c.api, a.engine.root_id).await,
        "a server before 1.16"
    );
    let etag = a.state().base["doc.txt"].etag.clone();
    let sent = count_uploads(&a.engine.api);

    set_mtime(&file, SystemTime::now() - Duration::from_secs(86_400)); // touched, or restored from a backup
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(
        sent.get().0,
        0,
        "nothing uploaded: no new version on the server"
    );
    let mtime = cloudy_core::fsx::lstat(&file).unwrap().mtime;
    assert_eq!(
        a.state().base["doc.txt"].mtime,
        mtime,
        "the new time is noted"
    );
    assert_eq!(a.state().base["doc.txt"].etag, etag);
    let on_server = c
        .api
        .node(a.engine.root_id)
        .await
        .unwrap()
        .children
        .unwrap()
        .into_iter()
        .find(|c| c.name == "doc.txt")
        .unwrap();
    assert_eq!(Some(on_server.etag), etag, "the server file is untouched");
    a.sync().await;
    assert_eq!(sent.get().0, 0, "and it is not looked at again");

    // Other content of the same size is an edit like any other.
    write(&file, "THE SAME CONTENT");
    set_mtime(&file, SystemTime::now());
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(sent.get().0, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pausing_while_the_folders_are_read_nothing_is_renamed_deleted_or_asked_and_the_status_says_paused()
 {
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "pause-scan", SetupOpts::default()).await;
    for n in ["old.txt", "mine.txt", "keep.txt"] {
        write(a.p(n), n);
    }
    a.sync().await;
    b.sync().await;
    let after: Arc<Mutex<Vec<Phase>>> = Arc::default(); // status changes after the pause
    let rec = after.clone();
    a.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Status(s) = ev {
            rec.lock().unwrap().push(s.phase);
        }
    }));
    let pause_after_scan = || {
        let (weak, after) = (Arc::downgrade(&a.engine), after.clone());
        after_next_scan(&a.engine, move || {
            if let Some(e) = weak.upgrade() {
                e.pause(); // the user chooses Pause right now
            }
            after.lock().unwrap().clear();
        });
    };
    let not_paused = || {
        after
            .lock()
            .unwrap()
            .iter()
            .filter(|p| **p != Phase::Paused)
            .count()
    };

    // Renamed on the server (by b) and another file renamed here: this cycle would repeat both on the other side.
    std::fs::rename(b.p("old.txt"), b.p("new.txt")).unwrap();
    b.sync().await;
    std::fs::rename(a.p("mine.txt"), a.p("mine2.txt")).unwrap();
    pause_after_scan();
    a.engine.sync().await;
    assert_eq!(a.engine.status().phase, Phase::Paused);
    assert_eq!(not_paused(), 0, "the status stays \"paused\"");
    assert_eq!(
        tree(&a.dir).keys().cloned().collect::<Vec<_>>(),
        vec!["keep.txt", "mine2.txt", "old.txt"],
        "nothing renamed here"
    );
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["keep.txt", "mine.txt", "new.txt"],
        "nothing renamed on the server"
    );
    a.engine.resume();
    a.sync().await;
    assert_eq!(
        tree(&a.dir).keys().cloned().collect::<Vec<_>>(),
        vec!["keep.txt", "mine2.txt", "new.txt"],
        "after resuming, both renames are repeated"
    );
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["keep.txt", "mine2.txt", "new.txt"]
    );

    // Everything deleted on the server: this cycle would ask "delete them here too?" and then delete.
    b.sync().await;
    for n in ["keep.txt", "mine2.txt", "new.txt"] {
        std::fs::remove_file(b.p(n)).unwrap();
    }
    b.sync().await;
    assert_eq!(names(&c.api, folder.id).await, Vec::<String>::new());
    pause_after_scan();
    a.engine.sync().await;
    assert_eq!(a.engine.status().phase, Phase::Paused);
    assert_eq!(not_paused(), 0);
    assert_eq!(
        a.confirms(),
        Vec::<usize>::new(),
        "no question while paused"
    );
    assert_eq!(a.trashed(), Vec::<String>::new(), "nothing deleted");
    assert_eq!(
        tree(&a.dir).keys().cloned().collect::<Vec<_>>(),
        vec!["keep.txt", "mine2.txt", "new.txt"]
    );
    a.engine.resume();
    a.sync().await;
    assert_eq!(a.confirms(), vec![3], "asked once syncing goes on");
    assert_eq!(a.trashed_sorted(), vec!["keep.txt", "mine2.txt", "new.txt"]);
    a.engine.stop(false).await;
}

// ---------------------------------------------------------------- small files in batches (servers from 2.3)

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn many_small_files_go_up_in_batches_not_one_request_each() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "batch", SetupOpts::default()).await;
    skip_if!(
        c.api.batch_limits(None).await.unwrap().is_none(),
        "a server before 2.3"
    );
    let mut want = BTreeMap::new();
    for d in ["one", "two", "two/deep"] {
        mkdirp(a.p(d));
        want.insert(format!("{d}/"), String::new());
    }
    for i in 0..150 {
        let p = format!("{}/f{i}.txt", ["one", "two", "two/deep"][i % 3]);
        write(a.p(&p), format!("content {i}"));
        want.insert(p, format!("content {i}"));
    }
    write(a.p("big.bin"), vec![7u8; 9 * 1024 * 1024]); // over the batch limit: on its own
    let sent = count_uploads(&a.engine.api);
    assert_eq!(a.sync().await, vec![]);
    let (single, batches, batched) = sent.get();
    assert_eq!(batched, 150, "every small file went in a batch");
    assert!((1..=2).contains(&batches), "{batches} batch request(s)");
    assert_eq!(single, 1, "only the big file went on its own");
    assert_eq!(
        a.state().base.values().filter(|e| !e.dir).count(),
        151,
        "all noted as synced"
    );
    b.sync().await;
    let mut got = tree(&b.dir);
    got.remove("big.bin");
    assert_eq!(got, want);
    assert_eq!(a.sync().await, vec![], "nothing left to do");
    let (single, batches, _) = sent.get();
    assert!(batches + single <= 3, "and nothing sent again");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_server_without_batches_gets_the_files_one_by_one_and_is_not_asked_again_in_that_pass() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "batch-404", SetupOpts::default()).await;
    let batch_calls = Arc::new(AtomicUsize::new(0));
    let k = batch_calls.clone();
    a.engine.api.hooks.write().unwrap().request = Some(Arc::new(move |m, path| {
        if *m == Method::GET && path == "/api/me" {
            return Fake::Respond(200, json!({ "id": "admin", "rootId": 1, "uploadBatch": { "files": 500, "bytes": 8 * 1024 * 1024 } }).to_string());
        }
        if path == "/api/uploads/batch" {
            k.fetch_add(1, Ordering::SeqCst);
            return Fake::Respond(404, r#"{"error":"Not found"}"#.into());
        }
        Fake::Pass
    }));
    for i in 0..12 {
        write(a.p(&format!("f{i}.txt")), format!("x{i}"));
    }
    let sent = count_uploads(&a.engine.api);
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(batch_calls.load(Ordering::SeqCst), 1, "tried once");
    assert_eq!(sent.get().0, 12, "then each file on its own");
    assert_eq!(
        a.engine.api.batch_limits_direct(None).await.unwrap(),
        None,
        "remembered as a server without batches"
    );
    b.sync().await;
    assert_eq!(tree(&b.dir).len(), 12);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_the_server_refuses_inside_a_batch_is_that_files_problem_the_others_are_synced() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "batch-refused", SetupOpts::default()).await;
    skip_if!(
        c.api.batch_limits(None).await.unwrap().is_none(),
        "a server before 2.3"
    );
    for n in ["one.txt", "bad.txt", "two.txt"] {
        write(a.p(n), n);
    }
    a.engine.api.hooks.write().unwrap().upload_batch = Some(Arc::new(|api, entries, cancel| {
        Box::pin(async move {
            let keep: Vec<_> = entries
                .iter()
                .filter(|e| e.name != "bad.txt")
                .cloned()
                .collect();
            let mut results = api.upload_batch_direct(keep, cancel).await?.into_iter();
            Ok(entries
                .iter()
                .map(|e| {
                    if e.name == "bad.txt" {
                        BatchResult::Refused {
                            status: 409,
                            error: "A folder with that name exists".into(),
                        }
                    } else {
                        results.next().unwrap()
                    }
                })
                .collect())
        })
    }));
    let problems = a.sync().await;
    assert_eq!(
        problems,
        vec![problem("bad.txt", "A folder with that name exists")]
    );
    assert!(
        !a.state().base.contains_key("bad.txt"),
        "not noted as synced"
    );
    b.sync().await;
    assert_eq!(
        tree(&b.dir),
        map(&[("one.txt", "one.txt"), ("two.txt", "two.txt")])
    );
    a.engine.api.hooks.write().unwrap().upload_batch = None;
    assert_eq!(a.sync().await, vec![], "tried again by the next pass");
    b.sync().await;
    assert_eq!(read(b.p("bad.txt")), "bad.txt");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn touched_files_are_not_uploaded_again_in_a_batch_either() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "batch-touch", SetupOpts::default()).await;
    skip_if!(
        c.api.batch_limits(None).await.unwrap().is_none(),
        "a server before 2.3"
    );
    for i in 0..5 {
        write(a.p(&format!("f{i}.txt")), format!("same {i}"));
    }
    a.sync().await;
    skip_if!(
        !server_has_hashes(&c.api, a.engine.root_id).await,
        "a server before 1.16"
    );
    let sent = count_uploads(&a.engine.api);
    let when = SystemTime::now() - Duration::from_secs(86_400);
    for i in 0..5 {
        set_mtime(a.p(&format!("f{i}.txt")), when);
    }
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(sent.get(), (0, 0, 0), "nothing sent");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn transfers_progress_while_a_download_runs_cancel_keeps_the_file_off_this_computer_until_retry()
 {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "cancel", SetupOpts::default()).await;
    write(a.p("big.bin"), vec![7u8; 300_000]);
    write(a.p("small.txt"), "small");
    a.sync().await;
    let big_id = c
        .api
        .node(a.engine.root_id)
        .await
        .unwrap()
        .children
        .unwrap()
        .into_iter()
        .find(|n| n.name == "big.bin")
        .unwrap()
        .id;
    let begun = Arc::new(tokio::sync::Notify::new());
    let n = begun.clone();
    b.engine.api.hooks.write().unwrap().download =
        Some(Arc::new(move |api, id, dest, cancel, progress| {
            let n = n.clone();
            Box::pin(async move {
                if id != big_id {
                    return api.download_direct(id, &dest, cancel, progress).await;
                }
                if let Some(p) = &progress {
                    p(100_000);
                }
                n.notify_one();
                cancel.expect("a signal").cancelled().await;
                Err(Error::Cancelled("Cancelled".into()))
            })
        }));
    let engine = b.engine.clone();
    let running = tokio::spawn(async move { engine.sync().await });
    begun.notified().await;
    let during = b.engine.transfers(100);
    let big = during
        .active
        .iter()
        .find(|t| t.path == "big.bin")
        .expect("big.bin is active");
    assert!(!big.up);
    assert_eq!(big.size, 300_000);
    assert_eq!(big.done, 100_000);
    assert!(b.engine.cancel_transfer("big.bin"));
    running.await.unwrap();
    assert_eq!(b.engine.status().phase, Phase::Idle);
    assert_eq!(
        b.engine
            .problems()
            .iter()
            .map(|x| x.path.clone())
            .collect::<Vec<_>>(),
        vec!["big.bin"],
        "listed as not synced"
    );
    let after = b.engine.transfers(100);
    assert_eq!(
        after
            .failed
            .iter()
            .map(|t| (t.path.clone(), t.state))
            .collect::<Vec<_>>(),
        vec![("big.bin".to_string(), TransferState::Cancelled)]
    );
    assert_eq!(
        after
            .done
            .list
            .iter()
            .map(|t| t.path.clone())
            .collect::<Vec<_>>(),
        vec!["small.txt"]
    );
    assert!(!exists(b.p("big.bin")), "nothing half-written");
    assert!(
        names_here(&b.dir)
            .iter()
            .all(|n| !n.starts_with(".cloudy-tmp")),
        "no temp file left"
    );

    // Another pass leaves it alone; Retry fetches it.
    b.sync().await;
    assert!(!exists(b.p("big.bin")));
    b.engine.api.hooks.write().unwrap().download = None;
    b.engine.retry_transfers(Some("big.bin"));
    b.sync().await;
    assert_eq!(std::fs::metadata(b.p("big.bin")).unwrap().len(), 300_000);
    let end = b.engine.transfers(100);
    assert!(end.failed.is_empty());
    let mut done: Vec<String> = end.done.list.iter().map(|t| t.path.clone()).collect();
    done.sort();
    assert_eq!(done, vec!["big.bin", "small.txt"]);
    b.engine.clear_completed();
    assert_eq!(b.engine.transfers(100).done.count, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_inside_a_synced_folder_can_be_turned_off_it_leaves_this_computer_only() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "sub-exclude", SetupOpts::default()).await;
    mkdirp(a.p("Projects/App"));
    mkdirp(a.p("Projects/Archive 2024"));
    write(a.p("Projects/readme.txt"), "r");
    write(a.p("Projects/App/main.ts"), "m");
    write(a.p("Projects/Archive 2024/old.txt"), "o");
    a.sync().await;
    b.sync().await;
    b.engine.set_excluded(vec!["Projects/Archive 2024".into()]);
    b.sync().await;
    assert_eq!(
        b.trashed(),
        vec!["Projects/Archive 2024"],
        "only the subfolder left this computer"
    );
    assert_eq!(
        tree(&b.dir),
        map(&[
            ("Projects/", ""),
            ("Projects/App/", ""),
            ("Projects/App/main.ts", "m"),
            ("Projects/readme.txt", "r")
        ])
    );
    let s = b.engine.summary(&["Projects".into()]);
    assert_eq!(
        s.sub["Projects"]["App"].items, 1,
        "numbers for an opened folder"
    );
    assert!(!s.sub["Projects"]["readme.txt"].dir);
    assert!(!s.sub["Projects"].contains_key("Archive 2024"));
    // the rest keeps syncing both ways, the turned-off folder is left alone on the server
    write(a.p("Projects/Archive 2024/older.txt"), "x");
    write(a.p("Projects/App/more.ts"), "y");
    a.sync().await;
    b.sync().await;
    assert_eq!(read(b.p("Projects/App/more.ts")), "y");
    assert!(!exists(b.p("Projects/Archive 2024")));
    a.sync().await;
    assert_eq!(
        read(a.p("Projects/Archive 2024/old.txt")),
        "o",
        "nothing deleted on the server"
    );
    // turned on again: it comes back
    b.engine.set_excluded(vec![]);
    b.sync().await;
    assert_eq!(read(b.p("Projects/Archive 2024/older.txt")), "x");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stop_syncing_with_remove_the_files_synced_files_go_to_the_trash_files_not_on_the_server_stay()
 {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "stop-remove", SetupOpts::default()).await;
    mkdirp(a.p("Docs/Deep"));
    mkdirp(a.p("Photos"));
    write(a.p("Docs/a.txt"), "a");
    write(a.p("Docs/Deep/b.txt"), "b");
    write(a.p("Photos/p.jpg"), "p");
    write(a.p("top.txt"), "t");
    a.sync().await;
    later().await;
    write(a.p("Docs/a.txt"), "edited, not uploaded");
    write(a.p("Docs/Deep/new.txt"), "new");
    a.engine.stop(false).await;
    let left = a.engine.remove_local_copies().await;
    assert_eq!((left.changed, left.refused), (2, 0));
    assert_eq!(
        tree(&a.dir),
        map(&[
            ("Docs/", ""),
            ("Docs/a.txt", "edited, not uploaded"),
            ("Docs/Deep/", ""),
            ("Docs/Deep/new.txt", "new")
        ])
    );
    assert_eq!(
        a.trashed_sorted(),
        vec!["Docs/Deep/b.txt", "Photos", "top.txt"]
    );
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["Docs", "Photos", "top.txt"],
        "nothing changed on the server"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ignore_rules_left_out_both_ways_nothing_deleted_when_a_rule_is_added_compared_when_it_is_removed()
 {
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "ignore", SetupOpts::default()).await;
    mkdirp(a.p("web/node_modules/react"));
    write(a.p("web/node_modules/react/index.js"), "r");
    write(a.p("web/app.js"), "app");
    write(a.p("notes.tmp"), "tmp");
    write(a.p("keep.txt"), "k");
    a.sync().await;
    b.sync().await; // b has no rules: gets everything
    assert_eq!(read(b.p("web/node_modules/react/index.js")), "r");
    // a adds rules for things already synced: they stay on both sides, and are no longer synced
    a.engine
        .set_ignore(vec!["node_modules/".into(), "*.tmp".into()]);
    a.sync().await;
    assert_eq!(a.trashed(), Vec::<String>::new());
    assert_eq!(read(a.p("notes.tmp")), "tmp");
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["keep.txt", "notes.tmp", "web"],
        "nothing deleted on the server"
    );
    assert_eq!(
        a.engine.ignored_here().get("node_modules/").map(|h| h.1),
        Some(1)
    );
    assert_eq!(a.engine.ignored_here().get("*.tmp").map(|h| h.0), Some(1));
    // new ignored items are not uploaded; ignored items on the server are not downloaded
    write(a.p("more.tmp"), "m");
    write(b.p("from-b.tmp"), "b");
    later().await;
    write(a.p("notes.tmp"), "edited here, not uploaded");
    b.sync().await;
    a.sync().await;
    assert_eq!(
        names(&c.api, folder.id).await,
        vec!["from-b.tmp", "keep.txt", "notes.tmp", "web"]
    );
    assert!(!exists(a.p("from-b.tmp")), "not downloaded");
    assert_eq!(a.engine.ignored_here().get("*.tmp").map(|h| h.0), Some(2));
    // the rule goes: compared like a first sync (same content → nothing; different → both kept)
    a.engine.set_ignore(vec![]);
    a.sync().await;
    assert_eq!(read(a.p("from-b.tmp")), "b");
    assert_eq!(read(a.p("web/node_modules/react/index.js")), "r");
    let top = names_here(&a.dir);
    assert!(
        top.contains(&"more.tmp".into())
            && top.contains(&"notes.tmp".into())
            && top.iter().any(|n| n.starts_with("notes (conflicted copy")),
        "{top:?}"
    );
    assert_eq!(a.trashed(), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn speed_limits_hold_real_uploads_and_downloads_to_the_limit() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "speed", SetupOpts::default()).await;
    let data = vec![7u8; 3 << 20]; // 3 MiB
    write(a.p("big.bin"), &data);
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            UPLOAD_LIMIT.set(0.0);
            DOWNLOAD_LIMIT.set(0.0);
        }
    }
    let _reset = Reset;
    UPLOAD_LIMIT.set((2 << 20) as f64); // 2 MiB/s: ~1 s after the first second's worth
    let t0 = Instant::now();
    a.sync().await;
    let up = t0.elapsed();
    DOWNLOAD_LIMIT.set((2 << 20) as f64);
    let t0 = Instant::now();
    b.sync().await;
    let down = t0.elapsed();
    assert!(up >= Duration::from_millis(900), "upload took {up:?}");
    assert!(down >= Duration::from_millis(900), "download took {down:?}");
    assert!(std::fs::read(b.p("big.bin")).unwrap() == data);
}

#[allow(dead_code)]
fn _unused(_: PathBuf) {}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_deleted_on_the_server_that_holds_ignored_items_here_keeps_them_and_does_not_loop()
{
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "ignore-del", SetupOpts::default()).await;
    mkdirp(a.p("Proj/Sub"));
    write(a.p("Proj/x.txt"), "x");
    write(a.p("Proj/Sub/y.txt"), "y");
    a.sync().await;
    b.sync().await;
    a.engine.set_ignore(vec!["*.tmp".into()]);
    write(a.p("Proj/Sub/cache.tmp"), "never synced");
    a.sync().await;
    std::fs::remove_dir_all(b.p("Proj")).unwrap();
    b.sync().await;
    let problems = a.sync().await;
    assert_eq!(
        read(a.p("Proj/Sub/cache.tmp")),
        "never synced",
        "never deleted"
    );
    assert_eq!(a.trashed_sorted(), vec!["Proj/Sub/y.txt", "Proj/x.txt"]);
    assert!(problems.iter().any(|p| p.path == "Proj"), "{problems:?}");
    // no loop: the next passes leave it alone (the folder comes back on the server, without the ignored item)
    a.sync().await;
    a.sync().await;
    assert_eq!(a.trashed_sorted(), vec!["Proj/Sub/y.txt", "Proj/x.txt"]);
    assert!(exists(a.p("Proj/Sub/cache.tmp")));
    assert!(names(&c.api, folder.id).await.contains(&"Proj".to_string()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_deleted_here_keeps_its_excluded_subfolder_on_the_server() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "excl-del", SetupOpts::default()).await;
    mkdirp(a.p("Proj/Archive"));
    write(a.p("Proj/x.txt"), "x");
    write(a.p("Proj/Archive/old.txt"), "old");
    a.sync().await;
    b.sync().await;
    b.engine.set_excluded(vec!["Proj/Archive".into()]);
    b.sync().await;
    assert!(!exists(b.p("Proj/Archive")));
    std::fs::remove_dir_all(b.p("Proj")).unwrap();
    b.sync().await;
    let proj = a.state().base["Proj"].id.unwrap();
    assert_eq!(
        names(&c.api, proj).await,
        vec!["Archive"],
        "only the synced file went"
    );
    a.sync().await;
    assert_eq!(
        tree(&a.dir),
        map(&[
            ("Proj/", ""),
            ("Proj/Archive/", ""),
            ("Proj/Archive/old.txt", "old")
        ])
    );
    b.sync().await;
    b.sync().await;
    assert_eq!(names(&c.api, proj).await, vec!["Archive"]);
}

#[tokio::test]
async fn an_excluded_folder_renamed_on_the_server_stays_out() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "excl-ren", SetupOpts::default()).await;
    mkdirp(a.p("Videos"));
    mkdirp(a.p("Proj/Archive"));
    write(a.p("Videos/big.mov"), "movie");
    write(a.p("Proj/Archive/old.txt"), "old");
    a.sync().await;
    b.sync().await;
    b.engine
        .set_excluded(vec!["Videos".into(), "Proj/Archive".into()]);
    b.sync().await;
    assert!(!exists(b.p("Videos")) && !exists(b.p("Proj/Archive")));
    let st = a.state();
    // Renamed on the web, and moved into another folder.
    c.api
        .move_node(st.base["Videos"].id.unwrap(), st.root_id, "Videos 2025")
        .await
        .unwrap();
    c.api
        .move_node(st.base["Proj/Archive"].id.unwrap(), st.root_id, "Archive")
        .await
        .unwrap();
    b.sync().await;
    b.sync().await;
    assert!(
        !exists(b.p("Videos 2025")),
        "the renamed folder was downloaded"
    );
    assert!(!exists(b.p("Archive")), "the moved folder was downloaded");
    let mut ex = b.engine.excluded();
    ex.sort();
    assert_eq!(ex, vec!["Archive".to_string(), "Videos 2025".to_string()]);
    // Nothing was removed on the server.
    assert_eq!(
        names(&c.api, st.base["Proj"].id.unwrap()).await,
        Vec::<String>::new()
    );
    let mut top = names(&c.api, st.root_id).await;
    top.sort();
    assert_eq!(top, vec!["Archive", "Proj", "Videos 2025"]);
}

// ---------------------------------------------------------------- a trash that refuses

fn paths(problems: &[Problem]) -> Vec<&str> {
    let mut v: Vec<&str> = problems.iter().map(|p| p.path.as_str()).collect();
    v.sort();
    v
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_the_trash_refuses_stays_is_listed_and_goes_later_and_is_never_uploaded_again() {
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "no-trash", SetupOpts::default()).await;
    mkdirp(a.p("Folder"));
    write(a.p("Folder/x.txt"), "x");
    write(a.p("gone.txt"), "gone");
    write(a.p("keep.txt"), "keep");
    a.sync().await;
    b.sync().await;
    std::fs::remove_file(a.p("gone.txt")).unwrap();
    std::fs::remove_dir_all(a.p("Folder")).unwrap();
    a.sync().await;
    b.no_trash.store(true, Ordering::SeqCst);
    for _ in 0..3 {
        let before = b.engine.cycles();
        let problems = b.sync().await;
        assert_eq!(paths(&problems), ["Folder", "gone.txt"]);
        for p in &problems {
            assert!(
                p.message.contains("could not be moved to the Trash")
                    && p.message.contains("tries again"),
                "{}",
                p.message
            );
        }
        assert_eq!(b.engine.cycles(), before + 1, "no loop");
        assert_eq!(read(b.p("gone.txt")), "gone");
        assert_eq!(read(b.p("Folder/x.txt")), "x");
        assert_eq!(names(&c.api, folder.id).await, vec!["keep.txt"]);
    }
    assert!(
        !b.engine
            .activity()
            .iter()
            .any(|x| x.kind == "deleted-local"),
        "Activity does not say it went to the Trash"
    );
    b.no_trash.store(false, Ordering::SeqCst);
    assert_eq!(b.sync().await, vec![]);
    assert_eq!(b.trashed_sorted(), vec!["Folder", "gone.txt"]);
    assert_eq!(tree(&b.dir), map(&[("keep.txt", "keep")]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn deletions_the_trash_refused_are_not_asked_about_again() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "no-trash-ask", SetupOpts::default()).await;
    for i in 0..12 {
        write(a.p(&format!("f{i}.txt")), format!("{i}"));
    }
    a.sync().await;
    b.sync().await;
    for i in 0..12 {
        std::fs::remove_file(a.p(&format!("f{i}.txt"))).unwrap();
    }
    a.sync().await;
    b.no_trash.store(true, Ordering::SeqCst);
    assert_eq!(b.sync().await.len(), 12);
    assert_eq!(b.confirms(), vec![12]);
    assert_eq!(b.sync().await.len(), 12);
    assert_eq!(b.sync().await.len(), 12);
    assert_eq!(b.confirms(), vec![12], "asked once");
    b.no_trash.store(false, Ordering::SeqCst);
    assert_eq!(b.sync().await, vec![]);
    assert_eq!(b.confirms(), vec![12]);
    assert!(tree(&b.dir).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turned_off_folder_the_trash_refuses_is_listed_and_tried_again_also_after_a_restart() {
    let (_g, c) = server!();
    let Setup { a, folder, .. } = setup(&c, "no-trash-exclude", SetupOpts::default()).await;
    mkdirp(a.p("Photos"));
    write(a.p("Photos/p.jpg"), "p");
    write(a.p("top.txt"), "t");
    a.sync().await;
    let kept: Arc<Mutex<Vec<String>>> = Arc::default();
    let k = kept.clone();
    a.engine.on(Arc::new(move |ev| {
        if let EngineEvent::Kept(f) = ev {
            k.lock().unwrap().push(f.clone());
        }
    }));
    a.no_trash.store(true, Ordering::SeqCst);
    a.engine.set_excluded(vec!["Photos".into()]);
    for _ in 0..3 {
        let problems = a.sync().await;
        assert_eq!(paths(&problems), ["Photos"]);
        assert!(
            problems[0]
                .message
                .contains("could not be moved to the Trash"),
            "{}",
            problems[0].message
        );
        assert_eq!(read(a.p("Photos/p.jpg")), "p");
    }
    assert!(
        kept.lock().unwrap().is_empty(),
        "no notification saying it has changes"
    );
    // turned on again: it is simply in sync, nothing is transferred
    let before = a.engine.activity().len();
    a.engine.set_excluded(vec![]);
    assert_eq!(a.sync().await, vec![]);
    assert_eq!(a.engine.activity().len(), before);
    // off again, and Cloudy restarted: still tried, and gone once the trash takes it
    a.engine.set_excluded(vec!["Photos".into()]);
    assert_eq!(paths(&a.sync().await), ["Photos"]);
    a.engine.stop(true).await;
    let mut o = EngineOptions::new(
        Api::new(&c.url, &c.token),
        a.dir.clone(),
        folder.id,
        no_save(),
        recording_trash(a.dir.clone(), a.trashed.clone()),
    );
    o.live = false;
    o.excluded = vec!["Photos".into()];
    o.state = Some(a.state());
    let again = SyncEngine::new(o);
    again.sync().await;
    assert_eq!(again.problems(), vec![]);
    assert_eq!(a.trashed(), vec!["Photos"]);
    assert_eq!(tree(&a.dir), map(&[("top.txt", "t")]));
    assert_eq!(names(&c.api, folder.id).await, vec!["Photos", "top.txt"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_deleted_folder_with_ignored_items_stays_whole_while_the_trash_refuses() {
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "no-trash-ignore", SetupOpts::default()).await;
    mkdirp(a.p("Proj"));
    write(a.p("Proj/x.txt"), "x");
    write(a.p("Proj/y.txt"), "y");
    a.sync().await;
    b.sync().await;
    a.engine.set_ignore(vec!["*.tmp".into()]);
    write(a.p("Proj/cache.tmp"), "never synced");
    a.sync().await;
    std::fs::remove_dir_all(b.p("Proj")).unwrap();
    b.sync().await;
    a.no_trash.store(true, Ordering::SeqCst);
    for _ in 0..2 {
        assert_eq!(paths(&a.sync().await), ["Proj"]);
        assert_eq!(read(a.p("Proj/x.txt")), "x");
        assert_eq!(read(a.p("Proj/y.txt")), "y");
        assert_eq!(names(&c.api, folder.id).await, Vec::<String>::new());
    }
    a.no_trash.store(false, Ordering::SeqCst);
    a.sync().await;
    assert_eq!(a.trashed_sorted(), vec!["Proj/x.txt", "Proj/y.txt"]);
    assert_eq!(read(a.p("Proj/cache.tmp")), "never synced");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stop_syncing_with_remove_the_files_counts_what_the_trash_refuses_on_its_own() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "no-trash-stop", SetupOpts::default()).await;
    mkdirp(a.p("Docs"));
    write(a.p("Docs/a.txt"), "a");
    write(a.p("Docs/b.txt"), "b");
    write(a.p("top.txt"), "t");
    a.sync().await;
    later().await;
    write(a.p("top.txt"), "edited, not uploaded");
    a.engine.stop(false).await;
    a.no_trash.store(true, Ordering::SeqCst);
    let left = a.engine.remove_local_copies().await;
    assert_eq!((left.changed, left.refused), (1, 2));
    assert_eq!(read(a.p("Docs/a.txt")), "a");
}

// ---------------------------------------------------------------- moves

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rename_a_folder_and_move_a_file_into_it() {
    let (_g, c) = server!();
    let Setup { a, b, folder } = setup(&c, "rename-into", SetupOpts::default()).await;
    // several, because the order the moves are found in differs from run to run
    for i in 0..6 {
        mkdirp(a.p(&format!("Old{i}/Sub")));
        write(a.p(&format!("Old{i}/in.txt")), format!("in {i}"));
        write(a.p(&format!("file{i}.txt")), format!("file {i}"));
        write(a.p(&format!("deep{i}.txt")), format!("deep {i}"));
        mkdirp(a.p(&format!("Moved{i}")));
        write(a.p(&format!("Moved{i}/m.txt")), format!("m {i}"));
    }
    mkdirp(a.p("P/Old"));
    write(a.p("P/Old/in.txt"), "nested");
    write(a.p("shallow.txt"), "shallow");
    a.sync().await;
    b.sync().await;
    let was = a.state().base;
    let mut moved: Vec<(String, String)> = vec![
        ("P/Old".into(), "P/New".into()),
        ("shallow.txt".into(), "P/New/shallow.txt".into()),
    ];
    for i in 0..6 {
        moved.push((format!("Old{i}"), format!("New{i}")));
        moved.push((format!("file{i}.txt"), format!("New{i}/file{i}.txt")));
        moved.push((format!("deep{i}.txt"), format!("New{i}/Sub/deep{i}.txt")));
        moved.push((format!("Moved{i}"), format!("New{i}/Moved{i}")));
    }
    for (from, to) in &moved {
        std::fs::rename(a.p(from), a.p(to)).unwrap();
    }
    let want = tree(&a.dir);
    for side in [&a, &b] {
        let before = side.engine.activity().len();
        assert_eq!(side.sync().await, vec![]);
        let now = side.state().base;
        for (from, to) in &moved {
            assert_eq!(now[to].id, was[from].id, "{from} -> {to}: the same item");
        }
        let log = side.engine.activity();
        let kinds: Vec<&str> = log[..log.len() - before]
            .iter()
            .map(|x| x.kind.as_str())
            .collect();
        assert!(
            kinds.iter().all(|k| *k == "moved"),
            "nothing made or transferred again: {kinds:?}"
        );
        assert_eq!(side.trashed(), Vec::<String>::new());
        assert_eq!(tree(&side.dir), want);
    }
    let mut top: Vec<String> = (0..6).map(|i| format!("New{i}")).collect();
    top.push("P".into());
    assert_eq!(names(&c.api, folder.id).await, top);
}

// ---------------------------------------------------------------- badges and folder-only rules

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn badges_a_folder_only_rule_hides_folders_not_files_of_that_name() {
    let (_g, c) = server!();
    let Setup { a, .. } = setup(&c, "badge-rule", SetupOpts::default()).await;
    a.engine.set_ignore(vec!["build/".into()]);
    mkdirp(a.p("Docs"));
    mkdirp(a.p("build"));
    write(a.p("build/out.txt"), "never synced");
    write(a.p("Docs/build"), "a file");
    assert_eq!(a.engine.badge("Docs/build"), Some(Badge::Syncing));
    assert_eq!(a.engine.badge("build"), None);
    a.sync().await;
    assert_eq!(a.engine.badge("Docs/build"), Some(Badge::Synced));
    assert_eq!(a.engine.badge("build"), None);
    assert_eq!(a.engine.badge("build/out.txt"), None);
}

// ---------------------------------------------------------------- a server that answers nonsense (no server needed)

/// An Api whose every request is answered by `answer`; the requests it saw.
fn faked(
    answer: impl Fn(&Method, &str) -> Fake + Send + Sync + 'static,
) -> (Arc<Api>, Arc<Mutex<Vec<String>>>) {
    let api = Api::new("http://127.0.0.1:1", "t");
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let s = seen.clone();
    api.hooks.write().unwrap().request = Some(Arc::new(move |m, path| {
        s.lock().unwrap().push(format!("{m} {path}"));
        answer(m, path)
    }));
    (api, seen)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_upload_that_makes_no_progress_or_has_no_chunk_size_fails_instead_of_going_on_for_ever()
{
    let dir = tempdir("cloudy-stuck-");
    write(dir.path().join("f"), "hello");
    for (chunk, received, puts) in [
        ("0", "0", 0),
        ("-5", "0", 0),
        ("4", "0", 1),
        ("4", "99999", 1),
    ] {
        let started = format!("{{\"id\":\"u1\",\"chunkSize\":{chunk}}}");
        let stored = format!("{{\"received\":{received},\"done\":false}}");
        let (api, seen) = faked(move |m, _| match *m {
            Method::POST => Fake::Respond(200, started.clone()),
            Method::PUT => Fake::Respond(200, stored.clone()),
            _ => Fake::Respond(204, String::new()),
        });
        let r = tokio::time::timeout(
            Duration::from_secs(10),
            api.upload(1, "f", &dir.path().join("f"), 5, None, None),
        )
        .await
        .expect("it ends");
        let e = r.expect_err("refused");
        assert!(!e.is_fatal(), "that file's problem only: {e}");
        let seen = seen.lock().unwrap().clone();
        let n = seen.iter().filter(|x| x.starts_with("PUT")).count();
        assert_eq!(n, puts, "chunkSize {chunk}, received {received}: {seen:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_download_stops_past_the_announced_size() {
    let dir = tempdir("cloudy-long-");
    let to = dir.path().join("f");
    let (api, _) = faked(|_, _| Fake::Respond(200, "x".repeat(100)));
    api.download(1, &to, Some(5), None, None)
        .await
        .expect_err("more than announced");
    assert!(std::fs::metadata(&to).map_or(0, |m| m.len()) <= 5);
    api.download(1, &to, Some(100), None, None).await.unwrap();
    assert_eq!(std::fs::metadata(&to).unwrap().len(), 100);
}

/// A small server that sends everything on to `target` (its answer) and counts what it gets itself.
async fn forwarding(target: Option<String>) -> (String, Arc<AtomicUsize>) {
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    let app = axum::Router::new().fallback(move || {
        let (h, target) = (h.clone(), target.clone());
        async move {
            h.fetch_add(1, Ordering::SeqCst);
            match target {
                Some(t) => (
                    axum::http::StatusCode::TEMPORARY_REDIRECT,
                    [("location", t)],
                ),
                None => (axum::http::StatusCode::OK, [("location", String::new())]),
            }
        }
    });
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (url, hits)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_redirect_is_not_followed_with_the_password_and_is_said_in_plain_words() {
    let (elsewhere, reached) = forwarding(None).await;
    let (server, _) = forwarding(Some(format!("{elsewhere}/x?y=secret"))).await;
    let e = Api::login(&server, "admin", "the password", None, "test")
        .await
        .expect_err("not signed in");
    assert!(e.message().contains(&elsewhere), "{e}");
    assert!(!e.message().contains("secret"), "{e}");
    let e = Api::server_version(&server, None).await.expect_err("no");
    assert!(e.message().contains(&elsewhere), "{e}");
    let api = Api::new(&server, "token");
    let e = api.node(1).await.expect_err("no listing");
    assert!(e.is_fatal(), "the pass stops, not one problem per file");
    assert_eq!(reached.load(Ordering::SeqCst), 0, "nothing was sent on");
}

/// A Wi-Fi sign-in page, a router or a proxy may answer 401, 403 or 404 at the server's address. Only Cloudy's own answer
/// (`{"error": …}`) says something about the account or a file.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_answer_that_is_not_cloudys_counts_as_no_answer() {
    for status in [401, 403, 404] {
        for body in ["<html>Sign in to this Wi-Fi</html>", "", "{}"] {
            let (api, _) = faked(move |_, _| Fake::Respond(status, body.into()));
            let e = api.node(1).await.expect_err("no listing");
            assert!(
                e.is_network() && e.status().is_none(),
                "{status} {body}: {e:?}"
            );
        }
        let (api, _) = faked(move |_, _| Fake::Respond(status, r#"{"error":"Said"}"#.into()));
        let e = api.node(1).await.expect_err("no listing");
        assert_eq!((e.status(), e.message().as_str()), (Some(status), "Said"));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_strangers_answer_neither_signs_out_nor_undoes_a_deletion() {
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "stranger", SetupOpts::default()).await;
    write(a.p("gone.txt"), "x");
    a.sync().await;
    b.sync().await;
    let answer = |status: u16, only: Option<Method>| {
        a.engine.api.hooks.write().unwrap().request = Some(Arc::new(move |m, _| match &only {
            Some(x) if x != m => Fake::Pass,
            _ => Fake::Respond(status, "<html>Sign in</html>".into()),
        }));
    };
    answer(401, None);
    a.engine.sync().await;
    assert_eq!(a.engine.status().phase, Phase::Offline, "not signed out");
    // Deleted here; the deletion on the server is answered by someone else.
    std::fs::remove_file(a.p("gone.txt")).unwrap();
    answer(404, Some(Method::DELETE));
    a.engine.sync().await;
    a.engine.api.hooks.write().unwrap().request = None;
    a.sync().await;
    b.sync().await;
    assert!(!a.p("gone.txt").exists(), "it does not come back");
    assert!(!b.p("gone.txt").exists(), "the deletion arrived");
}

/// Windows: a file a program holds open so that nobody may change it (Excel, Word) is left alone, said to be in use,
/// and not downloaded again on every pass; once the program lets go, the server's version comes down.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_held_open_by_another_program_is_left_alone_until_it_is_closed() {
    use std::os::windows::fs::OpenOptionsExt;
    let (_g, c) = server!();
    let Setup { a, b, .. } = setup(&c, "locked", SetupOpts::default()).await;
    write(a.p("Budget.xlsx"), "version one");
    a.sync().await;
    b.sync().await;
    assert_eq!(read(b.p("Budget.xlsx")), "version one");
    // Opened the way Excel opens a workbook: others may read it, nobody may write or delete it.
    const FILE_SHARE_READ: u32 = 1;
    let held = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(FILE_SHARE_READ)
        .open(b.p("Budget.xlsx"))
        .unwrap();
    write(a.p("Budget.xlsx"), "version two, saved on another computer");
    a.sync().await;
    // Every download b starts, counted.
    let fetched = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let n = fetched.clone();
    b.engine.api.hooks.write().unwrap().download =
        Some(Arc::new(move |api, id, to, cancel, progress| {
            n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Box::pin(async move { api.download_direct(id, &to, cancel, progress).await })
        }));
    b.sync().await;
    b.sync().await;
    b.sync().await;
    assert_eq!(
        read(b.p("Budget.xlsx")),
        "version one",
        "the open file was changed"
    );
    assert_eq!(
        fetched.load(std::sync::atomic::Ordering::SeqCst),
        0,
        "the file was downloaded while it was open"
    );
    assert!(
        b.engine.problems().iter().any(
            |p| p.path == "Budget.xlsx" && p.message == "The file is in use by another program"
        ),
        "not reported as in use: {:?}",
        b.engine.problems()
    );
    drop(held);
    b.sync().await;
    assert_eq!(
        read(b.p("Budget.xlsx")),
        "version two, saved on another computer"
    );
    assert!(
        !b.engine.problems().iter().any(|p| p.path == "Budget.xlsx"),
        "the problem stayed after the file was closed"
    );
    // Nothing changed on the server while the file was open.
    let st = a.state();
    assert_eq!(names(&c.api, st.root_id).await, vec!["Budget.xlsx"]);
}
