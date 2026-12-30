//! The app layer (src/app.rs) against a real server, with a fake platform: sign-in, setup, syncing, state pushes,
//! conflicts, badges through the loopback server, stop syncing and sign-out. Skipped without CLOUDY_TEST_URL.

mod common;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cloudy_core::app::{App, Config, Platform};
use common::*;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(Default)]
struct Fake {
    secrets: Mutex<HashMap<String, String>>,
    secure: bool,
    notes: Mutex<Vec<(String, String)>>,
    opened: Mutex<Vec<String>>,
    choose: Mutex<Option<String>>,
    no_trash: AtomicBool,
}

impl Platform for Fake {
    fn secret_get(&self, key: String) -> Option<String> {
        self.secrets.lock().unwrap().get(&key).cloned()
    }
    fn secret_set(&self, key: String, value: String) -> bool {
        self.secrets.lock().unwrap().insert(key, value);
        true
    }
    fn secret_delete(&self, key: String) {
        self.secrets.lock().unwrap().remove(&key);
    }
    fn secure_storage(&self) -> bool {
        self.secure
    }
    fn trash(&self, path: String) -> Result<(), String> {
        if self.no_trash.load(Ordering::SeqCst) {
            return Err("no trash here".into());
        }
        let p = std::path::Path::new(&path);
        if p.is_dir() {
            std::fs::remove_dir_all(p)
        } else {
            std::fs::remove_file(p)
        }
        .map_err(|e| e.to_string())
    }
    fn notify(&self, title: String, body: String, _page: Option<String>, _account: Option<String>) {
        self.notes.lock().unwrap().push((title, body));
    }
    fn confirm(&self, _m: String, _d: String, _ok: String, _cancel: String) -> bool {
        true
    }
    fn choose_folder(&self, _t: String, _m: String, _b: String, _d: String) -> Option<String> {
        self.choose.lock().unwrap().clone()
    }
    fn open_url(&self, url: String) {
        self.opened.lock().unwrap().push(url);
    }
    fn show_in_file_manager(&self, path: String) {
        self.opened.lock().unwrap().push(path);
    }
    fn open_path(&self, path: String) {
        self.opened.lock().unwrap().push(path);
    }
    fn copy_text(&self, _text: String) {}
    fn set_open_at_login(&self, _on: bool) {}
    fn set_theme(&self, _theme: String) {}
    fn computer_name(&self) -> String {
        "Test Mac".into()
    }
    fn start_badges(&self, _wanted: bool) -> String {
        "on".into()
    }
    fn set_badges(&self, on: bool) -> String {
        if on { "on" } else { "off" }.into()
    }
    fn update(&self, _action: String) -> String {
        "null".into()
    }
}

struct Env {
    app: Arc<App>,
    fake: Arc<Fake>,
    home: tempfile::TempDir,
    data: tempfile::TempDir,
}

async fn env(secure: bool) -> Env {
    let home = tempdir("cloudy-home-");
    let data = tempdir("cloudy-data-");
    let fake = Arc::new(Fake {
        secure,
        ..Default::default()
    });
    let cfg = Config {
        data_dir: data.path().into(),
        home_dir: home.path().into(),
        app_version: "3.0.0-test".into(),
        dev: true,
        resources_dir: None,
        badge_port_file: Some(data.path().join("finder.json")),
        at_login: false,
    };
    let app = App::start(cfg, fake.clone()).await;
    Env {
        app,
        fake,
        home,
        data,
    }
}

fn args(v: Value) -> Vec<Value> {
    v.as_array().cloned().unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sign_in_set_up_sync_badges_conflicts_stop_and_sign_out() {
    let (_g, c) = match url() {
        Some(_) => {
            let g = SERIAL.lock().await;
            (g, ctx().await.unwrap())
        }
        None => return eprintln!("skipped: CLOUDY_TEST_URL not set"),
    };
    let user = std::env::var("CLOUDY_TEST_USER").unwrap_or_else(|_| "admin".into());
    let password = std::env::var("CLOUDY_TEST_PASSWORD").unwrap_or_default();
    let e = env(true).await;
    let pushes: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let p = pushes.clone();
    e.app.subscribe(Arc::new(move |kind, data| {
        p.lock()
            .unwrap()
            .push((kind.into(), serde_json::from_str(data).unwrap()))
    }));

    // checks and refusals
    assert_eq!(e.app.call("nope", vec![]).await, Err("unknown call".into()));
    assert_eq!(
        e.app.call("pause", args(json!(["x"]))).await,
        Err("unknown account".into())
    );
    let bad = e
        .app
        .call("checkServer", args(json!(["http://example.com"])))
        .await
        .unwrap();
    assert!(bad["error"].as_str().unwrap().contains("https://"));
    let ok = e
        .app
        .call("checkServer", args(json!([c.url])))
        .await
        .unwrap();
    assert!(ok["version"].is_string(), "{ok}");

    // sign in: the token goes to the secret store, not settings.json
    let r = e
        .app
        .call("login", args(json!([c.url, user, "wrong password"])))
        .await
        .unwrap();
    assert!(r["error"].is_string(), "{r}");
    let r = e
        .app
        .call("login", args(json!([c.url, user, password])))
        .await
        .unwrap();
    let id = r["id"].as_str().expect("signed in").to_string();
    assert_eq!(e.fake.secrets.lock().unwrap().len(), 1);
    let settings = std::fs::read_to_string(e.data.path().join("settings.json")).unwrap();
    assert!(!settings.contains("token\""), "no token in settings.json");
    let state = e.app.call("state", vec![]).await.unwrap();
    let acc = &state["accounts"][0];
    assert_eq!(acc["signedIn"], true);
    assert_eq!(acc["configured"], false);
    let suggested = acc["defaultFolder"].as_str().unwrap().to_string();
    assert!(
        suggested.starts_with(&e.home.path().join("Cloudy").to_string_lossy().to_string()),
        "{suggested}"
    );

    // setup takes only folders this process offered
    let elsewhere = tempdir("cloudy-elsewhere-");
    assert_eq!(
        e.app
            .call("setup", args(json!([id, elsewhere.path(), []])))
            .await,
        Err("bad argument".into())
    );
    // a server folder for this test, synced alone (everything else excluded)
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let name = format!("app-test-{stamp}");
    let folder = c.api.mkdir(c.root_id, &name).await.unwrap();
    let others: Vec<String> = names(&c.api, c.root_id)
        .await
        .into_iter()
        .filter(|n| *n != name)
        .collect();
    let r = e
        .app
        .call("setup", args(json!([id, suggested, others])))
        .await
        .unwrap();
    assert_eq!(r, json!({ "ok": true }));
    let local = std::path::Path::new(&suggested).join(&name);
    wait_for("the server folder arrives", || {
        let l = local.clone();
        async move { l.is_dir() }
    })
    .await;
    write(local.join("hello.txt"), "hello");
    e.app.call("syncNow", args(json!([id]))).await.unwrap();
    wait_for("uploaded", || async {
        names(&c.api, folder.id).await == ["hello.txt"]
    })
    .await;
    wait_for("idle", || async {
        let s = e.app.call("state", vec![]).await.unwrap();
        s["accounts"][0]["statusText"] == "Up to date"
    })
    .await;
    assert!(
        pushes
            .lock()
            .unwrap()
            .iter()
            .any(|(k, v)| k == "update" && v["accounts"][0]["configured"] == true),
        "state pushed"
    );
    assert!(
        pushes.lock().unwrap().iter().any(|(k, _)| k == "menu"),
        "menu pushed"
    );
    let ov = e.app.call("overview", args(json!([id]))).await.unwrap();
    assert!(ov["summary"]["files"].as_u64().unwrap() >= 1, "{ov}");

    // Activity: an item that is gone says so; one entry, then the whole list, can be removed without touching a file
    let hello = format!("{name}/hello.txt");
    let activity = async || -> Vec<Value> {
        let s = e.app.call("state", vec![]).await.unwrap();
        s["accounts"][0]["activity"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    };
    wait_for("the upload is in Activity", || async {
        activity()
            .await
            .iter()
            .any(|x| x["path"] == hello && x["kind"] == "uploaded")
    })
    .await;
    let r = e
        .app
        .call("showItem", args(json!([id, format!("{name}/gone.txt")])))
        .await
        .unwrap();
    assert!(
        r["error"]
            .as_str()
            .unwrap()
            .contains("no longer on this computer"),
        "{r}"
    );
    let r = e
        .app
        .call("openItem", args(json!([id, format!("{name}/gone.txt")])))
        .await
        .unwrap();
    assert!(r["error"].as_str().is_some(), "{r}");
    // the tray panel's "show" takes the same plain paths only
    e.fake.opened.lock().unwrap().clear();
    for rel in [
        format!("{name}/./hello.txt"),
        format!("{name}//hello.txt"),
        format!("../{name}/hello.txt"),
    ] {
        let r = e.app.call("flyoutDo", args(json!(["show", id, rel]))).await;
        assert_eq!(r, Ok(Value::Null), "{rel}");
    }
    assert!(e.fake.opened.lock().unwrap().is_empty());
    e.app
        .call("flyoutDo", args(json!(["show", id, hello])))
        .await
        .unwrap();
    assert_eq!(e.fake.opened.lock().unwrap().len(), 1);
    let entry = activity()
        .await
        .into_iter()
        .find(|x| x["path"] == hello && x["kind"] == "uploaded")
        .unwrap();
    let before = activity().await.len();
    e.app
        .call(
            "removeActivity",
            args(json!([id, entry["time"], entry["path"], entry["kind"]])),
        )
        .await
        .unwrap();
    let after = activity().await;
    assert_eq!(after.len(), before - 1);
    assert!(
        !after
            .iter()
            .any(|x| x["path"] == hello && x["kind"] == "uploaded" && x["time"] == entry["time"])
    );
    e.app
        .call("clearActivity", args(json!([id])))
        .await
        .unwrap();
    assert!(activity().await.is_empty());
    let saved: Value = serde_json::from_slice(
        &std::fs::read(e.data.path().join(format!("activity-{id}.json"))).unwrap(),
    )
    .unwrap();
    assert_eq!(saved, json!([]), "the empty list is kept");
    assert!(
        local.join("hello.txt").is_file(),
        "the file stays on this computer"
    );
    assert_eq!(
        names(&c.api, folder.id).await,
        ["hello.txt"],
        "and on the server"
    );

    // the badge server answers for files in the folder, like the Finder extension asks
    let info: Value =
        serde_json::from_slice(&std::fs::read(e.data.path().join("finder.json")).unwrap()).unwrap();
    let sock = tokio::net::TcpStream::connect(("127.0.0.1", info["port"].as_u64().unwrap() as u16))
        .await
        .unwrap();
    let (rd, mut wr) = sock.into_split();
    let mut lines = BufReader::new(rd).lines();
    let mut next = async || -> Value {
        serde_json::from_str(
            &tokio::time::timeout(Duration::from_secs(5), lines.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap(),
        )
        .unwrap()
    };
    let key = info["key"].as_str().unwrap();
    let c1 = "ab".repeat(32);
    wr.write_all(format!("{}\n", json!({ "challenge": c1 })).as_bytes())
        .await
        .unwrap();
    let first = next().await;
    assert_eq!(
        first["app"],
        json!(cloudy_core::finder::answer(key, "app", &c1))
    );
    let hello = cloudy_core::finder::answer(key, "client", first["challenge"].as_str().unwrap());
    wr.write_all(format!("{}\n", json!({ "hello": hello })).as_bytes())
        .await
        .unwrap();
    assert_eq!(next().await, json!({ "folders": [suggested] }));
    let file = local.join("hello.txt").to_string_lossy().to_string();
    wr.write_all(format!("{}\n", json!({ "ask": [file, "/nowhere"] })).as_bytes())
        .await
        .unwrap();
    assert_eq!(
        next().await,
        json!({ "badges": { file.clone(): "synced", "/nowhere": "" } })
    );

    // a conflict: kept both, listed, resolved by keeping this computer's copy
    let base = c
        .api
        .node(folder.id)
        .await
        .unwrap()
        .children
        .unwrap()
        .remove(0);
    later().await;
    write(local.join("hello.txt"), "edited here");
    let other = tempdir("cloudy-other-");
    write(other.path().join("x"), "edited on the server");
    // replace the server file's content with a new upload of the same name (another device's edit)
    let api = c.api.clone();
    api.upload(
        folder.id,
        "hello.txt",
        &other.path().join("x"),
        20,
        None,
        None,
    )
    .await
    .unwrap();
    e.app.call("syncNow", args(json!([id]))).await.unwrap();
    wait_for("a conflict", || async {
        e.app
            .call("conflicts", args(json!([id])))
            .await
            .unwrap()
            .as_array()
            .is_some_and(|l| !l.is_empty())
    })
    .await;
    let list = e.app.call("conflicts", args(json!([id]))).await.unwrap();
    let rel = list[0]["path"].as_str().unwrap().to_string();
    assert_eq!(rel, format!("{name}/hello.txt"));
    assert!(
        e.fake
            .notes
            .lock()
            .unwrap()
            .iter()
            .any(|(t, _)| t == "Edited in two places")
    );
    // a trash that refuses: nothing is deleted for good, both files stay and so does the conflict
    let copy = list[0]["copy"].as_str().unwrap().to_string();
    let files = || {
        let mut v: Vec<String> = tree(&local).into_values().collect();
        v.sort();
        v
    };
    e.fake.no_trash.store(true, Ordering::SeqCst);
    for choice in ["local", "server"] {
        let r = e
            .app
            .call("resolveConflict", args(json!([id, copy, choice])))
            .await
            .unwrap();
        let said = r["error"].as_str().expect("an error");
        assert!(said.contains("Nothing was changed"), "{choice}: {said}");
        assert_eq!(files(), ["edited here", "edited on the server"]);
    }
    e.fake.no_trash.store(false, Ordering::SeqCst);
    // a conflict is named by its copy: one file can have several
    assert_eq!(
        e.app
            .call("resolveConflict", args(json!([id, rel, "local"])))
            .await,
        Err("bad argument".into())
    );
    let r = e
        .app
        .call("resolveConflict", args(json!([id, copy, "local"])))
        .await
        .unwrap();
    assert_eq!(r, json!({ "ok": true }));
    assert_eq!(read(local.join("hello.txt")), "edited here");
    wait_for("our version on the server", || async {
        let n = c.api.node(folder.id).await.unwrap().children.unwrap();
        n.len() == 1 && n[0].size == 11 && n[0].id == base.id
    })
    .await;

    // stop syncing keeps the files and offers the folder again; signing out forgets the account and its token
    let r = e
        .app
        .call("stopSyncing", args(json!([id, false])))
        .await
        .unwrap();
    assert_eq!(r["ok"], true);
    assert!(local.join("hello.txt").exists());
    let s = e.app.call("state", vec![]).await.unwrap();
    assert_eq!(s["accounts"][0]["configured"], false);
    assert_eq!(s["accounts"][0]["defaultFolder"], json!(suggested));
    e.app.call("logout", args(json!([id]))).await.unwrap();
    assert_eq!(
        e.app.call("state", vec![]).await.unwrap()["accounts"],
        json!([])
    );
    assert!(e.fake.secrets.lock().unwrap().is_empty());
    e.app.shutdown().await;
    assert!(
        !e.data.path().join("finder.json").exists(),
        "the badge server's file goes at quit"
    );
    c.api.trash(folder.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn without_a_secret_store_the_sign_in_lasts_the_session_unless_kept() {
    let (_g, c) = match url() {
        Some(_) => {
            let g = SERIAL.lock().await;
            (g, ctx().await.unwrap())
        }
        None => return eprintln!("skipped: CLOUDY_TEST_URL not set"),
    };
    let user = std::env::var("CLOUDY_TEST_USER").unwrap_or_else(|_| "admin".into());
    let password = std::env::var("CLOUDY_TEST_PASSWORD").unwrap_or_default();
    let e = env(false).await;
    let s = e.app.call("state", vec![]).await.unwrap();
    assert_eq!(s["weakStore"], true);
    let r = e
        .app
        .call("login", args(json!([c.url, user, password])))
        .await
        .unwrap();
    let id = r["id"].as_str().unwrap().to_string();
    let saved = std::fs::read_to_string(e.data.path().join("settings.json")).unwrap();
    assert!(
        saved.contains("\"sessionOnly\":true") && !saved.contains("\"token\""),
        "{saved}"
    );
    // "Stay signed in" ticked: kept in the file (only this user can read it)
    let r = e
        .app
        .call(
            "login",
            args(json!([c.url, user, password, null, id, true])),
        )
        .await
        .unwrap();
    assert_eq!(r["id"], json!(id));
    let saved = std::fs::read_to_string(e.data.path().join("settings.json")).unwrap();
    assert!(
        saved.contains("\"token\"") && !saved.contains("sessionOnly"),
        "{saved}"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(e.data.path().join("settings.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
    // a restart reads it back
    e.app.shutdown().await;
    let cfg = Config {
        data_dir: e.data.path().into(),
        home_dir: e.home.path().into(),
        app_version: "3.0.0-test".into(),
        dev: true,
        resources_dir: None,
        badge_port_file: None,
        at_login: false,
    };
    let again = App::start(cfg, e.fake.clone()).await;
    assert_eq!(
        again.call("state", vec![]).await.unwrap()["accounts"][0]["signedIn"],
        true
    );
    again.call("logout", args(json!([id]))).await.unwrap();
    again.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn settings_and_about_open_without_an_account_and_the_updater_asks_only_its_own_switch() {
    let e = env(true).await;
    let opened: Arc<Mutex<Vec<Value>>> = Arc::default();
    let o = opened.clone();
    e.app.subscribe(Arc::new(move |kind, data| {
        if kind == "open" {
            o.lock().unwrap().push(serde_json::from_str(data).unwrap());
        }
    }));
    for (what, page) in [
        ("settings", "settings"),
        ("about", "settings/about"),
        ("account", "overview"),
    ] {
        e.app.call("flyoutDo", args(json!([what]))).await.unwrap();
        assert_eq!(opened.lock().unwrap().last().unwrap()["page"], page);
        let s = e.app.call("state", vec![]).await.unwrap();
        assert_eq!(s["goTo"]["page"], page);
        assert_eq!(s["goTo"]["id"], Value::Null);
    }
    assert_eq!(e.app.call("autoUpdate", vec![]).await, Ok(json!(true)));
    e.app
        .call("setAutoUpdate", args(json!([false])))
        .await
        .unwrap();
    assert_eq!(e.app.call("autoUpdate", vec![]).await, Ok(json!(false)));
    e.app.shutdown().await;
}
