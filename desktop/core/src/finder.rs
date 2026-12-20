//! File manager badges (Finder Sync extension on macOS, the Explorer overlay DLL on Windows, the Nautilus/Nemo/Caja
//! and Dolphin plugins on Linux). Port of src/main/finder.ts; the wire format is unchanged, byte for byte.
//!
//! The app listens on a random loopback port and writes `finder.json` (`{"port":…,"key":…}`, mode 0600, a new key on
//! every start) where only this user can read it. Both sides prove they know the key without ever sending it or
//! anything that could be used again (challenge and answer; HMAC-SHA256 with the key's text as the key, answers in
//! lower-case hex):
//!   client → app  `{"challenge": c1}`                        64 random hex digits
//!   app → client  `{"app": HMAC("app " + c1), "challenge": c2}`  the client checks it before saying anything else
//!   client → app  `{"hello": HMAC("client " + c2)}`          anything else closes the connection
//! So a process of another user that connects to the app, or takes over the port after a crash, learns nothing it
//! can use: it cannot answer a challenge it has not seen. (Up to 3.0.4 the file held two fixed values and the app
//! sent one of them to whoever connected.) Then one JSON object per line each way:
//!   app → client  `{"folders": [abs, …]}`         the sync folders to badge (sent on connect and on change)
//!   client → app  `{"ask": [abs, …]}`             badges wanted for these items
//!   app → client  `{"badges": {abs: id, …}}`      "synced" | "syncing" | "error" | "" (none)
//!   app → client  `{"changed": [abs, …] | null}`  these items (null: all) may look different now: ask again

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use indexmap::IndexSet;
use serde_json::{Map, Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::sync_types::Badge;

/// The badge of an absolute path, or none.
pub type BadgeOf = Arc<dyn Fn(&str) -> Option<Badge> + Send + Sync>;

/// Longest line accepted before and after the hello, and most items answered per line (clients send ≤ 1,000).
const MAX_HELLO: usize = 512;
const MAX_LINE: usize = 4 * 1024 * 1024;
const MAX_ASK: usize = 10_000;
/// Time a connection has to say hello; bytes of output a client may leave unread before it is dropped.
const HELLO_WAIT: Duration = Duration::from_secs(10);
const MAX_UNREAD: usize = 8 * 1024 * 1024;
/// Changes are collected for this long and sent together (a sync pass changes many items quickly).
const BATCH: Duration = Duration::from_millis(250);

struct Client {
    tx: mpsc::UnboundedSender<String>,
    unread: Arc<AtomicUsize>,
    kill: CancellationToken,
}

#[derive(Default)]
struct Inner {
    folders: Vec<String>,
    /// Clients that said hello.
    clients: HashMap<u64, Client>,
    changed_paths: IndexSet<String>,
    changed_all: bool,
    timer: bool,
    stop: Option<CancellationToken>,
}

pub struct FinderBadges {
    port_file: PathBuf,
    secret: String,
    badge_of: BadgeOf,
    next_id: AtomicU64,
    inner: Mutex<Inner>,
}

/// A challenge: 64 hex digits.
fn is_challenge(c: &str) -> bool {
    c.len() == 64 && c.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The answer to a challenge: HMAC-SHA256 over `"<who> <challenge>"`, keyed with the key's text, in lower-case hex.
pub fn answer(key: &str, who: &str, challenge: &str) -> String {
    use hmac::{KeyInit, Mac};
    let mut m =
        hmac::Hmac::<sha2::Sha256>::new_from_slice(key.as_bytes()).expect("HMAC takes any key");
    m.update(format!("{who} {challenge}").as_bytes());
    hex::encode(m.finalize().into_bytes())
}

fn random_hex() -> String {
    let mut b = [0u8; 32];
    rand::Rng::fill_bytes(&mut rand::rng(), &mut b);
    hex::encode(b)
}

/// Compares in time that does not depend on where the values differ.
fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Node's `path.isAbsolute` for this system.
fn is_absolute(p: &str) -> bool {
    if cfg!(windows) {
        let b = p.as_bytes();
        b.first().is_some_and(|c| *c == b'/' || *c == b'\\')
            || (b.len() > 2
                && b[0].is_ascii_alphabetic()
                && b[1] == b':'
                && (b[2] == b'/' || b[2] == b'\\'))
    } else {
        p.starts_with('/')
    }
}

fn line(msg: &Value) -> String {
    let mut s = msg.to_string();
    s.push('\n');
    s
}

impl FinderBadges {
    pub fn new(port_file: impl Into<PathBuf>, badge_of: BadgeOf) -> Arc<Self> {
        Arc::new(Self {
            port_file: port_file.into(),
            secret: random_hex(),
            badge_of,
            next_id: AtomicU64::new(1),
            inner: Mutex::default(),
        })
    }

    /// The key written to finder.json (tests).
    pub fn secret(&self) -> &str {
        &self.secret
    }

    pub fn port_file(&self) -> &Path {
        &self.port_file
    }

    /// Listens on 127.0.0.1 and writes finder.json.
    pub async fn start(self: &Arc<Self>) -> io::Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let stop = CancellationToken::new();
        if let Some(old) = self.inner.lock().unwrap().stop.replace(stop.clone()) {
            old.cancel();
        }
        let me = Arc::downgrade(self);
        let s = stop.clone();
        tokio::spawn(async move {
            loop {
                let sock = tokio::select! {
                    _ = s.cancelled() => return,
                    r = listener.accept() => r,
                };
                let Some(me) = me.upgrade() else { return };
                match sock {
                    Ok((sock, _)) => {
                        let s = s.clone();
                        tokio::spawn(async move { me.accept(sock, s).await });
                    }
                    Err(e) => eprintln!("Cloudy: file manager badges: {e}"),
                }
            }
        });
        // Written whole (temp file + rename): the client may read it at any moment.
        if let Some(dir) = self.port_file.parent() {
            let mut b = std::fs::DirBuilder::new();
            b.recursive(true);
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
            b.create(dir)?;
        }
        let text = format!("{}\n", json!({ "port": port, "key": self.secret }));
        crate::fsx::write_atomic(&self.port_file, text.as_bytes())
    }

    /// Stops listening, drops every client and removes finder.json (when it is still this process's).
    pub async fn close(&self) {
        let (stop, clients) = {
            let mut i = self.inner.lock().unwrap();
            i.changed_paths.clear();
            i.changed_all = false;
            (i.stop.take(), std::mem::take(&mut i.clients))
        };
        if let Some(s) = stop {
            s.cancel();
        }
        for c in clients.values() {
            c.kill.cancel();
        }
        tokio::task::yield_now().await;
        self.remove_port_file();
    }

    /// Whether finder.json is still this process's (another Cloudy, e.g. a test copy, may have replaced it).
    fn owns_port_file(&self) -> bool {
        std::fs::read(&self.port_file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .is_some_and(|v| v.get("key").and_then(Value::as_str) == Some(&self.secret))
    }

    /// At quit, when there is no time for close(): the client must not find a port that is gone.
    pub fn remove_port_file(&self) {
        if self.owns_port_file() {
            let _ = std::fs::remove_file(&self.port_file);
        }
    }

    /// The sync folders to badge (one per running account).
    pub fn set_folders(&self, list: Vec<String>) {
        let mut next: Vec<String> = list
            .into_iter()
            .collect::<IndexSet<_>>()
            .into_iter()
            .collect();
        next.sort();
        let mut i = self.inner.lock().unwrap();
        if next == i.folders {
            return;
        }
        i.folders = next.clone();
        let msg = line(&json!({ "folders": next }));
        broadcast(&mut i, &msg);
    }

    /// These items (absolute paths; None: everything) may show another badge now.
    pub fn changed(self: &Arc<Self>, paths: Option<Vec<String>>) {
        let mut i = self.inner.lock().unwrap();
        if i.clients.is_empty() {
            return;
        }
        match paths {
            None => i.changed_all = true,
            Some(p) if !i.changed_all => i.changed_paths.extend(p),
            Some(_) => {}
        }
        if !i.changed_all && i.changed_paths.len() > 50_000 {
            i.changed_all = true;
            i.changed_paths.clear();
        }
        if i.timer {
            return;
        }
        i.timer = true;
        let me = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(BATCH).await;
            let Some(me) = me.upgrade() else { return };
            let mut i = me.inner.lock().unwrap();
            i.timer = false;
            let changed = if i.changed_all {
                Value::Null
            } else {
                json!(i.changed_paths.iter().collect::<Vec<_>>())
            };
            i.changed_all = false;
            i.changed_paths.clear();
            let msg = line(&json!({ "changed": changed }));
            broadcast(&mut i, &msg);
        });
    }

    /// Clients that said hello.
    pub fn connected(&self) -> usize {
        self.inner.lock().unwrap().clients.len()
    }

    async fn accept(self: Arc<Self>, sock: TcpStream, stop: CancellationToken) {
        let _ = sock.set_nodelay(true);
        let (mut rd, mut wr) = sock.into_split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let unread = Arc::new(AtomicUsize::new(0));
        let kill = stop.child_token();
        {
            let (unread, kill) = (unread.clone(), kill.clone());
            tokio::spawn(async move {
                loop {
                    let msg = tokio::select! {
                        _ = kill.cancelled() => break,
                        m = rx.recv() => match m { Some(m) => m, None => break },
                    };
                    let n = msg.len();
                    let ok = tokio::select! {
                        _ = kill.cancelled() => false,
                        r = wr.write_all(msg.as_bytes()) => r.is_ok(),
                    };
                    unread.fetch_sub(n, Ordering::SeqCst);
                    if !ok {
                        kill.cancel();
                        break;
                    }
                }
                let _ = wr.shutdown().await;
            });
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let client = Client {
            tx,
            unread,
            kill: kill.clone(),
        };
        // The client speaks first (its challenge); our own challenge, answered once.
        let mine = random_hex();
        let mut challenged = false;
        let mut verified = false;
        let mut buf: Vec<u8> = Vec::new();
        let mut chunk = vec![0u8; 64 * 1024];
        let deadline = tokio::time::Instant::now() + HELLO_WAIT;
        loop {
            let n = tokio::select! {
                _ = kill.cancelled() => break,
                _ = tokio::time::sleep_until(deadline), if !verified => break, // no hello: gone
                r = rd.read(&mut chunk) => match r { Ok(0) | Err(_) => break, Ok(n) => n },
            };
            buf.extend_from_slice(&chunk[..n]);
            if buf.len() > if verified { MAX_LINE } else { MAX_HELLO } {
                break;
            }
            let mut ok = true;
            while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
                let l: Vec<u8> = buf.drain(..=nl).collect();
                let l = &l[..nl];
                if l.iter().all(u8::is_ascii_whitespace) {
                    continue;
                }
                let Ok(msg) = serde_json::from_slice::<Value>(l) else {
                    ok = false;
                    break;
                };
                if !challenged {
                    // First line: the client's challenge. Answered with ours, which proves we know the key.
                    let Some(c) = msg
                        .get("challenge")
                        .and_then(Value::as_str)
                        .filter(|c| is_challenge(c))
                    else {
                        ok = false;
                        break;
                    };
                    challenged = true;
                    let proof = answer(&self.secret, "app", &c.to_ascii_lowercase());
                    send(&client, &line(&json!({ "app": proof, "challenge": mine })));
                    continue;
                }
                if !verified {
                    // Second line: the answer to our challenge proves the other side read finder.json.
                    let given = msg.get("hello").and_then(Value::as_str).unwrap_or("");
                    let want = answer(&self.secret, "client", &mine);
                    if !same_secret(given.as_bytes(), want.as_bytes()) {
                        ok = false;
                        break;
                    }
                    verified = true;
                    let mut i = self.inner.lock().unwrap();
                    let folders = line(&json!({ "folders": i.folders }));
                    let c = Client {
                        tx: client.tx.clone(),
                        unread: client.unread.clone(),
                        kill: kill.clone(),
                    };
                    send(&c, &folders);
                    i.clients.insert(id, c);
                    continue;
                }
                if let Some(ask) = msg.get("ask").and_then(Value::as_array) {
                    let answer = line(&json!({ "badges": self.answer(ask) }));
                    send(&client, &answer);
                }
            }
            if !ok {
                break;
            }
        }
        kill.cancel();
        self.inner.lock().unwrap().clients.remove(&id);
    }

    fn answer(&self, ask: &[Value]) -> Map<String, Value> {
        let mut badges = Map::new();
        for p in ask.iter().take(MAX_ASK) {
            let Some(p) = p.as_str() else { continue };
            if !is_absolute(p) || p.contains('\0') {
                continue;
            }
            // an account being removed meanwhile: no badge
            let b = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (self.badge_of)(p)))
                .ok()
                .flatten();
            badges.insert(
                p.to_string(),
                Value::from(b.map(|b| b.as_str()).unwrap_or("")),
            );
        }
        badges
    }
}

fn broadcast(i: &mut Inner, msg: &str) {
    for c in i.clients.values() {
        send(c, msg);
    }
}

fn send(c: &Client, msg: &str) {
    if c.kill.is_cancelled() {
        return;
    }
    // A client that stopped reading (hung, suspended) must not make this process keep its output forever.
    if c.unread.load(Ordering::SeqCst) > MAX_UNREAD {
        c.kill.cancel();
        return;
    }
    c.unread.fetch_add(msg.len(), Ordering::SeqCst);
    if c.tx.send(msg.to_string()).is_err() {
        c.unread.fetch_sub(msg.len(), Ordering::SeqCst);
    }
}
