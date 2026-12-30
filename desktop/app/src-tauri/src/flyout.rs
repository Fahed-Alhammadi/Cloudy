//! The tray panel: a click on the tray icon opens a small window beside it (status, what is going up or down, what
//! happened lately, buttons). A development build opens it at start with CLOUDY_DEV_FLYOUT=open.
//! The page (`ui/flyout.html`) asks the core for its data once a second while shown and may only use its three
//! calls (commands.rs).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{
    LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, Rect, Size, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::shell::{Shell, app_page, dev_env, paint, platform_script, poke_flyout};

pub const LABEL: &str = "flyout";
const WIDTH: f64 = 380.0;

#[derive(Default)]
pub struct Flyout {
    st: Mutex<St>,
}

#[derive(Default)]
struct St {
    /// The tray icon's place on screen (physical pixels), from the last click.
    icon: Option<(f64, f64, f64, f64)>,
    hidden_at: Option<Instant>,
    /// The page's height (CSS pixels), 200–640.
    height: Option<f64>,
    /// Shown since it was made (it waits for the page's first height).
    shown: bool,
    /// Linux: a Wayland layer surface (layer.rs), placed its own way.
    #[cfg(target_os = "linux")]
    layer: bool,
}

fn physical(rect: &Rect) -> (f64, f64, f64, f64) {
    let p = match rect.position {
        Position::Physical(p) => (p.x as f64, p.y as f64),
        Position::Logical(l) => (l.x, l.y),
    };
    let s = match rect.size {
        Size::Physical(s) => (s.width as f64, s.height as f64),
        Size::Logical(s) => (s.width, s.height),
    };
    (p.0, p.1, s.0, s.1)
}

/// A click on the tray icon: shows the panel, or hides it when it is up.
pub fn toggle(shell: &Shell, icon: Option<&Rect>) {
    {
        let mut st = shell.flyout.st.lock().unwrap();
        if let Some(r) = icon {
            st.icon = Some(physical(r));
        }
    }
    if let Some(w) = shell.app.get_webview_window(LABEL)
        && w.is_visible().unwrap_or(false)
    {
        hide(shell);
        #[cfg(target_os = "macos")]
        crate::mac::give_focus_back(&shell.app);
        return;
    }
    // The click on the icon that took the focus away and so hid it: not a click to open it again.
    if shell
        .flyout
        .st
        .lock()
        .unwrap()
        .hidden_at
        .is_some_and(|t| t.elapsed() < Duration::from_millis(250))
    {
        return;
    }
    show(shell);
}

fn show(shell: &Shell) {
    if let Some(w) = shell.app.get_webview_window(LABEL) {
        poke_flyout(&shell.app); // fresh data before it is seen
        place(shell, &w);
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    shell.flyout.st.lock().unwrap().shown = false;
    let height = shell.flyout.st.lock().unwrap().height.unwrap_or(420.0);
    let app = shell.app.clone();
    let stay = dev_env("CLOUDY_FLYOUT_STAY").is_some();
    let built = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("flyout.html".into()))
        .title("Cloudy")
        .inner_size(WIDTH, height)
        .decorations(false)
        // Linux: GTK never makes a window smaller again that the user may not resize (no frame, so nobody can)
        .resizable(cfg!(target_os = "linux"))
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .shadow(true)
        .visible(false)
        .initialization_script(platform_script())
        .on_navigation(app_page)
        .build();
    match built {
        Ok(w) => {
            paint(&w, None);
            #[cfg(target_os = "macos")]
            crate::mac::round_panel(&w);
            #[cfg(target_os = "linux")]
            {
                let layer =
                    crate::layer::set_up(&w, shell.resource("linux/libgtk-layer-shell.so.0"));
                shell.flyout.st.lock().unwrap().layer = layer;
            }
            let me = w.clone();
            w.on_window_event(move |e| {
                if let WindowEvent::ThemeChanged(theme) = e {
                    paint(&me, Some(*theme));
                }
                if let WindowEvent::Focused(false) = e
                    && me.is_visible().unwrap_or(false)
                    && !stay
                {
                    let _ = me.hide();
                    if let Some(shell) = me.app_handle().try_state::<std::sync::Arc<Shell>>() {
                        shell.flyout.st.lock().unwrap().hidden_at = Some(Instant::now());
                    }
                }
            });
        }
        Err(e) => eprintln!("Cloudy: tray panel: {e}"),
    }
}

pub fn hide(shell: &Shell) {
    if let Some(w) = shell.app.get_webview_window(LABEL) {
        let _ = w.hide();
    }
    let mut st = shell.flyout.st.lock().unwrap();
    st.hidden_at = Some(Instant::now());
    // Not shown yet (its page still loads): a double click asked for the window instead, so it stays away.
    st.shown = true;
}

/// The page's height: the panel takes it (within the screen) and is shown the first time.
pub fn height(shell: &Shell, px: Option<f64>) {
    let Some(px) = px.filter(|p| p.is_finite()) else {
        return;
    };
    let first = {
        let mut st = shell.flyout.st.lock().unwrap();
        st.height = Some(px.ceil().clamp(200.0, 640.0));
        !std::mem::replace(&mut st.shown, true)
    };
    if let Some(w) = shell.app.get_webview_window(LABEL) {
        place(shell, &w);
        if first {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

/// Above the tray icon, inside the screen's work area (the taskbar may be at any edge).
fn place(shell: &Shell, w: &WebviewWindow) {
    let (icon, height) = {
        let st = shell.flyout.st.lock().unwrap();
        #[cfg(target_os = "linux")]
        if st.layer {
            let (icon, height) = (st.icon.map(|i| (i.0, i.1)), st.height.unwrap_or(420.0));
            let w = w.clone();
            let _ = shell
                .app
                .run_on_main_thread(move || crate::layer::place(&w, icon, WIDTH, height));
            return;
        }
        (st.icon, st.height.unwrap_or(420.0))
    };
    let monitor = icon
        .and_then(|(x, y, iw, ih)| {
            shell
                .app
                .monitor_from_point(x + iw / 2.0, y + ih / 2.0)
                .ok()
                .flatten()
        })
        .or_else(|| shell.app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        let _ = w.set_size(LogicalSize::new(WIDTH, height));
        return;
    };
    let scale = monitor.scale_factor();
    let wa = monitor.work_area();
    let area = (
        wa.position.x as f64,
        wa.position.y as f64,
        wa.size.width as f64,
        wa.size.height as f64,
    );
    let (x, y, pw, ph) = position(icon, area, scale, height);
    let _ = w.set_size(PhysicalSize::new(pw.round() as u32, ph.round() as u32));
    let _ = w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// Where the panel goes (physical pixels): (x, y, width, height). `icon` and `area` are (x, y, width, height).
fn position(
    icon: Option<(f64, f64, f64, f64)>,
    area: (f64, f64, f64, f64),
    scale: f64,
    height: f64,
) -> (f64, f64, f64, f64) {
    let (ax, ay, aw, ah) = area;
    let m = |v: f64| v * scale;
    let width = m(WIDTH);
    let h = m(height).min(ah - m(16.0));
    let known = icon.filter(|i| i.2 > 0.0 && i.3 > 0.0);
    let mut x = ax + aw - width - m(12.0);
    let mut y = ay + ah - h - m(12.0); // taskbar at the bottom (or unknown)
    if let Some((bx, by, bw, bh)) = known {
        x = bx + bw / 2.0 - width / 2.0;
        if by + bh <= ay + 1.0 {
            y = ay + m(12.0); // at the top
        } else if bx + bw <= ax + 1.0 {
            x = ax + m(12.0); // on the left
            y = by + bh - h;
        } else if bx >= ax + aw - 1.0 {
            x = ax + aw - width - m(12.0); // on the right
            y = by + bh - h;
        }
    }
    let clamp = |v: f64, lo: f64, hi: f64| v.max(lo).min(hi.max(lo));
    x = clamp(x, ax + m(8.0), ax + aw - width - m(8.0));
    y = clamp(y, ay + m(8.0), ay + ah - h - m(8.0));
    (x, y, width, h)
}

/// The panel's buttons. Hide, quit and the update are the shell's; the rest is the core's `flyoutDo`.
pub async fn act(shell: &std::sync::Arc<Shell>, args: Vec<Value>) -> Result<Value, String> {
    let what = args
        .first()
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    match what.as_str() {
        "hide" => {
            hide(shell);
            #[cfg(target_os = "macos")]
            crate::mac::give_focus_back(&shell.app);
        }
        "second" => crate::tray::clicked_panel(shell),
        "quit" => shell.quit(),
        "update" => {
            hide(shell);
            shell.core().await.call("installUpdate", vec![]).await?;
        }
        "download" => {
            hide(shell);
            shell.core().await.call("openRelease", vec![]).await?;
        }
        "pause" | "sync" => {
            shell.core().await.call("flyoutDo", args).await?;
        }
        "folder" | "web" | "settings" | "account" | "activity" | "show" => {
            hide(shell);
            let v = shell.core().await.call("flyoutDo", args).await?;
            // "show" of a file that went in the second since the panel was drawn: say so.
            if let Some(e) = v["error"].as_str() {
                let _ =
                    crate::dialogs::ask(&shell.app, e.to_string(), "OK".into(), None, true).await;
            }
        }
        _ => return Err("bad argument".into()),
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::position;

    const AREA: (f64, f64, f64, f64) = (0.0, 0.0, 1920.0, 1040.0); // taskbar 40 px at the bottom

    #[test]
    fn above_an_icon_in_a_bottom_taskbar() {
        let (x, y, w, h) = position(Some((1700.0, 1048.0, 24.0, 24.0)), AREA, 1.0, 420.0);
        assert_eq!((w, h), (380.0, 420.0));
        assert_eq!(x, 1712.0 - 190.0);
        assert_eq!(y, 1040.0 - 420.0 - 12.0);
    }

    #[test]
    fn kept_inside_the_screen_and_scaled() {
        let (x, _, w, _) = position(Some((1900.0, 1048.0, 20.0, 20.0)), AREA, 1.5, 300.0);
        assert_eq!(w, 570.0);
        assert_eq!(x, 1920.0 - 570.0 - 12.0);
    }

    #[test]
    fn taskbar_at_the_top_left_or_unknown() {
        let top = (0.0, 40.0, 1920.0, 1040.0);
        let (_, y, _, _) = position(Some((1700.0, 8.0, 24.0, 24.0)), top, 1.0, 420.0);
        assert_eq!(y, 52.0);
        let left = (60.0, 0.0, 1860.0, 1080.0);
        let (x, y, _, _) = position(Some((18.0, 900.0, 24.0, 24.0)), left, 1.0, 420.0);
        assert_eq!((x, y), (72.0, 924.0 - 420.0));
        let (x, y, _, h) = position(None, AREA, 1.0, 900.0);
        assert_eq!(h, 900.0);
        assert_eq!((x, y), (1920.0 - 380.0 - 12.0, 1040.0 - 900.0 - 12.0));
    }
}
