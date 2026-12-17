#![cfg_attr(not(target_os = "linux"), allow(dead_code))]
//! Linux file manager badges (port of the Electron app's badges-linux.ts): puts linux/cloudy-badges.py (shipped in
//! the resources) where GNOME Files, Nemo and Caja load Python extensions, and the emblem pictures into the user's
//! icon folder, all in ~/.local/share (no root needed, also for the AppImage). Dolphin's plugin comes with the .deb
//! package (packaging/linux/postinst.sh) and uses the same pictures.

use std::io;
use std::path::{Path, PathBuf};

/// The file managers with a Python extension package (python3-nautilus, python3-nemo, python3-caja).
const HOSTS: [&str; 3] = ["nautilus", "nemo", "caja"];
pub const SCRIPT: &str = "cloudy-badges.py";

/// `$XDG_DATA_HOME`, else ~/.local/share.
pub fn data_home(home: &Path) -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local").join("share"))
}

fn script_at(data: &Path, host: &str) -> PathBuf {
    data.join(format!("{host}-python"))
        .join("extensions")
        .join(SCRIPT)
}

/// The emblem pictures in `<resources>/icons/hicolor`: paths below hicolor ("48x48/emblems/emblem-cloudy-synced.png").
fn emblems(icons: &Path) -> io::Result<Vec<PathBuf>> {
    let mut out = vec![];
    for size in std::fs::read_dir(icons.join("hicolor"))?.flatten() {
        let Ok(list) = std::fs::read_dir(size.path().join("emblems")) else {
            continue;
        };
        for f in list.flatten() {
            let name = f.file_name().to_string_lossy().to_string();
            let ok = name
                .strip_prefix("emblem-cloudy-")
                .and_then(|n| n.strip_suffix(".png"))
                .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_lowercase()));
            if ok {
                out.push(Path::new(&size.file_name()).join("emblems").join(name));
            }
        }
    }
    Ok(out)
}

/// Installs (or updates) the extensions and the pictures. `resources`: the folder with cloudy-badges.py and icons/.
pub fn install(resources: &Path, data: &Path) -> io::Result<()> {
    let script = std::fs::read_to_string(resources.join(SCRIPT))?;
    for host in HOSTS {
        let target = script_at(data, host);
        let text = format!("HOST = '{host}'\n{script}");
        if std::fs::read_to_string(&target).ok().as_deref() == Some(text.as_str()) {
            continue;
        }
        std::fs::create_dir_all(target.parent().expect("parent"))?;
        std::fs::write(&target, text)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o644))?;
        }
    }
    let icons = resources.join("icons");
    for rel in emblems(&icons)? {
        let from = icons.join("hicolor").join(&rel);
        let target = data.join("icons").join("hicolor").join(&rel);
        let (have, want) = (std::fs::metadata(&target).ok(), std::fs::metadata(&from)?);
        if have.is_some_and(|h| h.len() == want.len()) {
            continue;
        }
        std::fs::create_dir_all(target.parent().expect("parent"))?;
        std::fs::copy(&from, &target)?;
    }
    Ok(())
}

/// Removes what `install` put there (the pictures too: Dolphin's plugin then shows nothing either).
pub fn uninstall(resources: &Path, data: &Path) -> io::Result<()> {
    for host in HOSTS {
        match std::fs::remove_file(script_at(data, host)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    for rel in emblems(&resources.join("icons")).unwrap_or_default() {
        let _ = std::fs::remove_file(data.join("icons").join("hicolor").join(rel));
    }
    Ok(())
}

/// Whether the extension is in place (for GNOME Files, the one most systems have).
#[cfg(test)]
pub fn installed(data: &Path) -> bool {
    script_at(data, "nautilus").is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resources() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../linux")
    }

    #[test]
    fn the_extensions_and_emblems_go_into_local_share_and_away_again() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join(".local").join("share");
        assert!(!installed(&data));
        install(&resources(), &data).unwrap();
        assert!(installed(&data));
        for host in HOSTS {
            let text = std::fs::read_to_string(script_at(&data, host)).unwrap();
            assert!(text.starts_with(&format!("HOST = '{host}'\n")));
            assert!(text.contains("class CloudyBadges"));
        }
        for id in ["synced", "syncing", "error"] {
            let p = data.join(format!(
                "icons/hicolor/48x48/emblems/emblem-cloudy-{id}.png"
            ));
            assert!(p.is_file(), "{}", p.display());
        }
        install(&resources(), &data).unwrap(); // again: nothing changes, no error

        uninstall(&resources(), &data).unwrap();
        assert!(!installed(&data));
        assert!(!script_at(&data, "nemo").exists());
        assert!(
            !data
                .join("icons/hicolor/16x16/emblems/emblem-cloudy-error.png")
                .exists()
        );
        uninstall(&resources(), &data).unwrap(); // nothing there: no error
    }

    #[test]
    fn xdg_data_home_is_followed() {
        let home = Path::new("/home/someone");
        // Only read here (tests run in parallel: the variable is not changed).
        let expected = std::env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"));
        assert_eq!(data_home(home), expected);
    }
}
