//! The file manager badge server (src/finder.rs), with a plain TCP socket playing the extension
//! (port of test/finder.test.ts).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use cloudy_core::finder::{BadgeOf, FinderBadges};
use cloudy_core::sync::Badge;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};

/// A connected "extension".
struct Ext {
    lines: tokio::io::Lines<BufReader<OwnedReadHalf>>,
    wr: OwnedWriteHalf,
}

impl Ext {
    /// Connects, checks the app's proof and sends `hello` (the secret from finder.json unless given; None: no hello).
    async fn connect(port_file: &Path, hello: Option<Option<&str>>) -> Ext {
        let info: Value = serde_json::from_slice(&std::fs::read(port_file).unwrap()).unwrap();
        let port = info["port"].as_u64().unwrap() as u16;
        let (rd, wr) = TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap()
            .into_split();
        let mut ext = Ext {
            lines: BufReader::new(rd).lines(),
            wr,
        };
        // The app proves first that it read finder.json, as the extension checks.
        assert_eq!(ext.next().await, Some(json!({ "app": info["app"] })));
        if let Some(h) = hello {
            ext.send(&json!({ "hello": h.unwrap_or(info["secret"].as_str().unwrap()) }))
                .await;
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
        "same bytes and order as the Electron app"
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
async fn without_the_secret_from_finder_json_nothing_is_answered() {
    let (fb, port_file, _dir) = server(Arc::new(|_: &str| Some(Badge::Synced))).await;
    fb.set_folders(vec!["/u/Cloudy/a".into()]);
    let wrong = Ext::connect(&port_file, Some(Some(&"f".repeat(64)))).await;
    wrong.closed().await;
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
async fn closing_removes_finder_json_a_new_start_writes_a_new_port_and_the_same_secret() {
    let (fb, port_file, _dir) = server(Arc::new(|_: &str| None)).await;
    let first: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    fb.close().await;
    assert!(!port_file.exists());
    fb.start().await.unwrap();
    let second: Value = serde_json::from_slice(&std::fs::read(&port_file).unwrap()).unwrap();
    assert_ne!(second["port"], 0);
    assert_eq!(
        second["secret"], first["secret"],
        "same process: same secret"
    );
    assert_eq!(
        String::from_utf8(std::fs::read(&port_file).unwrap()).unwrap(),
        format!(
            "{{\"port\":{},\"secret\":\"{}\",\"app\":\"{}\"}}\n",
            second["port"],
            fb.secret(),
            second["app"].as_str().unwrap()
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
    assert_eq!(info["secret"], second.secret());
    first.remove_port_file();
    assert!(port_file.exists());
    second.remove_port_file();
    assert!(!port_file.exists());
    second.close().await;
}
