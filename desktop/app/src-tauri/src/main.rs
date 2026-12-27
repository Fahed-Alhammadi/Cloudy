//! Cloudy for macOS, Windows and Linux: a tray (menu bar) app around the Rust core (`cloudy-core`). The core does the syncing, the
//! accounts and everything the window shows; this shell gives it the system (`Platform` in shell.rs) and owns the
//! window, the tray icon and its panel, the updater and the file manager badges. The window (`ui/`)
//! talks to the core through one command, `cloudy` (commands.rs), with the core's call names.
//!
//! Development builds (`cargo run`, debug) never touch an installed Cloudy (global rule 16): their own identifier
//! `io.cloudy.desktop.dev` (single instance, data folder, secret store), no badge server, no login item.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod badges;
mod commands;
mod dialogs;
mod flyout;
#[cfg(target_os = "linux")]
mod layer;
#[cfg(target_os = "linux")]
mod linux_session;
#[cfg(target_os = "linux")]
mod linux_tray;
#[cfg(target_os = "macos")]
mod mac;
mod power;
mod secrets;
mod shell;
mod tray;
mod updater;

use std::sync::Arc;

use tauri::{Manager, RunEvent};

use crate::shell::Shell;

/// The identifier of development builds (installed builds use tauri.conf.json's `io.cloudy.desktop`).
pub const DEV_IDENTIFIER: &str = "io.cloudy.desktop.dev";

fn main() {
    let mut context = tauri::generate_context!();
    if cfg!(debug_assertions) {
        let config = context.config_mut();
        config.identifier = DEV_IDENTIFIER.into();
        config.product_name = Some("Cloudy Dev".into());
    }
    // Windows and Linux: the login item starts Cloudy with --hidden. macOS: the launch says so (asked in setup).
    let at_login = std::env::args().any(|a| a == "--hidden");

    let builder = tauri::Builder::default();
    // Linux: linux_session.rs instead.
    #[cfg(not(target_os = "linux"))]
    let builder = builder
        // First: a second copy only brings the first one's window to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(shell) = app.try_state::<Arc<Shell>>() {
                shell.show_window();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());
    let builder = builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(
        tauri_plugin_autostart::Builder::new()
            .args(["--hidden"])
            .app_name(if cfg!(debug_assertions) {
                "Cloudy Dev"
            } else {
                "Cloudy"
            })
            .build(),
    );
    // macOS: Cloudy's own app menu (on Windows and Linux an app menu would be a menu bar in the window).
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac::app_menu);
    let app = builder
        .invoke_handler(tauri::generate_handler![commands::cloudy])
        .on_menu_event(|app, e| {
            if let Some(shell) = app.try_state::<Arc<Shell>>() {
                shell.app_menu(e.id().as_ref());
            }
        })
        .setup(move |app| {
            // First: a second copy only brings the first one's window to the front.
            #[cfg(target_os = "linux")]
            if !linux_session::only_copy(app.handle()) {
                app.handle().cleanup_before_exit();
                std::process::exit(0);
            }
            #[cfg(target_os = "macos")]
            let at_login = at_login || mac::launched_at_login();
            let shell = Shell::new(app.handle().clone(), at_login)?;
            app.manage(shell.clone());
            shell.start();
            Ok(())
        })
        .build(context)
        .expect("Cloudy could not start");

    app.run(|app, event| match event {
        // A tray app: closing (hiding) the last window does not quit; only "Quit Cloudy" (exit code given) does.
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        RunEvent::ExitRequested {
            code: Some(_), api, ..
        } => {
            if let Some(shell) = app.try_state::<Arc<Shell>>()
                && !shell.may_exit()
            {
                api.prevent_exit();
                shell.quit();
            }
        }
        // macOS quits without asking first (⌘Q from the Dock, logging out): the engines stop and save what they
        // finished, at most a few seconds, before the process ends. Quit Cloudy has done this already.
        RunEvent::Exit => {
            if let Some(shell) = app.try_state::<Arc<Shell>>() {
                shell.stop_before_exit();
            }
        }
        // macOS: opened again (Finder, Spotlight, the Dock) while it runs: the window.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Some(shell) = app.try_state::<Arc<Shell>>() {
                shell.show_window();
            }
        }
        _ => {}
    });
}
