//! Cloudy's own tray icon on KDE and GNOME (the StatusNotifierItem protocol over D-Bus): Tauri's hears no clicks on
//! Linux.
//!   KDE    asks an icon that has no menu to show its own, so both clicks open the tray panel (tray.rs `clicked`)
//!   GNOME  (its AppIndicator extension) hides an icon without a menu and draws the menu itself: the short one is
//!          served here (com.canonical.dbusmenu); a double click is reported and opens the window
//! Other desktops keep Tauri's icon with the short menu.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Weak};

use tauri::{PhysicalPosition, PhysicalSize, Rect};
use zbus::object_server::SignalEmitter;
use zbus::{Connection, ObjectPath, OwnedVariant, Structure, Variant, connection, fdo, interface};

use crate::shell::Shell;
use crate::tray::{self, menu, menu::Entry};

const ITEM: &str = "/StatusNotifierItem";
const MENU: &str = "/MenuBar";
const WATCHER: &str = "org.kde.StatusNotifierWatcher";

#[derive(Debug, PartialEq, Clone, Copy)]
enum Desktop {
    Kde,
    Gnome,
}

fn desktop(current: &str) -> Option<Desktop> {
    let is = |name: &str| current.split(':').any(|d| d.eq_ignore_ascii_case(name));
    if is("KDE") {
        Some(Desktop::Kde)
    } else if is("GNOME") || is("Unity") {
        Some(Desktop::Gnome)
    } else {
        None
    }
}

/// (width, height, ARGB32 in network byte order), as the protocol wants it.
type Pixmap = (i32, i32, Vec<u8>);

struct State {
    shell: Weak<Shell>,
    gnome: bool,
    icon: Vec<Pixmap>,
    tip: Mutex<String>,
    entries: Mutex<Vec<Entry>>,
    revision: AtomicU32,
}

#[derive(Clone)]
pub struct Handle {
    state: Arc<State>,
    conn: Arc<tokio::sync::OnceCell<Connection>>,
}

/// None on other desktops, or without a session bus: Tauri's icon is used.
pub fn create(shell: &Arc<Shell>) -> Option<Handle> {
    let kind = desktop(&std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default())?;
    std::env::var_os("DBUS_SESSION_BUS_ADDRESS")?;
    let image = tray::icon().ok()?;
    let argb = image
        .rgba()
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|[r, g, b, a]| [*a, *r, *g, *b])
        .collect();
    let handle = Handle {
        state: Arc::new(State {
            shell: Arc::downgrade(shell),
            gnome: kind == Desktop::Gnome,
            icon: vec![(image.width() as i32, image.height() as i32, argb)],
            tip: Mutex::new("Cloudy".into()),
            entries: Mutex::new(menu::starting()),
            revision: AtomicU32::new(1),
        }),
        conn: Arc::default(),
    };
    let h = handle.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = h.serve().await {
            eprintln!("Cloudy: tray: {e}");
        }
    });
    Some(handle)
}

impl Handle {
    async fn serve(&self) -> zbus::Result<()> {
        use futures_util::StreamExt as _;
        let conn = connection::Builder::session()
            .serve_at(ITEM, Item(self.state.clone()))
            .serve_at(MENU, Menu(self.state.clone()))
            .build()
            .await?;
        let _ = self.conn.set(conn.clone());
        // Now, and again whenever the desktop's tray (re)starts: at login it may come later than Cloudy.
        let dbus = fdo::DBusProxy::new(&conn).await?;
        let mut changes = dbus
            .receive_name_owner_changed_with_args(&[(0, WATCHER)])
            .await?;
        register(&conn).await;
        while let Some(change) = changes.next().await {
            if change.args().is_ok_and(|a| a.new_owner().is_some()) {
                register(&conn).await;
            }
        }
        Ok(())
    }

    /// A new tooltip and menu.
    pub fn set(&self, tip: &str, entries: Vec<Entry>) {
        *self.state.tip.lock().unwrap() = tip.into();
        *self.state.entries.lock().unwrap() = entries;
        let revision = self.state.revision.fetch_add(1, Ordering::SeqCst) + 1;
        let Some(conn) = self.conn.get().cloned() else {
            return;
        };
        tauri::async_runtime::spawn(async move {
            if let Ok(e) = SignalEmitter::new(&conn, ITEM) {
                let _ = Item::new_tool_tip(&e).await;
            }
            if let Ok(e) = SignalEmitter::new(&conn, MENU) {
                let _ = Menu::layout_updated(&e, revision, 0).await;
            }
        });
    }
}

async fn register(conn: &Connection) {
    let Some(name) = conn.unique_name() else {
        return;
    };
    let r = conn
        .call_method(
            Some(WATCHER),
            "/StatusNotifierWatcher",
            Some(WATCHER),
            "RegisterStatusNotifierItem",
            &name.as_str(),
        )
        .await;
    if let Err(e) = r {
        // No tray (yet): asked again when one appears.
        eprintln!("Cloudy: no tray yet: {e}");
    }
}

struct Item(Arc<State>);

impl Item {
    fn click(&self, right: bool, x: i32, y: i32) {
        let Some(shell) = self.0.shell.upgrade() else {
            return;
        };
        if self.0.gnome {
            // The extension calls Activate for a double click only (a single one shows the menu).
            shell.show_window();
            return;
        }
        let app = shell.app.clone();
        let _ = app.run_on_main_thread(move || {
            // The protocol says where the click was, not where the icon is; (0, 0) is "not known" (Wayland).
            let at = (x, y) != (0, 0);
            let rect = Rect {
                position: PhysicalPosition::new(x, y).into(),
                size: PhysicalSize::new(1u32, 1u32).into(),
            };
            tray::clicked(&shell, right, at.then_some(&rect));
        });
    }
}

#[interface(name = "org.kde.StatusNotifierItem")]
impl Item {
    fn activate(&self, x: i32, y: i32) {
        self.click(false, x, y);
    }

    fn context_menu(&self, x: i32, y: i32) {
        self.click(true, x, y);
    }

    fn secondary_activate(&self, _x: i32, _y: i32) {}

    fn scroll(&self, _delta: i32, _orientation: &str) {}

    #[zbus(property)]
    fn category(&self) -> &str {
        "ApplicationStatus"
    }

    #[zbus(property)]
    fn id(&self) -> &str {
        "cloudy"
    }

    #[zbus(property)]
    fn title(&self) -> &str {
        "Cloudy"
    }

    #[zbus(property)]
    fn status(&self) -> &str {
        "Active"
    }

    #[zbus(property)]
    fn window_id(&self) -> i32 {
        0
    }

    #[zbus(property)]
    fn item_is_menu(&self) -> bool {
        false
    }

    /// KDE: no menu, so it calls ContextMenu.
    #[zbus(property)]
    fn menu(&self) -> ObjectPath<'static> {
        ObjectPath::from_static_str_unchecked(if self.0.gnome { MENU } else { "/NO_DBUSMENU" })
    }

    #[zbus(property)]
    fn icon_name(&self) -> &str {
        ""
    }

    #[zbus(property)]
    fn icon_pixmap(&self) -> Vec<Pixmap> {
        self.0.icon.clone()
    }

    /// (icon name, icon, title, text)
    #[zbus(property)]
    fn tool_tip(&self) -> (String, Vec<Pixmap>, String, String) {
        let tip = self.0.tip.lock().unwrap().clone();
        (String::new(), vec![], tip, String::new())
    }

    #[zbus(signal)]
    async fn new_tool_tip(e: &SignalEmitter<'_>) -> zbus::Result<()>;
}

// ---------------------------------------------------------------- the menu GNOME draws

type Props = HashMap<String, OwnedVariant>;
/// (number, properties, children)
type Node = (i32, Props, Vec<Variant<'static>>);

/// The entries with their numbers: the root is 0, then counted from the top, children after their parent.
fn numbered(entries: &[Entry], next: &mut i32) -> Vec<(i32, Entry)> {
    let mut out = vec![];
    for e in entries {
        *next += 1;
        out.push((*next, e.clone()));
        out.extend(numbered(&e.children, next));
    }
    out
}

fn props(e: &Entry) -> Props {
    let mut p = Props::new();
    let mut set = |k: &str, v: Variant<'_>| {
        if let Ok(v) = v.try_to_owned() {
            p.insert(k.into(), v);
        }
    };
    // Every property is always sent: GNOME keeps the old ones of the item that had this number before.
    let line = e.id == "-";
    set("type", if line { "separator" } else { "standard" }.into());
    if line {
        set("label", "".into());
    } else {
        // "_" marks a keyboard letter in this protocol; twice, it is the character itself.
        set("label", e.text.replace('_', "__").into());
        set("enabled", e.enabled.into());
        let sub = if e.children.is_empty() { "" } else { "submenu" };
        set("children-display", sub.into());
    }
    p
}

fn nodes(entries: &[Entry], next: &mut i32, depth: i32) -> Vec<Variant<'static>> {
    let mut out = vec![];
    for e in entries {
        *next += 1;
        let id = *next;
        let below = nodes(&e.children, next, depth - 1);
        let children = if depth == 1 { vec![] } else { below };
        if let Ok(s) = Structure::builder()
            .add_field(id)
            .add_field(props(e))
            .add_field(children)
            .build()
        {
            out.push(Variant::from(s));
        }
    }
    out
}

struct Menu(Arc<State>);

impl Menu {
    fn all(&self) -> Vec<(i32, Entry)> {
        numbered(&self.0.entries.lock().unwrap(), &mut 0)
    }
}

#[interface(name = "com.canonical.dbusmenu")]
impl Menu {
    fn get_layout(
        &self,
        parent_id: i32,
        recursion_depth: i32,
        _property_names: Vec<String>,
    ) -> fdo::Result<(u32, Node)> {
        let revision = self.0.revision.load(Ordering::SeqCst);
        let depth = recursion_depth;
        if parent_id == 0 {
            let entries = self.0.entries.lock().unwrap().clone();
            let children = if depth == 0 {
                vec![]
            } else {
                nodes(&entries, &mut 0, depth)
            };
            let mut p = Props::new();
            if let Ok(v) = Variant::from("submenu").try_to_owned() {
                p.insert("children-display".into(), v);
            }
            return Ok((revision, (0, p, children)));
        }
        let (id, e) = self
            .all()
            .into_iter()
            .find(|(id, _)| *id == parent_id)
            .ok_or_else(|| fdo::Error::InvalidArgs("no such item".into()))?;
        let children = if depth == 0 {
            vec![]
        } else {
            nodes(&e.children, &mut { id }, depth)
        };
        Ok((revision, (id, props(&e), children)))
    }

    fn get_group_properties(
        &self,
        ids: Vec<i32>,
        _property_names: Vec<String>,
    ) -> Vec<(i32, Props)> {
        self.all()
            .iter()
            .filter(|(id, _)| ids.is_empty() || ids.contains(id))
            .map(|(id, e)| (*id, props(e)))
            .collect()
    }

    fn get_property(&self, id: i32, name: &str) -> fdo::Result<OwnedVariant> {
        self.all()
            .iter()
            .find(|(i, _)| *i == id)
            .and_then(|(_, e)| props(e).remove(name))
            .ok_or_else(|| fdo::Error::InvalidArgs("no such property".into()))
    }

    fn event(&self, id: i32, event_id: &str, _data: Variant<'_>, _timestamp: u32) {
        if event_id != "clicked" {
            return;
        }
        let entry = self.all().into_iter().find(|(i, _)| *i == id);
        if let (Some((_, e)), Some(shell)) = (entry, self.0.shell.upgrade())
            && e.enabled
        {
            menu::chosen(&shell, &e.id);
        }
    }

    fn event_group(&self, events: Vec<(i32, String, OwnedVariant, u32)>) -> Vec<i32> {
        for (id, kind, data, time) in events {
            self.event(id, &kind, data.into(), time);
        }
        vec![]
    }

    fn about_to_show(&self, _id: i32) -> bool {
        false
    }

    fn about_to_show_group(&self, _ids: Vec<i32>) -> (Vec<i32>, Vec<i32>) {
        (vec![], vec![])
    }

    #[zbus(property)]
    fn version(&self) -> u32 {
        3
    }

    #[zbus(property)]
    fn status(&self) -> &str {
        "normal"
    }

    #[zbus(property)]
    fn text_direction(&self) -> &str {
        "ltr"
    }

    #[zbus(property)]
    fn icon_theme_path(&self) -> Vec<String> {
        vec![]
    }

    #[zbus(signal)]
    async fn layout_updated(e: &SignalEmitter<'_>, revision: u32, parent: i32) -> zbus::Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn which_desktop() {
        assert_eq!(desktop("KDE"), Some(Desktop::Kde));
        assert_eq!(desktop("ubuntu:GNOME"), Some(Desktop::Gnome));
        assert_eq!(desktop("XFCE"), None);
        assert_eq!(desktop(""), None);
    }

    #[test]
    fn a_line_never_keeps_the_text_of_an_item() {
        let p = props(&Entry {
            id: "-".into(),
            ..Entry::default()
        });
        assert!(p.contains_key("label"));
        assert_eq!(p.keys().filter(|k| *k == "type").count(), 1);
    }

    #[test]
    fn items_are_numbered_from_the_top_with_children_after_their_parent() {
        let e = |id: &str, children| Entry {
            id: id.into(),
            children,
            ..Entry::default()
        };
        let all = vec![
            e("a", vec![]),
            e("b", vec![e("b1", vec![]), e("b2", vec![])]),
            e("c", vec![]),
        ];
        let n: Vec<_> = numbered(&all, &mut 0)
            .into_iter()
            .map(|(i, e)| (i, e.id))
            .collect();
        let want = [(1, "a"), (2, "b"), (3, "b1"), (4, "b2"), (5, "c")];
        assert_eq!(n, want.map(|(i, s)| (i, s.to_string())));
        // the layout counts the same way
        assert_eq!(nodes(&all, &mut 0, -1).len(), 3);
        let mut last = 0;
        nodes(&all, &mut last, -1);
        assert_eq!(last, 5);
    }
}
