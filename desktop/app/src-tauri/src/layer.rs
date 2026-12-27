//! The tray panel on Wayland (KDE): an app may not say where its windows go there, so the panel is a "layer surface",
//! as the desktop's own panels and menus are. Through GTK's layer-shell library: the copy in the packages
//! (linux/layer-shell/build.sh), else the system's, which may be an old one that crashes on tooltips. It is opened at run
//! time and never a requirement of the .deb, or the update of an installed Cloudy would fail. Without it the desktop
//! decides where the panel goes.

use std::ffi::{c_char, c_int, c_void};
use std::path::PathBuf;
use std::sync::OnceLock;

use gtk::glib::object::ObjectType as _;
use gtk::prelude::*;
use libloading::{Library, Symbol};
use tauri::WebviewWindow;

const LAYER_TOP: c_int = 2;
const LEFT: c_int = 0;
const RIGHT: c_int = 1;
const TOP: c_int = 2;
const BOTTOM: c_int = 3;
const KEYBOARD_ON_DEMAND: c_int = 2;

static LIB: OnceLock<Option<Library>> = OnceLock::new();

/// The library `set_up` opened.
fn library() -> Option<&'static Library> {
    LIB.get()?.as_ref()
}

fn open(shipped: Option<PathBuf>) -> Option<Library> {
    // SAFETY: a library without initialisers of its own; it is never closed.
    let library = |file: &std::path::Path| unsafe { Library::new(file) };
    shipped
        .and_then(|file| library(&file).ok())
        .map_or_else(|| library("libgtk-layer-shell.so.0".as_ref()), Ok)
        .inspect_err(|e| eprintln!("Cloudy: the tray panel cannot be placed on Wayland: {e}"))
        .ok()
}

/// Makes the hidden, just made panel a layer surface. False: not on Wayland, or not possible there.
/// `shipped`: the copy that came with Cloudy.
pub fn set_up(w: &WebviewWindow, shipped: Option<PathBuf>) -> bool {
    let Ok(window) = w.gtk_window() else {
        return false;
    };
    if !window.display().backend().is_wayland() {
        return false;
    }
    let Some(lib) = LIB.get_or_init(|| open(shipped)).as_ref() else {
        return false;
    };
    // The window must not exist for the desktop yet when it becomes a layer surface.
    if window.is_realized() {
        window.unrealize();
    }
    let raw = window.as_ptr() as *mut c_void;
    // SAFETY: the library's documented functions with their C types; on the main thread, with a live GtkWindow.
    unsafe {
        let supported: Result<Symbol<unsafe extern "C" fn() -> c_int>, _> =
            lib.get(b"gtk_layer_is_supported\0");
        if !supported.is_ok_and(|f| f() != 0) {
            return false;
        }
        let Ok(init) = lib.get::<unsafe extern "C" fn(*mut c_void)>(b"gtk_layer_init_for_window\0")
        else {
            return false;
        };
        init(raw);
        if let Ok(name) = lib
            .get::<unsafe extern "C" fn(*mut c_void, *const c_char)>(b"gtk_layer_set_namespace\0")
        {
            name(raw, c"cloudy".as_ptr());
        }
    }
    set(raw, b"gtk_layer_set_layer\0", LAYER_TOP);
    set(raw, b"gtk_layer_set_keyboard_mode\0", KEYBOARD_ON_DEMAND);
    true
}

fn set(window: *mut c_void, function: &[u8], value: c_int) {
    // SAFETY: only used for the library's `void f(GtkWindow*, int)` functions, with a window `set_up` accepted.
    unsafe {
        if let Some(f) = library().and_then(|l| {
            l.get::<unsafe extern "C" fn(*mut c_void, c_int)>(function)
                .ok()
        }) {
            f(window, value);
        }
    }
}

fn set_edge(window: *mut c_void, function: &[u8], edge: c_int, value: c_int) {
    // SAFETY: as `set`, for `void f(GtkWindow*, int, int)`.
    unsafe {
        if let Some(f) = library().and_then(|l| {
            l.get::<unsafe extern "C" fn(*mut c_void, c_int, c_int)>(function)
                .ok()
        }) {
            f(window, edge, value);
        }
    }
}

/// Which edge of the screen the icon is at, and the panel's distance from the left (or top) of the space the desktop's
/// own panels leave free: (edge, the other edge, distance).
fn anchor(icon: (i32, i32), screen: (i32, i32, i32, i32), size: (i32, i32)) -> (c_int, c_int, i32) {
    let (x, y) = (icon.0 - screen.0, icon.1 - screen.1);
    let (sw, sh) = (screen.2, screen.3);
    let along = |at: i32, len: i32, room: i32| (at - len / 2).min(room - len - 8).max(8);
    let edges = [(sh - y, BOTTOM), (y, TOP), (sw - x, RIGHT), (x, LEFT)];
    let edge = edges.iter().min_by_key(|e| e.0).map_or(BOTTOM, |e| e.1);
    if edge == BOTTOM || edge == TOP {
        (edge, LEFT, along(x, size.0, sw))
    } else {
        (edge, TOP, along(y, size.1, sh))
    }
}

/// Puts the panel beside the icon (logical pixels), or in the corner at the bottom right when its place is not known.
pub fn place(w: &WebviewWindow, icon: Option<(f64, f64)>, width: f64, height: f64) {
    let Ok(window) = w.gtk_window() else { return };
    let raw = window.as_ptr() as *mut c_void;
    let size = (width.ceil() as i32, height.ceil() as i32);
    let icon = icon.map(|(x, y)| (x as i32, y as i32));
    let monitor = icon.and_then(|(x, y)| window.display().monitor_at_point(x, y));
    for edge in [LEFT, RIGHT, TOP, BOTTOM] {
        set_edge(raw, b"gtk_layer_set_anchor\0", edge, 0);
        set_edge(raw, b"gtk_layer_set_margin\0", edge, 0);
    }
    let (edge, other, along) = match (icon, &monitor) {
        (Some(icon), Some(m)) => {
            let g = m.geometry();
            anchor(icon, (g.x(), g.y(), g.width(), g.height()), size)
        }
        _ => (BOTTOM, RIGHT, 12),
    };
    if let Some(m) = &monitor {
        // SAFETY: `void f(GtkWindow*, GdkMonitor*)`, both alive.
        unsafe {
            if let Some(f) = library().and_then(|l| {
                l.get::<unsafe extern "C" fn(*mut c_void, *mut c_void)>(b"gtk_layer_set_monitor\0")
                    .ok()
            }) {
                f(raw, m.as_ptr() as *mut c_void);
            }
        }
    }
    for (e, margin) in [(edge, 12), (other, along)] {
        set_edge(raw, b"gtk_layer_set_anchor\0", e, 1);
        set_edge(raw, b"gtk_layer_set_margin\0", e, margin);
    }
    window.set_size_request(size.0, size.1);
    window.resize(size.0, size.1);
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: (i32, i32, i32, i32) = (0, 0, 1280, 800);

    #[test]
    fn beside_the_icon_at_any_edge() {
        let size = (380, 500);
        assert_eq!(anchor((800, 780), SCREEN, size), (BOTTOM, LEFT, 610));
        assert_eq!(anchor((800, 10), SCREEN, size), (TOP, LEFT, 610));
        assert_eq!(anchor((10, 400), SCREEN, size), (LEFT, TOP, 150));
        assert_eq!(anchor((1270, 400), SCREEN, size), (RIGHT, TOP, 150));
        // never over the end of the screen
        assert_eq!(anchor((1240, 780), SCREEN, size), (BOTTOM, LEFT, 892));
        assert_eq!(anchor((30, 780), SCREEN, size), (BOTTOM, LEFT, 8));
        // a second screen to the right
        let second = (1280, 0, 1920, 1080);
        assert_eq!(anchor((3000, 1070), second, size), (BOTTOM, LEFT, 1530));
    }
}
