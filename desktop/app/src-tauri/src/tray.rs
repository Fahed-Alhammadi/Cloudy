//! The tray icon. A left or a right click opens the tray panel (flyout.rs), a double click the window, the same on
//! macOS, Windows and KDE. Where the desktop draws the menu itself (GNOME and the other Linux desktops) there is a
//! short menu instead, built from the core's `menu` model (pushed at most once a second, only when it changed).
//!
//! The icon is the cloud alone, monochrome like the system's own icons: Windows a white cloud on a dark taskbar, a
//! black one on a light taskbar (the system's own light/dark setting, looked at every 10 s); Linux a white cloud;
//! macOS a template image.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::Rect;
use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

use crate::flyout;
use crate::shell::{Shell, shown_name};

const MAC: &[u8] = include_bytes!("../../../assets/icons/trayMacTemplate@2x.png");
const LINUX: &[u8] = include_bytes!("../../../assets/icons/tray@2x.png");
#[cfg(windows)]
const WIN_WHITE: &[u8] = include_bytes!("../../../assets/icons/tray-white.ico");
#[cfg(windows)]
const WIN_BLACK: &[u8] = include_bytes!("../../../assets/icons/tray-black.ico");

pub fn icon() -> tauri::Result<Image<'static>> {
    #[cfg(windows)]
    {
        return Image::from_bytes(if taskbar_dark() { WIN_WHITE } else { WIN_BLACK });
    }
    #[allow(unreachable_code)]
    Image::from_bytes(if cfg!(target_os = "macos") {
        MAC
    } else {
        LINUX
    })
}

/// Windows: whether the taskbar is dark ("Choose your default Windows mode"; dark unless it says light).
#[cfg(windows)]
fn taskbar_dark() -> bool {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|k| k.get_value::<u32, _>("SystemUsesLightTheme"))
        .map(|light| light == 0)
        .unwrap_or(true)
}

/// The icon as it was made: Tauri's, or Cloudy's own on KDE and GNOME (linux_tray.rs).
#[derive(Clone)]
pub enum Tray {
    Tauri(TrayIcon),
    #[cfg(target_os = "linux")]
    Own(crate::linux_tray::Handle),
}

pub fn create(shell: &Arc<Shell>) -> tauri::Result<Tray> {
    #[cfg(target_os = "linux")]
    if let Some(own) = crate::linux_tray::create(shell) {
        return Ok(Tray::Own(own));
    }
    let app = &shell.app;
    let weak = Arc::downgrade(shell);
    let builder = TrayIconBuilder::with_id("cloudy")
        .icon_templated(icon()?) // a template image on macOS (drawn in the menu bar's colour); the plain icon elsewhere
        .tooltip("Cloudy")
        .on_tray_icon_event(move |_tray, e| {
            if let TrayIconEvent::Click {
                button,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = e
                && button != MouseButton::Middle
                && let Some(shell) = weak.upgrade()
            {
                clicked(&shell, button == MouseButton::Right, Some(&rect));
            }
        });
    #[cfg(target_os = "linux")]
    let builder = {
        let weak = Arc::downgrade(shell);
        builder
            .menu(&menu::build(app, &menu::starting())?)
            .on_menu_event(move |_app, e| {
                if let Some(shell) = weak.upgrade() {
                    menu::chosen(&shell, e.id().as_ref());
                }
            })
    };
    let tray = builder.build(app)?;
    #[cfg(windows)]
    {
        // The taskbar switched light/dark: the other icon.
        let t = tray.clone();
        std::thread::spawn(move || {
            let mut dark = taskbar_dark();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(10));
                let now = taskbar_dark();
                if now != dark {
                    dark = now;
                    if let Ok(i) = icon() {
                        let _ = t.set_icon(Some(i));
                    }
                }
            }
        });
    }
    Ok(Tray::Tauri(tray))
}

/// A new model from the core.
pub fn apply(shell: &Arc<Shell>, model: &Value) {
    let me = shell.clone();
    let model = model.clone();
    let _ = shell.app.run_on_main_thread(move || {
        let tray = me.tray.lock().unwrap().clone();
        let tip = &shown_name(model["tooltip"].as_str().unwrap_or("Cloudy"));
        match tray {
            Some(Tray::Tauri(tray)) => {
                #[cfg(target_os = "linux")]
                match menu::build(&me.app, &menu::entries(&model)) {
                    Ok(menu) => {
                        let _ = tray.set_menu(Some(menu));
                    }
                    Err(e) => eprintln!("Cloudy: tray menu: {e}"),
                }
                let _ = tray.set_tooltip(Some(tip));
            }
            #[cfg(target_os = "linux")]
            Some(Tray::Own(own)) => own.set(tip, menu::entries(&model)),
            None => {}
        }
    });
}

// ---------------------------------------------------------------- clicks

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Do {
    Panel,
    Window,
}

/// Tells a double click from two single ones. The first click acts at once (the panel opens without a wait); a second
/// one with the same button soon after means the window.
#[derive(Default)]
pub struct Clicks {
    last: Option<(Instant, bool)>,
}

impl Clicks {
    pub fn click(&mut self, right: bool, now: Instant, limit: Duration) -> Do {
        if let Some((at, button)) = self.last.take()
            && button == right
            && now.duration_since(at) <= limit
        {
            return Do::Window;
        }
        self.last = Some((now, right));
        Do::Panel
    }

    /// The panel is up. Making it the first time takes a while, and clicks wait meanwhile: that time does not count.
    pub fn done(&mut self, now: Instant) {
        if let Some((at, _)) = &mut self.last {
            *at = now;
        }
    }

    /// A click that landed on the panel instead of the icon: whether it was the second one of a double click.
    pub fn second(&mut self, now: Instant, limit: Duration) -> bool {
        self.last
            .take()
            .is_some_and(|(at, _)| now.duration_since(at) <= limit)
    }
}

/// The system's own double-click time.
fn double_click_time() -> Duration {
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetDoubleClickTime() -> u32;
        }
        // SAFETY: takes nothing and only reads a system setting.
        return Duration::from_millis(u64::from(unsafe { GetDoubleClickTime() }));
    }
    #[cfg(target_os = "macos")]
    return crate::mac::double_click_time();
    #[allow(unreachable_code)]
    Duration::from_millis(400)
}

/// A click on the icon (when the button was let go), at the icon's place on screen.
pub fn clicked(shell: &Arc<Shell>, right: bool, icon: Option<&Rect>) {
    let what = shell
        .clicks
        .lock()
        .unwrap()
        .click(right, Instant::now(), double_click_time());
    match what {
        Do::Panel => {
            flyout::toggle(shell, icon);
            shell.clicks.lock().unwrap().done(Instant::now());
        }
        Do::Window => {
            flyout::hide(shell);
            shell.show_window();
        }
    }
}

/// A click on the panel right after it opened (it may cover the icon: Windows' hidden icons).
pub fn clicked_panel(shell: &Shell) {
    let mut clicks = shell.clicks.lock().unwrap();
    if clicks.second(Instant::now(), double_click_time()) {
        flyout::hide(shell);
        shell.show_window();
    }
}

// ---------------------------------------------------------------- the short menu (Linux)

#[cfg(any(target_os = "linux", test))]
pub mod menu {
    use super::*;

    /// One line of the menu: `id` says what it does ("" a line of text, "-" a separator).
    #[derive(Debug, Clone, PartialEq, Default)]
    pub struct Entry {
        pub id: String,
        pub text: String,
        pub enabled: bool,
        pub children: Vec<Entry>,
    }

    fn item(id: impl Into<String>, text: impl Into<String>, enabled: bool) -> Entry {
        Entry {
            id: id.into(),
            text: shown_name(&text.into()),
            enabled,
            children: vec![],
        }
    }

    fn separator() -> Entry {
        item("-", "", false)
    }

    /// Until the core's first model arrives.
    #[cfg(target_os = "linux")]
    pub fn starting() -> Vec<Entry> {
        vec![
            item("", "Starting…", false),
            item("quit", "Quit Cloudy", true),
        ]
    }

    /// Open its folder, sync now, pause or resume.
    fn account(a: &Value) -> Vec<Entry> {
        let id = a["id"].as_str().unwrap_or_default();
        let b = |k: &str| a[k].as_bool().unwrap_or(false);
        let (running, paused) = (b("running"), b("paused"));
        vec![
            item(format!("folder:{id}"), "Open folder", b("folder")),
            item(format!("sync:{id}"), "Sync now", running && !paused),
            if paused {
                item(format!("resume:{id}"), "Resume syncing", true)
            } else {
                item(format!("pause:{id}"), "Pause syncing", running)
            },
        ]
    }

    /// Status, Open Cloudy, the account's actions (several accounts: a submenu each), Settings, the update, Quit.
    pub fn entries(model: &Value) -> Vec<Entry> {
        let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let accounts = model["accounts"].as_array().cloned().unwrap_or_default();
        let mut v = match accounts.as_slice() {
            [] => vec![item("", "Not signed in", false)],
            [a] => vec![item("", s(&a["statusText"]), false)],
            _ => vec![item("", s(&model["text"]), false)],
        };
        v.push(separator());
        v.push(item("open", "Open Cloudy", true));
        match accounts.as_slice() {
            [a] => v.extend(account(a)),
            all => v.extend(all.iter().map(|a| Entry {
                children: account(a),
                ..item(
                    "",
                    format!("{} · {}", s(&a["label"]), s(&a["statusText"])),
                    true,
                )
            })),
        }
        v.push(separator());
        v.push(item("settings", "Settings", true));
        let u = &model["update"];
        let version = s(&u["version"]);
        if u["state"] == "ready" {
            v.push(item(
                "install",
                format!("Restart to update to {version}"),
                true,
            ));
        } else if u["state"] == "available" && s(&u["url"]).starts_with("https://github.com/") {
            v.push(item("download", format!("Download Cloudy {version}"), true));
        }
        v.push(item("quit", "Quit Cloudy", true));
        v
    }

    #[cfg(target_os = "linux")]
    pub fn build(
        app: &tauri::AppHandle,
        entries: &[Entry],
    ) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
        let items = items(app, entries)?;
        let refs: Vec<_> = items.iter().map(|b| b.as_ref()).collect();
        tauri::menu::Menu::with_items(app, &refs)
    }

    #[cfg(target_os = "linux")]
    type Items = Vec<Box<dyn tauri::menu::IsMenuItem<tauri::Wry>>>;

    #[cfg(target_os = "linux")]
    fn items(app: &tauri::AppHandle, entries: &[Entry]) -> tauri::Result<Items> {
        use tauri::menu::{MenuItem, PredefinedMenuItem, Submenu};
        let mut out: Items = vec![];
        for e in entries {
            out.push(if e.id == "-" {
                Box::new(PredefinedMenuItem::separator(app)?)
            } else if !e.children.is_empty() {
                let sub = items(app, &e.children)?;
                let refs: Vec<_> = sub.iter().map(|b| b.as_ref()).collect();
                Box::new(Submenu::with_items(app, &e.text, e.enabled, &refs)?)
            } else {
                Box::new(MenuItem::with_id(
                    app,
                    &e.id,
                    &e.text,
                    e.enabled,
                    None::<&str>,
                )?)
            });
        }
        Ok(out)
    }

    /// A menu item was chosen.
    #[cfg(target_os = "linux")]
    pub fn chosen(shell: &Arc<Shell>, id: &str) {
        let (what, account) = id.split_once(':').unwrap_or((id, ""));
        let a = || vec![Value::from(account)];
        match what {
            "folder" => shell.spawn_call("openFolder", a()),
            "sync" => shell.spawn_call("syncNow", a()),
            "pause" => shell.spawn_call("pause", a()),
            "resume" => shell.spawn_call("resume", a()),
            // as the panel's Settings button: the first account's Settings page
            "settings" => shell.spawn_call("flyoutDo", vec!["settings".into()]),
            "install" => shell.spawn_call("installUpdate", vec![]),
            "download" => shell.spawn_call("openRelease", vec![]),
            "open" => shell.show_window(),
            "quit" => shell.quit(),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const LIMIT: Duration = Duration::from_millis(400);

    #[test]
    fn two_quick_clicks_open_the_window() {
        let mut c = Clicks::default();
        let t = Instant::now();
        let ms = |n| t + Duration::from_millis(n);
        assert_eq!(c.click(false, ms(0), LIMIT), Do::Panel);
        assert_eq!(c.click(false, ms(200), LIMIT), Do::Window);
        // a third quick click starts again
        assert_eq!(c.click(false, ms(300), LIMIT), Do::Panel);
        // too slow, or the other button: two single clicks
        assert_eq!(c.click(false, ms(800), LIMIT), Do::Panel);
        assert_eq!(c.click(true, ms(900), LIMIT), Do::Panel);
        assert_eq!(c.click(true, ms(1000), LIMIT), Do::Window);
        // the first panel took two seconds to make, the second click waited for it
        assert_eq!(c.click(false, ms(2000), LIMIT), Do::Panel);
        c.done(ms(4000));
        assert_eq!(c.click(false, ms(4001), LIMIT), Do::Window);
        // the second click fell on the panel; a later one there is an ordinary click
        assert_eq!(c.click(false, ms(6000), LIMIT), Do::Panel);
        assert!(c.second(ms(6200), LIMIT));
        assert_eq!(c.click(false, ms(8000), LIMIT), Do::Panel);
        assert!(!c.second(ms(9000), LIMIT));
    }

    fn ids(v: &[menu::Entry]) -> Vec<&str> {
        v.iter().map(|e| e.id.as_str()).collect()
    }

    #[test]
    fn the_short_menu() {
        let a = json!({ "id": "a1", "label": "Me", "statusText": "Up to date", "folder": true, "running": true, "paused": false });
        let one = menu::entries(&json!({ "text": "Up to date", "accounts": [a] }));
        assert_eq!(
            ids(&one),
            [
                "",
                "-",
                "open",
                "folder:a1",
                "sync:a1",
                "pause:a1",
                "-",
                "settings",
                "quit"
            ]
        );
        assert!(!one[0].enabled && one[4].enabled);

        let mut b = a.clone();
        b["id"] = "b2".into();
        b["paused"] = true.into();
        let two = menu::entries(&json!({ "text": "Up to date", "accounts": [a, b],
            "update": { "state": "ready", "version": "9.9.9" } }));
        assert_eq!(
            ids(&two),
            ["", "-", "open", "", "", "-", "settings", "install", "quit"]
        );
        assert_eq!(ids(&two[4].children), ["folder:b2", "sync:b2", "resume:b2"]);
        assert!(!two[4].children[1].enabled, "no Sync now while paused");

        let none = menu::entries(&json!({ "accounts": [] }));
        assert_eq!(ids(&none), ["", "-", "open", "-", "settings", "quit"]);
    }

    #[test]
    fn a_download_link_only_to_github() {
        let m = |url: &str| {
            let v = menu::entries(&json!({ "accounts": [],
                "update": { "state": "available", "version": "9.9.9", "url": url } }));
            ids(&v).contains(&"download")
        };
        assert!(m("https://github.com/x/y"));
        assert!(!m("https://example.com/x"));
    }
}
