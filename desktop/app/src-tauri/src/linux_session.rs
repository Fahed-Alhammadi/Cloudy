//! What Cloudy asks of the Linux desktop over the session bus: that only one copy runs, notifications and their clicks,
//! showing a file in the file manager; and opening links and folders. Own code instead of Tauri's plugins: those use
//! zbus 5, which one malformed message can cut off from the bus (RUSTSEC-2026-0724).

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures_util::StreamExt as _;
use tauri::{AppHandle, Manager as _};
use tokio::sync::{Mutex, OnceCell};
use zbus::{Connection, Variant, connection, interface, proxy};

use crate::shell::Shell;

/// The one connection of this process: the bus ends a copy's name, and some desktops its notifications, with it.
static BUS: OnceCell<Connection> = OnceCell::const_new();

async fn bus() -> zbus::Result<&'static Connection> {
    BUS.get_or_try_init(Connection::session).await
}

// ---------------------------------------------------------------- only one copy

/// The name the running copy holds. Names, path and call as Tauri's plugin had them, so that a copy of 3.2.0 or older
/// and a newer one still find each other.
static NAME: OnceLock<String> = OnceLock::new();

struct Running<F>(F);

#[interface(name = "org.SingleInstance.DBus")]
impl<F: Fn() + Send + Sync + 'static> Running<F> {
    fn execute_callback(&self, _argv: Vec<String>, _cwd: String) {
        (self.0)();
    }
}

fn name_and_path(identifier: &str) -> (String, String) {
    let name = format!("{identifier}.SingleInstance");
    let path = format!("/{}", name.replace('.', "/").replace('-', "_"));
    (name, path)
}

/// Takes the name, or asks the copy that has it to show its window (`None`).
async fn take(
    identifier: &str,
    show: impl Fn() + Send + Sync + 'static,
) -> zbus::Result<Option<Connection>> {
    let (name, path) = name_and_path(identifier);
    let mine = connection::Builder::session()
        .name(name.as_str())
        .replace_existing_names(false)
        .allow_name_replacements(false)
        .serve_at(path.as_str(), Running(show))
        .build()
        .await;
    match mine {
        Ok(conn) => Ok(Some(conn)),
        Err(zbus::Error::NameTaken) => {
            let argv: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            Connection::session()
                .await?
                .call_method(
                    Some(name.as_str()),
                    path.as_str(),
                    Some("org.SingleInstance.DBus"),
                    "ExecuteCallback",
                    &(argv, String::new()),
                )
                .await?;
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// At the start, before anything else: true when this is the only copy. Else the running one has shown its window.
pub fn only_copy(app: &AppHandle) -> bool {
    let handle = app.clone();
    let show = move || {
        if let Some(shell) = handle.try_state::<Arc<Shell>>() {
            shell.show_window();
        }
    };
    let identifier = app.config().identifier.clone();
    let asked = tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(10), take(&identifier, show)).await
    });
    match asked {
        Ok(Ok(Some(conn))) => {
            let _ = NAME.set(name_and_path(&identifier).0);
            let _ = BUS.set(conn);
            true
        }
        Ok(Ok(None)) => false,
        // Without a session bus there is no way to find another copy.
        Ok(Err(e)) => {
            eprintln!("Cloudy: other copies cannot be found: {e}");
            true
        }
        // The other copy has the name but does not answer: two at once would sync the same folders.
        Err(_) => {
            eprintln!("Cloudy is already running, but does not answer.");
            false
        }
    }
}

/// Before a restart: the new copy starts while this one still ends, and must not take it for a running one.
pub fn give_up_name() {
    if let (Some(name), Some(conn)) = (NAME.get(), BUS.get()) {
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(Duration::from_secs(2), conn.release_name(name.as_str()))
                .await;
        });
    }
}

// ---------------------------------------------------------------- notifications

#[proxy(
    interface = "org.freedesktop.Notifications",
    default_service = "org.freedesktop.Notifications",
    default_path = "/org/freedesktop/Notifications"
)]
trait Notifications {
    #[allow(clippy::too_many_arguments)]
    fn notify(
        &self,
        app_name: &str,
        replaces_id: u32,
        app_icon: &str,
        summary: &str,
        body: &str,
        actions: &[&str],
        hints: HashMap<&str, &Variant<'_>>,
        expire_timeout: i32,
    ) -> zbus::Result<u32>;

    #[zbus(signal)]
    fn action_invoked(&self, id: u32, action_key: String) -> zbus::Result<()>;

    #[zbus(signal)]
    fn notification_closed(&self, id: u32, reason: u32) -> zbus::Result<()>;
}

/// The page and the account a notification is about.
type About = (Option<String>, Option<String>);
type Clicked = Box<dyn Fn(About) + Send + Sync>;

pub struct Notifier {
    clicked: Clicked,
    shown: Mutex<HashMap<u32, About>>,
    listening: OnceCell<()>,
}

impl Notifier {
    pub fn new(clicked: impl Fn(About) + Send + Sync + 'static) -> Arc<Notifier> {
        Arc::new(Notifier {
            clicked: Box::new(clicked),
            shown: Mutex::default(),
            listening: OnceCell::new(),
        })
    }

    /// Shows a notification; a click on it goes to `clicked`.
    pub fn show(self: &Arc<Self>, title: String, body: String, about: About) {
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            let shown = async { me.send(bus().await?, &title, &body, about).await };
            if let Err(e) = shown.await {
                eprintln!("Cloudy: notification: {e}");
            }
        });
    }

    async fn send(
        self: &Arc<Self>,
        conn: &Connection,
        title: &str,
        body: &str,
        about: About,
    ) -> zbus::Result<()> {
        let server = NotificationsProxy::new(conn).await?;
        self.listening
            .get_or_try_init(|| self.clone().listen(server.clone()))
            .await?;
        // Held while it is sent: a click that comes back at once waits until the number is known.
        let mut shown = self.shown.lock().await;
        // "default" is the click on the notification itself; it is only reported when it was offered.
        let id = server
            .notify(
                "Cloudy",
                0,
                "cloudy",
                title,
                body,
                &["default", ""],
                HashMap::new(),
                -1,
            )
            .await?;
        shown.insert(id, about);
        Ok(())
    }

    async fn listen(self: Arc<Self>, server: NotificationsProxy<'static>) -> zbus::Result<()> {
        let mut clicks = server.receive_action_invoked().await?;
        let mut closed = server.receive_notification_closed().await?;
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    // In this order: some desktops report the click and the closing right after each other.
                    biased;
                    Some(c) = clicks.next() => {
                        let Ok(a) = c.args() else { continue };
                        let about = self.shown.lock().await.get(a.id()).cloned();
                        if a.action_key() == "default" && let Some(about) = about {
                            (self.clicked)(about);
                        }
                    }
                    Some(c) = closed.next() => {
                        if let Ok(a) = c.args() {
                            self.shown.lock().await.remove(a.id());
                        }
                    }
                    else => break,
                }
            }
        });
        Ok(())
    }
}

// ---------------------------------------------------------------- opening things

/// A link in the browser, a folder in the file manager.
pub fn open(what: impl AsRef<OsStr>) {
    use std::os::unix::process::CommandExt as _;
    use std::process::Stdio;
    let what = what.as_ref().to_os_string();
    // A thread of its own: without a desktop's own opener, xdg-open ends only when the program it started does.
    std::thread::spawn(move || {
        for mut command in ::open::commands(&what) {
            for (name, value) in outside(std::env::vars_os()) {
                match value {
                    Some(v) => command.env(name, v),
                    None => command.env_remove(name),
                };
            }
            command
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0);
            let started = std::time::Instant::now();
            match command.status() {
                Ok(s) if s.success() => return,
                // It did open: the program ran for a while and then ended with an error of its own.
                Ok(_) if started.elapsed() > Duration::from_secs(5) => return,
                Ok(s) => eprintln!("Cloudy: open: {:?}: {s}", command.get_program()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {} // the next one
                Err(e) => eprintln!("Cloudy: open: {:?}: {e}", command.get_program()),
            }
        }
        eprintln!("Cloudy: open: nothing could open it");
    });
}

/// An AppImage starts with paths into itself (its libraries, GTK's modules, ...). A program it opens would load those
/// and often fail to start. What to change for it: the variables with such paths, without them (`None`: not set).
fn outside(vars: impl Iterator<Item = (OsString, OsString)>) -> Vec<(OsString, Option<OsString>)> {
    let vars: Vec<_> = vars.collect();
    let Some(appdir) = vars.iter().find(|(k, _)| k == "APPDIR").map(|(_, v)| v) else {
        return vec![];
    };
    // After an update the variables also name the folder of the AppImage that started this one.
    let inside = |p: &Path| {
        p.starts_with(appdir)
            || p.components()
                .any(|c| c.as_os_str().to_string_lossy().starts_with(".mount_"))
    };
    // Set by the AppImage without a path in them.
    let own = [
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
        "GTK_THEME",
        "PYTHONDONTWRITEBYTECODE",
    ];
    vars.iter()
        .filter_map(|(name, value)| {
            if own.iter().any(|o| name == o) {
                return Some((name.clone(), None));
            }
            let all: Vec<_> = std::env::split_paths(value).collect();
            if !all.iter().any(|p| inside(p)) {
                return None;
            }
            let rest = all.into_iter().filter(|p| !inside(p) && p != Path::new(""));
            let rest = std::env::join_paths(rest).ok().filter(|r| !r.is_empty());
            Some((name.clone(), rest))
        })
        .collect()
}

/// Selects a file in the file manager; where none can do that, opens its folder.
pub fn show_in_file_manager(path: String) {
    tauri::async_runtime::spawn(async move {
        let shown = async { select(bus().await?, Path::new(&path)).await };
        if let Err(e) = shown.await {
            eprintln!("Cloudy: show: {e}");
            if let Some(folder) = Path::new(&path).parent() {
                open(folder);
            }
        }
    });
}

async fn select(conn: &Connection, path: &Path) -> zbus::Result<()> {
    let fail = |e: String| zbus::Error::Failure(e);
    let path = std::fs::canonicalize(path).map_err(|e| fail(e.to_string()))?;
    let uri = url::Url::from_file_path(&path).map_err(|()| fail("not a file address".into()))?;
    conn.call_method(
        Some("org.freedesktop.FileManager1"),
        "/org/freedesktop/FileManager1",
        Some("org.freedesktop.FileManager1"),
        "ShowItems",
        &(vec![uri.as_str()], ""),
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use tokio::sync::mpsc;
    use zbus::object_server::SignalEmitter;

    use super::*;

    /// CI runs these in a session bus of their own; without one there is nothing to test.
    async fn own_bus() -> Option<Connection> {
        let conn = Connection::session().await.ok();
        assert!(
            conn.is_some() || std::env::var("CLOUDY_TEST_KEYRING").is_err(),
            "no session bus"
        );
        conn
    }

    #[test]
    fn the_name_older_versions_use() {
        let (name, path) = name_and_path("io.cloudy.desktop");
        assert_eq!(name, "io.cloudy.desktop.SingleInstance");
        assert_eq!(path, "/io/cloudy/desktop/SingleInstance");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_second_copy_makes_the_first_show_itself() {
        if own_bus().await.is_none() {
            return;
        }
        let id = format!("io.cloudy.test{}", std::process::id());
        let (tx, mut rx) = mpsc::unbounded_channel();
        let first = take(&id, move || tx.send(()).unwrap()).await.unwrap();
        assert!(first.is_some());
        assert!(
            take(&id, || panic!("the second one"))
                .await
                .unwrap()
                .is_none()
        );
        assert!(rx.try_recv().is_ok(), "asked before the second one ended");
        // once the first is gone, or gave up its name, the next one is the only copy
        let first = first.unwrap();
        first
            .release_name(name_and_path(&id).0.as_str())
            .await
            .unwrap();
        assert!(take(&id, || ()).await.unwrap().is_some());
    }

    /// A stand-in for the desktop's notification server.
    struct Server(
        AtomicU32,
        mpsc::UnboundedSender<(String, String, Vec<String>)>,
    );

    #[interface(name = "org.freedesktop.Notifications")]
    impl Server {
        #[allow(clippy::too_many_arguments)]
        fn notify(
            &self,
            _app: &str,
            _replaces: u32,
            _icon: &str,
            summary: String,
            body: String,
            actions: Vec<String>,
            _hints: HashMap<String, zbus::OwnedVariant>,
            _timeout: i32,
        ) -> u32 {
            let _ = self.1.send((summary, body, actions));
            self.0.fetch_add(1, Ordering::SeqCst) + 1
        }

        #[zbus(signal)]
        async fn action_invoked(e: &SignalEmitter<'_>, id: u32, key: &str) -> zbus::Result<()>;

        #[zbus(signal)]
        async fn notification_closed(e: &SignalEmitter<'_>, id: u32, why: u32) -> zbus::Result<()>;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_click_says_what_the_notification_was_about() {
        const PATH: &str = "/org/freedesktop/Notifications";
        let Some(client) = own_bus().await else {
            return;
        };
        let (tx, mut asked) = mpsc::unbounded_channel();
        let server = connection::Builder::session()
            .name("org.freedesktop.Notifications")
            .replace_existing_names(false)
            .serve_at(PATH, Server(AtomicU32::new(0), tx))
            .build()
            .await;
        let Ok(server) = server else {
            return; // a real desktop: not the place for a stand-in
        };
        let (tx, mut clicked) = mpsc::unbounded_channel();
        let n = Notifier::new(move |about| tx.send(about).unwrap());
        let about = |p: &str| (Some(p.to_string()), Some("a1".to_string()));
        n.send(&client, "One", "first", about("conflicts"))
            .await
            .unwrap();
        n.send(&client, "Two", "second", (None, None))
            .await
            .unwrap();
        let (title, body, actions) = asked.recv().await.unwrap();
        assert_eq!((title.as_str(), body.as_str()), ("One", "first"));
        assert_eq!(actions, ["default", ""]);

        let e = SignalEmitter::new(&server, PATH).unwrap();
        // another program's notification, then ours: the second, the first, and the first again after it closed
        Server::action_invoked(&e, 99, "default").await.unwrap();
        Server::action_invoked(&e, 2, "default").await.unwrap();
        Server::action_invoked(&e, 1, "default").await.unwrap();
        let wait = Duration::from_secs(5);
        assert_eq!(
            tokio::time::timeout(wait, clicked.recv()).await.unwrap(),
            Some((None, None))
        );
        let first = tokio::time::timeout(wait, clicked.recv()).await.unwrap();
        assert_eq!(first, Some(about("conflicts")));
        Server::notification_closed(&e, 1, 2).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        Server::action_invoked(&e, 1, "default").await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(clicked.try_recv().is_err());
    }

    #[test]
    fn an_opened_program_gets_the_desktops_own_paths() {
        let vars = |v: &[(&str, &str)]| {
            let v: Vec<_> = v.iter().map(|(a, b)| (a.into(), b.into())).collect();
            outside(v.into_iter())
        };
        let got = vars(&[
            ("HOME", "/home/me"),
            ("APPDIR", "/tmp/.mount_CloudyB"),
            (
                "LD_LIBRARY_PATH",
                "/tmp/.mount_CloudyB/usr/lib/:/tmp/.mount_CloudyA/usr/lib/:",
            ),
            (
                "PATH",
                "/tmp/.mount_CloudyB/usr/bin/:/usr/local/bin:/usr/bin",
            ),
            ("GTK_THEME", "Adwaita:light"),
            ("LANG", "en_US.UTF-8"),
        ]);
        let want: [(&str, Option<&str>); 4] = [
            ("APPDIR", None),
            ("LD_LIBRARY_PATH", None),
            ("PATH", Some("/usr/local/bin:/usr/bin")),
            ("GTK_THEME", None),
        ];
        let want: Vec<(OsString, Option<OsString>)> = want
            .iter()
            .map(|(k, v)| (k.into(), v.map(Into::into)))
            .collect();
        assert_eq!(got, want);
        // extracted instead of mounted
        let got = vars(&[
            ("APPDIR", "/tmp/appimage_extracted_1"),
            ("GTK_PATH", "/tmp/appimage_extracted_1/x"),
        ]);
        assert_eq!(got[1], ("GTK_PATH".into(), None));
        // not an AppImage: nothing changes, also the user's own theme
        assert!(vars(&[("GTK_THEME", "Mine"), ("PATH", "/usr/bin")]).is_empty());
    }

    #[tokio::test]
    async fn a_file_that_is_gone_is_not_shown() {
        if let Some(conn) = own_bus().await {
            assert!(select(&conn, Path::new("/nowhere/at all")).await.is_err());
        }
    }
}
