//! The file manager badge server (src/finder.rs), with a plain TCP socket playing the extension
//! (port of test/finder.test.ts).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use cloudy_core::finder::{BadgeOf, FinderBadges, answer};
use cloudy_core::sync::Badge;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};

/// A connected "extension".
struct Ext {
    lines: tokio::io::Lines<BufReader<OwnedReadHalf>>,
    wr: OwnedWriteHalf,
    /// The app's challenge, answered by `hello`.
    challenge: String,
}

const C1: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

impl Ext {
    /// Connects and opens the plain socket (no challenge sent yet).
    async fn open(port_file: &Path) -> Ext {
        let info: Value = serde_json::from_slice(&std::fs::read(port_file).unwrap()).unwrap();
        let port = info["port"].as_u64().unwrap() as u16;
        let (rd, wr) = TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap()
            .into_split();
        Ext {
            lines: BufReader::new(rd).lines(),
            wr,
            challenge: String::new(),
        }
    }
    /// Connects, sends a challenge, checks the app's answer (as the extensions do) and sends `hello` (the right
    /// answer to the app's challenge unless given; None: no hello).
    async fn connect(port_file: &Path, hello: Option<Option<&str>>) -> Ext {
        let key = key(port_file);
        let mut ext = Ext::open(port_file).await;
        ext.send(&json!({ "challenge": C1 })).await;
        let first = ext.next().await.unwrap();
        assert_eq!(
            first["app"],
            json!(answer(&key, "app", C1)),
            "the app knows the key"
        );
        ext.challenge = first["challenge"].as_str().unwrap().to_string();
        assert_eq!(ext.challenge.len(), 64);
        if let Some(h) = hello {
            let right = answer(&key, "client", &ext.challenge);
            ext.send(&json!({ "hello": h.unwrap_or(&right) })).await;
        }
        ext
    }
    async fn next(&mut self) -> Option<Value> {
        let l = tokio::time::timeout(Duration::from_secs(5), self.lines.next_line())
            .await
            .expect("an answer in time");
        l.ok().flatten().map(|l| serde_json::from_str(&l).unwrap())
    }
    async fn send(&mut self, m: &Value) {
        let _ = self.wr.write_all(format!("{m}\n").as_bytes()).await;
    }
    /// Waits until the app closes the connection.
    async fn closed(mut self) {
        loop {
            match tokio::time::timeout(Duration::from_secs(15), self.lines.next_line())
                .await
                .expect("closed in time")
            {
                Ok(Some(_)) => {}
                _ => return,
            }
        }
    }
}

const HELLO: Option<Option<&str>> = Some(None);

fn key(port_file: &Path) -> String {
    let info: Value = serde_json::from_slice(&std::fs::read(port_file).unwrap()).unwrap();
    info["key"].as_str().unwrap().to_string()
}

/// HMAC-SHA256 test vector (RFC 4231 case 2), so every plugin's HMAC can be checked against the same numbers.
#[test]
fn answers_are_hmac_sha256_in_lower_case_hex() {
    // key "Jefe", data "what do ya want for nothing?" = who "what" + " " + challenge "do ya want for nothing?"
    assert_eq!(
        answer("Jefe", "what", "do ya want for nothing?"),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}

async fn server(badge_of: BadgeOf) -> (Arc<FinderBadges>, PathBuf, tempfile::TempDir) {
    let dir = tempfile::Builder::new()
        .prefix("cloudy-finder-")
        .tempdir()
        .unwrap();
    let port_file = dir.path().join("Cloudy").join("finder.json");
    let fb = FinderBadges::new(&port_file, badge_of);
    fb.start().await.unwrap();
    (fb, port_file, dir)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_extension_gets_the_folders_its_answers_and_the_changed_items() {
    let (fb, port_file, _dir) = server(Arc::new(|p: &str| match p {
        "/u/Cloudy/a/x.txt" => Some(Badge::Synced),
        "/u/Cloudy/a/bad" => Some(Badge::Error),
        _ => None,
    }))
    .await;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&port_file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    fb.set_folders(vec!["/u/Cloudy/a".into()]);
    let mut ext = Ext::connect(&port_file, HELLO).await;
    assert_eq!(
        ext.next().await,
        Some(json!({ "folders": ["/u/Cloudy/a"] }))
    );

    ext.send(
        &json!({ "ask": ["/u/Cloudy/a/x.txt", "/u/Cloudy/a/bad", "/elsewhere", "relative", 7] }),
    )
    .await;
    let want =
        r#"{"badges":{"/u/Cloudy/a/x.txt":"synced","/u/Cloudy/a/bad":"error","/elsewhere":""}}"#;
    assert_eq!(
        ext.next().await.unwrap().to_string(),
        want,
        "the bytes and order the file manager extensions expect"
    );

    fb.changed(Some(vec!["/u/Cloudy/a/x.txt".into()]));
    fb.changed(Some(vec!["/u/Cloudy/a/x.txt".into(), "/u/Cloudy/a".into()]));
    assert_eq!(
        ext.next().await,
        Some(json!({ "changed": ["/u/Cloudy/a/x.txt", "/u/Cloudy/a"] })),
        "batched, once each"
    );

    fb.changed(Some(vec!["/u/Cloudy/a/y".into()]));
    fb.changed(None);
    assert_eq!(ext.next().await, Some(json!({ "changed": null })));

    fb.set_folders(vec!["/u/Cloudy/a".into()]); // unchanged: nothing sent
    fb.set_folders(vec!["/u/Cloudy/b".into(), "/u/Cloudy/a".into()]);
    assert_eq!(
        ext.next().await,
        Some(json!({ "folders": ["/u/Cloudy/a", "/u/Cloudy/b"] }))
    );

    // Garbage closes that connection; the server goes on.
    ext.wr.write_all(b"not json\n").await.unwrap();
    ext.closed().await;
    let mut again = Ext::connect(&port_file, HELLO).await;
    assert_eq!(
        again.next().await,
        Some(json!({ "folders": ["/u/Cloudy/a", "/u/Cloudy/b"] }))
    );
    fb.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_key_from_finder_json_nothing_is_answered() {
    let (fb, port_file, _dir) = server(Arc::new(|_: &str| Some(Badge::Synced))).await;
    fb.set_folders(vec!["/u/Cloudy/a".into()]);
    let wrong = Ext::connect(&port_file, Some(Some(&"f".repeat(64)))).await;
    wrong.closed().await;
    // Only a challenge first: no app answer to a hello, an ask or a bad challenge.
    for first in [
        json!({ "hello": "f".repeat(64) }),
        json!({ "ask": ["/u/Cloudy/a/x"] }),
        json!({ "challenge": "short" }),
        json!({ "challenge": "g".repeat(64) }),
    ] {
        let mut e = Ext::open(&port_file).await;
        e.send(&first).await;
        e.closed().await;
    }
    // What one connection hears cannot be used on another: the app's challenge is new each time, so a recorded
    // answer is refused.
    let first = Ext::connect(&port_file, None).await;
    let recorded = answer(&key(&port_file), "client", &first.challenge);
    drop(first);
    let replay = Ext::connect(&port_file, Some(Some(&recorded))).await;
    assert_ne!(replay.challenge, recorded);
    replay.closed().await;
    let mut none = Ext::connect(&port_file, None).await;
    none.send(&json!({ "ask": ["/u/Cloudy/a/x"] })).await; // asking straight away is not a hello
    none.closed().await;
    let mut right = Ext::connect(&port_file, HELLO).await;
    assert_eq!(
        right.next().await,
        Some(json!({ "folders": ["/u/Cloudy/a"] }))
    );
    assert_eq!(fb.connected(), 1);
    fb.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_removes_finder_json_a_new_start_writes_a_new_port_and_the_same_key() {
    let (fb, port_file, _dir) = server(Arc::new(|_: &str| None)).await;
    let first: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    fb.close().await;
    assert!(!port_file.exists());
    fb.start().await.unwrap();
    let second: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    assert_ne!(second["port"], 0);
    assert_eq!(second["key"], first["key"], "same process: same key");
    assert_eq!(
        String::from_utf8(std::fs::read(&port_file).unwrap()).unwrap(),
        format!(
            "{{\"port\":{},\"key\":\"{}\"}}\n",
            second["port"],
            fb.secret(),
        ),
        "the file the extensions read, byte for byte"
    );
    fb.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_that_sends_too_much_before_its_hello_is_dropped() {
    let (fb, port_file, _dir) = server(Arc::new(|_: &str| None)).await;
    let mut ext = Ext::connect(&port_file, None).await;
    ext.wr.write_all("x".repeat(2000).as_bytes()).await.unwrap();
    ext.closed().await;
    fb.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cloudy_that_quits_does_not_remove_the_finder_json_of_another_one_started_since() {
    let dir = tempfile::Builder::new()
        .prefix("cloudy-finder-")
        .tempdir()
        .unwrap();
    let port_file = dir.path().join("finder.json");
    let first = FinderBadges::new(&port_file, Arc::new(|_: &str| None));
    let second = FinderBadges::new(&port_file, Arc::new(|_: &str| None));
    first.start().await.unwrap();
    second.start().await.unwrap(); // e.g. a test copy next to the installed app
    first.close().await;
    let info: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    assert_eq!(info["key"], second.secret());
    first.remove_port_file();
    assert!(port_file.exists());
    second.remove_port_file();
    assert!(!port_file.exists());
    second.close().await;
}

/// Windows: the Explorer DLL itself (explorer/CloudyBadges.cpp) against this server, through explorer/test/harness.cpp,
/// which loads the DLL and asks its three handlers. Opt-in: CLOUDY_TEST_EXPLORER = the folder with CloudyBadges.dll and
/// harness.exe (`node explorer/build.mjs --test`). It uses the real %APPDATA%\Cloudy\finder.json (the DLL reads only
/// that), so it is skipped while a Cloudy is running.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_explorer_dll_proves_itself_and_shows_the_badges() {
    let Ok(dir) = std::env::var("CLOUDY_TEST_EXPLORER") else {
        eprintln!("skipped: CLOUDY_TEST_EXPLORER not set");
        return;
    };
    let dir = PathBuf::from(dir);
    let port_file = PathBuf::from(std::env::var("APPDATA").unwrap())
        .join("Cloudy")
        .join("finder.json");
    if port_file.exists() {
        eprintln!(
            "skipped: {} exists (a Cloudy is running)",
            port_file.display()
        );
        return;
    }
    let fb = FinderBadges::new(
        &port_file,
        Arc::new(|p: &str| match p {
            r"C:\cloudy-test\a.txt" => Some(Badge::Synced),
            r"C:\cloudy-test\b.txt" => Some(Badge::Syncing),
            r"C:\cloudy-test\c.txt" => Some(Badge::Error),
            _ => None,
        }),
    );
    fb.set_folders(vec![r"C:\cloudy-test".into()]);
    fb.start().await.unwrap();
    let run = |want: [&'static str; 4]| {
        let dir = dir.clone();
        async move {
            let names = ["a.txt", "b.txt", "c.txt", "d.txt"];
            let out = tokio::task::spawn_blocking(move || {
                std::process::Command::new(dir.join("harness.exe"))
                    .arg("direct")
                    .arg(dir.join("CloudyBadges.dll"))
                    .args(
                        names
                            .iter()
                            .zip(want)
                            .map(|(n, w)| format!(r"C:\cloudy-test\{n}={w}")),
                    )
                    .output()
            })
            .await
            .unwrap()
            .unwrap();
            (
                out.status.success(),
                String::from_utf8_lossy(&out.stdout).to_string(),
            )
        }
    };
    let (ok, out) = run(["synced", "syncing", "error", "none"]).await;
    // A finder.json whose key the app does not know: the DLL hears a wrong answer and shows nothing.
    let info: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    std::fs::write(
        &port_file,
        format!(
            "{}\n",
            json!({ "port": info["port"], "key": "f".repeat(64) })
        ),
    )
    .unwrap();
    // The harness waits up to 10 s for a.txt to show "synced"; it must not.
    let (wrong_ok, wrong_out) = run(["synced", "none", "none", "none"]).await;
    std::fs::remove_file(&port_file).unwrap();
    fb.close().await;
    assert!(ok, "badges through the DLL:\n{out}");
    assert!(!wrong_ok, "a wrong key must show nothing:\n{wrong_out}");
}

/// Linux plugin (linux/cloudy-badges.py, GNOME Files, Nemo, Caja) against this server, through
/// linux/test/harness.py, which stands in for GLib and the file manager. Needs python3 (skipped without it).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_linux_plugin_proves_itself_and_shows_the_badges() {
    if std::process::Command::new("python3")
        .arg("--version")
        .output()
        .is_err()
    {
        eprintln!("skipped: no python3");
        return;
    }
    let (fb, port_file, _dir) = server(Arc::new(|p: &str| match p {
        "/u/Cloudy/a.txt" => Some(Badge::Synced),
        "/u/Cloudy/b.txt" => Some(Badge::Syncing),
        "/u/Cloudy/c.txt" => Some(Badge::Error),
        _ => None,
    }))
    .await;
    fb.set_folders(vec!["/u/Cloudy".into()]);
    let linux = Path::new(env!("CARGO_MANIFEST_DIR")).join("../linux");
    let run = |file: PathBuf, want: [&'static str; 4]| {
        let linux = linux.clone();
        async move {
            let out = tokio::task::spawn_blocking(move || {
                std::process::Command::new("python3")
                    .arg(linux.join("test/harness.py"))
                    .arg(linux.join("cloudy-badges.py"))
                    .args(
                        ["a.txt", "b.txt", "c.txt", "d.txt"]
                            .iter()
                            .zip(want)
                            .map(|(n, w)| format!("/u/Cloudy/{n}={w}")),
                    )
                    .env("CLOUDY_BADGES_FILE", file)
                    .output()
            })
            .await
            .unwrap()
            .unwrap();
            (
                out.status.success(),
                format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                ),
            )
        }
    };
    let (ok, out) = run(port_file.clone(), ["synced", "syncing", "error", "none"]).await;
    assert!(ok, "badges through the plugin:\n{out}");
    // A finder.json with a key the app does not know: the plugin hears a wrong answer and shows nothing.
    let info: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    let wrong = port_file.with_file_name("wrong.json");
    std::fs::write(
        &wrong,
        format!(
            "{}\n",
            json!({ "port": info["port"], "key": "f".repeat(64) })
        ),
    )
    .unwrap();
    let (wrong_ok, wrong_out) = run(wrong, ["synced", "none", "none", "none"]).await;
    assert!(!wrong_ok, "a wrong key must show nothing:\n{wrong_out}");
    fb.close().await;
}
