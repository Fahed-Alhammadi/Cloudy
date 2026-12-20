//! The tray icon and its menu, built from the core's `menu` model (pushed at most once a second, only when it
//! changed): the first account's status, its recent items and what can be done, other accounts in submenus,
//! Settings…, the update, Quit. Windows: a left click opens the tray panel (flyout.rs), a right click the menu.
//! Linux: the menu (tray hosts report no clicks there, so it also has "Open Cloudy").
//!
//! The icon is the cloud alone, monochrome like the system's own icons: Windows a white cloud on a dark taskbar, a
//! black one on a light taskbar (the system's own light/dark setting, looked at every 10 s); Linux a white cloud;
//! macOS (development runs) a template image.

use std::sync::Arc;

use serde_json::Value;
use tauri::image::Image;
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Wry};

use crate::flyout;
use crate::shell::{Shell, dev_env, starting_menu};

const MAC: &[u8] = include_bytes!("../../../assets/icons/trayMacTemplate@2x.png");
const LINUX: &[u8] = include_bytes!("../../../assets/icons/tray@2x.png");
#[cfg(windows)]
const WIN_WHITE: &[u8] = include_bytes!("../../../assets/icons/tray-white.ico");
#[cfg(windows)]
const WIN_BLACK: &[u8] = include_bytes!("../../../assets/icons/tray-black.ico");

fn icon() -> tauri::Result<Image<'static>> {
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

/// Whether a left click opens the tray panel (Windows; development runs elsewhere with CLOUDY_DEV_FLYOUT).
fn panel_on_click() -> bool {
    cfg!(windows) || dev_env("CLOUDY_DEV_FLYOUT").is_some()
}

pub fn create(shell: &Arc<Shell>) -> tauri::Result<TrayIcon> {
    let app = &shell.app;
    let weak = Arc::downgrade(shell);
    let weak2 = weak.clone();
    let tray = TrayIconBuilder::with_id("cloudy")
        .icon_templated(icon()?) // a template image on macOS (drawn in the menu bar's colour); the plain icon elsewhere
        .tooltip("Cloudy")
        .menu(&starting_menu(app)?)
        .show_menu_on_left_click(!panel_on_click())
        .on_menu_event(move |app, e| {
            if let Some(shell) = weak.upgrade() {
                clicked(&shell, app, e.id().as_ref());
            }
        })
        .on_tray_icon_event(move |_tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = e
                && panel_on_click()
                && let Some(shell) = weak2.upgrade()
            {
                flyout::toggle(&shell, Some(&rect));
            }
        })
        .build(app)?;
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
    Ok(tray)
}

/// A new menu model from the core.
pub fn apply(shell: &Arc<Shell>, model: &Value) {
    let me = shell.clone();
    let model = model.clone();
    let _ = shell.app.run_on_main_thread(move || {
        let tray = me.tray.lock().unwrap().clone();
        let Some(tray) = tray else { return };
        match build(&me.app, &model) {
            Ok(menu) => {
                let _ = tray.set_menu(Some(menu));
            }
            Err(e) => eprintln!("Cloudy: tray menu: {e}"),
        }
        let tip = model["tooltip"].as_str().unwrap_or("Cloudy");
        let _ = tray.set_tooltip(Some(tip));
    });
}

type Items = Vec<Box<dyn IsMenuItem<Wry>>>;

fn item(
    app: &AppHandle,
    id: String,
    text: &str,
    enabled: bool,
    accel: Option<&str>,
) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    Ok(Box::new(MenuItem::with_id(app, id, text, enabled, accel)?))
}

fn line(app: &AppHandle, text: &str) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    item(app, "none".into(), text, false, None)
}

fn separator(app: &AppHandle) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    Ok(Box::new(PredefinedMenuItem::separator(app)?))
}

/// One account's entries: its status, what happened lately, open its folder and web page, sync now, pause or resume.
fn account_items(app: &AppHandle, a: &Value) -> tauri::Result<Items> {
    let id = a["id"].as_str().unwrap_or_default();
    let s = |k: &str| a[k].as_str().unwrap_or_default().to_string();
    let b = |k: &str| a[k].as_bool().unwrap_or(false);
    let mut items: Items = vec![line(app, &s("statusText"))?];
    let sub = s("statusSub");
    if !sub.is_empty() {
        items.push(line(app, &sub)?);
    }
    items.push(separator(app)?);
    let recent = a["recent"].as_array().cloned().unwrap_or_default();
    if !recent.is_empty() {
        items.push(line(app, "Recent")?);
        for x in &recent {
            let name = x["name"].as_str().unwrap_or_default();
            let kept = if x["keptBoth"] == true {
                " · kept both"
            } else {
                ""
            };
            let text = format!(
                "{}  {name}{kept}    {}",
                x["arrow"].as_str().unwrap_or("•"),
                x["when"].as_str().unwrap_or_default()
            );
            let path = x["path"].as_str().unwrap_or_default();
            items.push(item(
                app,
                format!("show:{id}:{path}"),
                &text,
                x["canShow"] == true,
                None,
            )?);
        }
        items.push(item(
            app,
            format!("activity:{id}"),
            "Show all activity…",
            true,
            None,
        )?);
        items.push(separator(app)?);
    }
    let (running, paused) = (b("running"), b("paused"));
    items.push(item(
        app,
        format!("folder:{id}"),
        "Open Cloudy folder",
        b("folder"),
        None,
    )?);
    items.push(item(
        app,
        format!("web:{id}"),
        "Open on the web",
        true,
        None,
    )?);
    items.push(item(
        app,
        format!("sync:{id}"),
        "Sync now",
        running && !paused,
        None,
    )?);
    items.push(if paused {
        item(app, format!("resume:{id}"), "Resume syncing", true, None)?
    } else {
        item(app, format!("pause:{id}"), "Pause syncing", running, None)?
    });
    Ok(items)
}

fn build(app: &AppHandle, model: &Value) -> tauri::Result<Menu<Wry>> {
    let accounts = model["accounts"].as_array().cloned().unwrap_or_default();
    let mut items: Items = vec![];
    match accounts.split_first() {
        None => items.push(line(app, "Not signed in")?),
        Some((first, others)) => {
            items.extend(account_items(app, first)?);
            if !others.is_empty() {
                items.push(separator(app)?);
                for a in others {
                    let title = format!(
                        "{} · {} — {}",
                        a["label"].as_str().unwrap_or_default(),
                        a["host"].as_str().unwrap_or_default(),
                        a["statusText"].as_str().unwrap_or_default()
                    );
                    let sub = account_items(app, a)?;
                    let refs: Vec<&dyn IsMenuItem<Wry>> = sub.iter().map(|b| b.as_ref()).collect();
                    items.push(Box::new(Submenu::with_items(app, title, true, &refs)?));
                }
            }
        }
    }
    items.push(separator(app)?);
    if cfg!(target_os = "linux") {
        items.push(item(app, "open".into(), "Open Cloudy", true, None)?);
    }
    items.push(item(
        app,
        "settings".into(),
        "Settings…",
        true,
        Some("CmdOrCtrl+,"),
    )?);
    let u = &model["update"];
    let version = u["version"].as_str().unwrap_or_default();
    if u["state"] == "ready" {
        items.push(item(
            app,
            "install".into(),
            &format!("Restart to update to {version}"),
            true,
            None,
        )?);
    } else if u["state"] == "available"
        && u["url"]
            .as_str()
            .is_some_and(|x| x.starts_with("https://github.com/"))
    {
        items.push(item(
            app,
            "download".into(),
            &format!("Download Cloudy {version}…"),
            true,
            None,
        )?);
    }
    items.push(item(
        app,
        "quit".into(),
        "Quit Cloudy",
        true,
        Some("CmdOrCtrl+Q"),
    )?);
    let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|b| b.as_ref()).collect();
    Menu::with_items(app, &refs)
}

/// A menu item was chosen.
fn clicked(shell: &Arc<Shell>, _app: &AppHandle, id: &str) {
    let mut parts = id.splitn(3, ':');
    let what = parts.next().unwrap_or_default();
    let acc = parts.next().map(|s| Value::String(s.into()));
    let rest = parts.next().map(|s| Value::String(s.into()));
    let a = || vec![acc.clone().unwrap_or(Value::Null)];
    match what {
        "show" => shell.spawn_call_shown(
            "showItem",
            vec![
                acc.clone().unwrap_or(Value::Null),
                rest.unwrap_or(Value::Null),
            ],
        ),
        "activity" => shell.spawn_call(
            "openPage",
            vec!["activity".into(), acc.unwrap_or(Value::Null)],
        ),
        "folder" => shell.spawn_call("openFolder", a()),
        "web" => shell.spawn_call("openWeb", a()),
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
