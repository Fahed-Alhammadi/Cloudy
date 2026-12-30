//! File manager badges: a green tick, blue arrows or a red mark on the items in the sync folders.
//!   Windows  overlay handlers in CloudyBadges.dll (desktop/explorer, shipped as explorer/CloudyBadges.dll),
//!            registered for this user (windows.rs); off until the user turns them on (it asks for permission)
//!   Linux    extensions for GNOME Files, Nemo and Caja in ~/.local/share (linux.rs); Dolphin's plugin comes with
//!            the .deb package; on unless the user turned them off
//!   macOS    the Finder extension CloudyFinder.appex inside the app (desktop/app/macos/Finder), turned on or off with
//!            pluginkit (mac.rs); on unless the user turned it off
//! All of them ask the core's badge server through the loopback port and secret in finder.json. The core calls
//! these through `Platform::start_badges` / `set_badges` (installed builds only) and serves while the answer is "on".
//! Answers: "on", "off", or "missing" (this copy has no extension files).

#[cfg(any(target_os = "linux", test))]
pub mod linux;
#[cfg(any(windows, test))]
pub mod windows;

use crate::shell::Shell;

fn state(on: bool) -> String {
    if on { "on" } else { "off" }.into()
}

/// At start: puts this copy's extension in place (`wanted`: the user's choice), or removes what an earlier run left.
pub fn start(shell: &Shell, wanted: bool) -> String {
    apply(shell, wanted, false).unwrap_or_else(|e| {
        eprintln!("Cloudy: file manager badges: {e}");
        state(false)
    })
}

/// The Settings switch. Windows asks for administrator permission to add (remove) the handlers to File Explorer's
/// list; declined: they stay off.
pub fn set(shell: &Shell, on: bool) -> String {
    match apply(shell, on, true) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Cloudy: file manager badges: {e}");
            if on {
                let _ = apply(shell, false, false);
            }
            state(false)
        }
    }
}

#[cfg(windows)]
fn apply(shell: &Shell, on: bool, ask: bool) -> Result<String, String> {
    let Some(dll) = shell
        .resource("explorer/CloudyBadges.dll")
        .filter(|p| p.is_file())
    else {
        return Ok("missing".into());
    };
    let local = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .ok_or("no LOCALAPPDATA")?;
    let dir = local.join("Cloudy").join("Explorer");
    // At start: not in Explorer's list any more (taken out by hand or by a clean-up tool): off, and the switch in
    // Settings puts them back.
    if on && !ask && !windows::listed() {
        return Ok(state(false));
    }
    if on {
        let copy = windows::install_dll(&dll, &dir, &shell.version).map_err(|e| e.to_string())?;
        windows::register_classes(&copy)?;
        if ask {
            windows::add_to_list()?;
        }
    } else {
        windows::unregister_classes();
        if ask {
            windows::remove_from_list();
        }
    }
    Ok(state(on))
}

#[cfg(target_os = "linux")]
fn apply(shell: &Shell, on: bool, _ask: bool) -> Result<String, String> {
    let Some(res) = shell
        .resource("linux")
        .filter(|p| p.join(linux::SCRIPT).is_file())
    else {
        return Ok("missing".into());
    };
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .ok_or("no HOME")?;
    let data = linux::data_home(&home);
    if on {
        linux::install(&res, &data).map_err(|e| e.to_string())?;
    } else {
        linux::uninstall(&res, &data).map_err(|e| e.to_string())?;
    }
    Ok(state(on))
}

/// macOS: the Finder extension inside the app (CloudyFinder.appex), on or off through pluginkit. At start the user's
/// choice in Finder's own settings counts (`wanted` is not used): turned on the first time, then left as it is.
#[cfg(target_os = "macos")]
fn apply(shell: &Shell, on: bool, ask: bool) -> Result<String, String> {
    let id = &shell.app.config().identifier;
    Ok(if ask {
        crate::mac::set_finder(id, on)
    } else {
        crate::mac::start_finder(id)
    })
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn apply(_shell: &Shell, _on: bool, _ask: bool) -> Result<String, String> {
    Ok("missing".into())
}
