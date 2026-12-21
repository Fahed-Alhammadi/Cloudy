//! What only the Mac needs, kept the same as the SwiftUI app (Cloudy ≤ 3.0) had it, so an installed Cloudy that
//! updates to this app keeps its data, its sign-in, its login item and its Finder badges:
//!   data folder    ~/Library/Application Support/Cloudy ("Cloudy Dev" for development builds)
//!   sign-in        the login Keychain, service = the app's identifier, account = the account id (secrets.rs)
//!   login item     the app itself, registered with Login Items (SMAppService), not a LaunchAgent file: a second
//!                  registration would start Cloudy twice
//!   Finder badges  CloudyFinder.appex in Contents/PlugIns, turned on or off with pluginkit
//!   Dock icon      only while the window is open (the app is a menu bar app)

use std::path::{Path, PathBuf};
use std::process::Command;

use objc2_foundation::NSAppleEventManager;
use objc2_service_management::{SMAppService, SMAppServiceStatus};

/// The app's own data folder.
pub fn data_dir(home: &Path, dev: bool) -> PathBuf {
    home.join("Library")
        .join("Application Support")
        .join(if dev { "Cloudy Dev" } else { "Cloudy" })
}

/// Started by the login item? Only known while the launch is handled (the "open application" Apple event says so),
/// so this is asked during start-up.
pub fn launched_at_login() -> bool {
    const OPEN_APPLICATION: u32 = u32::from_be_bytes(*b"oapp");
    const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
    const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");
    let manager = NSAppleEventManager::sharedAppleEventManager();
    let Some(event) = manager.currentAppleEvent() else {
        return false;
    };
    event.eventID() == OPEN_APPLICATION
        && event
            .paramDescriptorForKeyword(PROP_DATA)
            .is_some_and(|d| d.enumCodeValue() == LAUNCHED_AS_LOGIN_ITEM)
}

/// Start at login on or off (installed builds only: the core never asks a development build).
pub fn set_login_item(on: bool) {
    let service = unsafe { SMAppService::mainAppService() };
    let enabled = unsafe { service.status() } == SMAppServiceStatus::Enabled;
    let result = if on && !enabled {
        unsafe { service.registerAndReturnError() }
    } else if !on && enabled {
        unsafe { service.unregisterAndReturnError() }
    } else {
        Ok(())
    };
    if let Err(e) = result {
        eprintln!("Cloudy: login item: {}", e.localizedDescription());
    }
}

/// The Finder extension of this copy: Cloudy.app/Contents/PlugIns/CloudyFinder.appex.
fn appex() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?; // Cloudy.app/Contents/MacOS/cloudy
    let p = exe
        .parent()?
        .parent()?
        .join("PlugIns")
        .join("CloudyFinder.appex");
    p.is_dir().then_some(p)
}

fn pluginkit(args: &[&str]) -> String {
    match Command::new("/usr/bin/pluginkit").args(args).output() {
        Ok(o) => String::from_utf8_lossy(&o.stdout).into_owned(),
        Err(_) => String::new(),
    }
}

/// "on", "off", "unset" (never chosen) or "missing" (not registered).
fn extension_state(id: &str) -> String {
    let out = pluginkit(&["-m", "-A", "-i", id]);
    // "+    io.cloudy.desktop.finder(3.0.0)": the first column is the user's choice (+ on, - off, blank never chosen).
    match out
        .lines()
        .find(|l| l.contains(id))
        .map(|l| l.chars().next())
    {
        None => "missing",
        Some(Some('+')) => "on",
        Some(Some('-')) => "off",
        Some(_) => "unset",
    }
    .into()
}

/// At start: registers this copy's extension and turns it on unless the user turned it off. The Finder setting is
/// the user's choice (System Settings → Login Items & Extensions too), so `wanted` only matters the first time.
pub fn start_finder(identifier: &str) -> String {
    let id = format!("{identifier}.finder");
    let Some(appex) = appex() else {
        return "missing".into();
    };
    pluginkit(&["-a", &appex.to_string_lossy()]);
    let mut s = extension_state(&id);
    if s == "unset" {
        pluginkit(&["-e", "use", "-i", &id]);
        s = extension_state(&id);
    }
    s
}

/// The Settings switch.
pub fn set_finder(identifier: &str, on: bool) -> String {
    let id = format!("{identifier}.finder");
    if appex().is_none() {
        return "missing".into();
    }
    pluginkit(&["-e", if on { "use" } else { "ignore" }, "-i", &id]);
    extension_state(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_folder_is_the_swiftui_apps() {
        let home = Path::new("/Users/someone");
        assert_eq!(
            data_dir(home, false),
            Path::new("/Users/someone/Library/Application Support/Cloudy")
        );
        assert_eq!(
            data_dir(home, true),
            Path::new("/Users/someone/Library/Application Support/Cloudy Dev")
        );
    }
}
