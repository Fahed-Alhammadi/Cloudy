#![cfg_attr(not(windows), allow(dead_code))]
//! File Explorer badges (port of the Electron app's badges-win.ts): registers the overlay handlers in
//! CloudyBadges.dll (desktop/explorer, shipped as explorer/CloudyBadges.dll) for the current user (HKCU), and their
//! three names in Explorer's list (HKLM, once, with the user's permission as administrator).
//!
//! Explorer (and every program showing a file dialog) loads the DLL and keeps it loaded, so the copy in the install
//! folder could not be replaced by an update. Cloudy copies it to %LOCALAPPDATA%\Cloudy\Explorer\<version>-<size>\
//! and registers that copy; older copies are removed once nothing has them loaded any more. The installer's uninstall
//! step (packaging/windows/hooks.nsh) removes all of it.

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The three handlers: synced, syncing, not synced (same order as in CloudyBadges.cpp).
pub const CLSIDS: [&str; 3] = [
    "{5C2A6D8E-4B1F-4E3A-9C7D-2F8E1A6B3C01}",
    "{5C2A6D8E-4B1F-4E3A-9C7D-2F8E1A6B3C02}",
    "{5C2A6D8E-4B1F-4E3A-9C7D-2F8E1A6B3C03}",
];
const LABELS: [&str; 3] = ["Cloudy synced", "Cloudy syncing", "Cloudy not synced"];
/// Explorer uses only the first 15 overlay handlers in name order (Windows keeps about 4 for itself). Two leading
/// spaces put Cloudy's before Windows' own and OneDrive's (one space), after Dropbox's (three).
pub const NAMES: [&str; 3] = ["  CloudySynced", "  CloudySyncing", "  CloudyError"];
const OVERLAYS: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers";
const CLASSES: &str = r"HKCU\Software\Classes\CLSID";

fn system32(exe: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    Path::new(&root).join("System32").join(exe)
}

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// reg.exe with these arguments: (worked, what it printed).
fn reg(args: &[&str]) -> (bool, String) {
    match hidden(Command::new(system32("reg.exe")).args(args)).output() {
        Ok(o) => (
            o.status.success(),
            String::from_utf8_lossy(&o.stdout).into_owned(),
        ),
        Err(_) => (false, String::new()),
    }
}

/// A .reg file as reg.exe reads it: UTF-16LE with a byte order mark, Windows line ends.
pub fn reg_file(lines: &[String]) -> Vec<u8> {
    let mut text = vec![
        "Windows Registry Editor Version 5.00".to_string(),
        String::new(),
    ];
    text.extend(lines.iter().cloned());
    text.push(String::new());
    let mut out = vec![0xff, 0xfe];
    for unit in text.join("\r\n").encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

fn hklm_overlays() -> String {
    format!(r"HKEY_LOCAL_MACHINE\{OVERLAYS}")
}

/// The lines that add Cloudy's three names to Explorer's list.
pub fn add_lines() -> Vec<String> {
    NAMES
        .iter()
        .zip(CLSIDS)
        .flat_map(|(n, id)| {
            [
                format!("[{}\\{n}]", hklm_overlays()),
                format!("@=\"{id}\""),
                String::new(),
            ]
        })
        .collect()
}

/// The lines that take them out again.
pub fn remove_lines() -> Vec<String> {
    NAMES
        .iter()
        .flat_map(|n| [format!("[-{}\\{n}]", hklm_overlays()), String::new()])
        .collect()
}

/// Imports a .reg file as administrator: Windows asks the user ("Do you want to allow this app to make changes?").
/// Explorer reads its list of overlay handlers only from HKLM (an HKCU list is ignored), so the three names need
/// it, once; the handlers themselves (the DLL path, which changes with each version) stay in HKCU. Returns when
/// done; whether it worked is checked by reading the registry afterwards (declined: unchanged).
fn import_as_admin(lines: &[String], tmp: &Path) -> io::Result<()> {
    std::fs::create_dir_all(tmp)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file = tmp.join(format!("cloudy-badges-{}-{stamp}.reg", std::process::id()));
    std::fs::write(&file, reg_file(lines))?;
    let script = "$p = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\reg.exe') -ArgumentList ('import \"' + $env:CLOUDY_REG + '\"') -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode";
    let ps = system32(r"WindowsPowerShell\v1.0\powershell.exe");
    let _ = hidden(
        Command::new(ps)
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("CLOUDY_REG", &file),
    )
    .status();
    let _ = std::fs::remove_file(&file);
    Ok(())
}

/// Whether Explorer's list (HKLM) has Cloudy's three handlers.
pub fn listed() -> bool {
    NAMES.iter().zip(CLSIDS).all(|(n, id)| {
        let (ok, out) = reg(&["query", &format!(r"HKLM\{OVERLAYS}\{n}"), "/ve", "/reg:64"]);
        ok && out.to_uppercase().contains(id)
    })
}

/// The handlers for this user (no administrator needed: also at every start, for the version that runs).
pub fn register_classes(dll: &Path) -> Result<(), String> {
    let dll = dll.to_string_lossy();
    for (id, label) in CLSIDS.iter().zip(LABELS) {
        let key = format!(r"{CLASSES}\{id}");
        let server = format!(r"{key}\InprocServer32");
        let steps: [Vec<&str>; 3] = [
            vec![&key, "/ve", "/d", label],
            vec![&server, "/ve", "/d", &dll],
            vec![&server, "/v", "ThreadingModel", "/d", "Apartment"],
        ];
        for s in steps {
            let mut args = vec!["add"];
            args.extend(&s);
            args.extend(["/f", "/reg:64"]);
            if !reg(&args).0 {
                return Err(format!("reg add {} failed", s[0]));
            }
        }
    }
    Ok(())
}

pub fn unregister_classes() {
    for id in CLSIDS {
        reg(&["delete", &format!(r"{CLASSES}\{id}"), "/f", "/reg:64"]);
    }
}

/// Puts Cloudy's handlers into Explorer's list, asking for administrator permission (only when missing). An error
/// when they are still missing afterwards (the user declined).
pub fn add_to_list(tmp: &Path) -> Result<(), String> {
    if listed() {
        return Ok(());
    }
    import_as_admin(&add_lines(), tmp).map_err(|e| e.to_string())?;
    if listed() {
        Ok(())
    } else {
        Err("Not allowed to add the badges to File Explorer".into())
    }
}

/// Takes them out of Explorer's list again (asks for administrator permission; declined: they stay listed, unused).
pub fn remove_from_list(tmp: &Path) {
    let any = NAMES
        .iter()
        .any(|n| reg(&["query", &format!(r"HKLM\{OVERLAYS}\{n}"), "/reg:64"]).0);
    if any {
        let _ = import_as_admin(&remove_lines(), tmp);
    }
}

/// Copies `source` to `<dir>\<version>-<size>\CloudyBadges.dll` (once; a loaded DLL can be neither replaced nor
/// deleted, so another build gets another folder) and removes the other copies that nothing has loaded any more
/// (tried again at the next start).
pub fn install_dll(source: &Path, dir: &Path, version: &str) -> io::Result<PathBuf> {
    let size = std::fs::metadata(source)?.len();
    let name = format!("{version}-{size}");
    let target = dir.join(&name).join("CloudyBadges.dll");
    if std::fs::metadata(&target).map(|m| m.len()).ok() != Some(size) {
        std::fs::create_dir_all(target.parent().expect("parent"))?;
        let tmp = target.with_extension(format!("dll.{}.tmp", std::process::id()));
        std::fs::copy(source, &tmp)?;
        std::fs::rename(&tmp, &target)?;
    }
    if let Ok(list) = std::fs::read_dir(dir) {
        for other in list.flatten() {
            if other.file_name().to_string_lossy() != name {
                let _ = std::fs::remove_dir_all(other.path());
            }
        }
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_dll_is_copied_per_version_and_size_and_old_copies_go() {
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("CloudyBadges.dll");
        std::fs::write(&src, b"MZ first build").unwrap();
        let dir = t.path().join("Explorer");
        let a = install_dll(&src, &dir, "2.2.0").unwrap();
        assert_eq!(a, dir.join("2.2.0-14").join("CloudyBadges.dll"));
        assert_eq!(std::fs::read(&a).unwrap(), b"MZ first build");
        assert_eq!(install_dll(&src, &dir, "2.2.0").unwrap(), a); // again: the same copy

        std::fs::write(&src, b"MZ a longer second build").unwrap();
        let b = install_dll(&src, &dir, "2.3.0").unwrap();
        assert_eq!(b, dir.join("2.3.0-24").join("CloudyBadges.dll"));
        assert!(!a.exists(), "the old copy is removed");
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left.len(), 1);
    }

    #[test]
    fn the_reg_file_is_utf16_with_a_bom_and_the_three_names() {
        let bytes = reg_file(&add_lines());
        assert_eq!(&bytes[..2], &[0xff, 0xfe]);
        let units: Vec<u16> = bytes[2..]
            .chunks(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let text = String::from_utf16(&units).unwrap();
        assert!(text.starts_with("Windows Registry Editor Version 5.00\r\n\r\n"));
        for (n, id) in NAMES.iter().zip(CLSIDS) {
            assert!(text.contains(&format!(
                "[HKEY_LOCAL_MACHINE\\{OVERLAYS}\\{n}]\r\n@=\"{id}\""
            )));
        }
        let gone = String::from_utf16(
            &reg_file(&remove_lines())[2..]
                .chunks(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect::<Vec<_>>(),
        )
        .unwrap();
        assert!(gone.contains(&format!("[-HKEY_LOCAL_MACHINE\\{OVERLAYS}\\  CloudyError]")));
    }
}
