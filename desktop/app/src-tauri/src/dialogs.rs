//! Native dialogs (rfd, the library under Tauri's dialog plugin). Not the plugin itself: it replaces the pages'
//! `window.confirm` with one that returns a promise, and `if (!confirm(…))` would then never stop anything. The
//! pages ask through the shell instead (`ask`/`tell` in ui/bridge.js → commands.rs).
//!
//! The dialogs are made on the main thread (macOS needs it) and awaited elsewhere; callers on the core's blocking
//! threads wait with `blocking_recv`.

use std::path::PathBuf;

use rfd::{AsyncFileDialog, AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;

use crate::shell::{MAIN, shown_name};

/// The window, when it is on screen (the dialog then belongs to it).
fn parent(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
        .filter(|w| w.is_visible().unwrap_or(false))
}

/// A question with an OK button (`ok`) and, when given, a Cancel button: whether OK was chosen.
pub fn ask(
    app: &AppHandle,
    text: String,
    ok: String,
    cancel: Option<String>,
    warn: bool,
) -> oneshot::Receiver<bool> {
    let (tx, rx) = oneshot::channel();
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let buttons = match cancel {
            Some(c) => MessageButtons::OkCancelCustom(ok.clone(), c),
            None => MessageButtons::OkCustom(ok.clone()),
        };
        let mut d = AsyncMessageDialog::new()
            .set_title("Cloudy")
            .set_description(shown_name(&text))
            .set_level(if warn {
                MessageLevel::Warning
            } else {
                MessageLevel::Info
            })
            .set_buttons(buttons);
        if let Some(w) = parent(&a) {
            d = d.set_parent(&w);
        }
        let shown = d.show();
        tauri::async_runtime::spawn(async move {
            let yes = match shown.await {
                MessageDialogResult::Ok | MessageDialogResult::Yes => true,
                MessageDialogResult::Custom(s) => s == ok,
                _ => false,
            };
            let _ = tx.send(yes);
        });
    });
    rx
}

/// The folder picker: the chosen folder, or nothing.
pub fn pick_folder(
    app: &AppHandle,
    title: String,
    start: Option<String>,
) -> oneshot::Receiver<Option<PathBuf>> {
    let (tx, rx) = oneshot::channel();
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mut d = AsyncFileDialog::new().set_title(shown_name(&title));
        if let Some(s) = start.filter(|s| !s.is_empty()) {
            d = d.set_directory(s);
        }
        if let Some(w) = parent(&a) {
            d = d.set_parent(&w);
        }
        let shown = d.pick_folder();
        tauri::async_runtime::spawn(async move {
            let _ = tx.send(shown.await.map(|f| f.path().to_path_buf()));
        });
    });
    rx
}
