#![cfg_attr(not(windows), allow(dead_code))]
//! File Explorer badges: registers the overlay handlers in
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

/// The command line for cmd.exe that puts Cloudy's three names into Explorer's list (`add`) or takes them out, all in
/// one go. Constant but for reg.exe's full path: nothing on the way to the administrator's rights can be changed by
/// another program of this user (a .reg file in %TEMP% could). `/d`: no AutoRun command of the user's either.
/// `root`: `HKLM` (tests: a key of their own).
fn list_command(reg_exe: &str, root: &str, add: bool) -> String {
    let all: Vec<String> = NAMES
        .iter()
        .zip(CLSIDS)
        .map(|(n, id)| {
            let key = format!(r"{root}\{OVERLAYS}\{n}");
            if add {
                format!(r#""{reg_exe}" add "{key}" /ve /t REG_SZ /d "{id}" /f /reg:64"#)
            } else {
                format!(r#""{reg_exe}" delete "{key}" /f /reg:64"#)
            }
        })
        .collect();
    format!(r#"/d /s /c "{}""#, all.join(" & "))
}

/// Changes Explorer's list as administrator: Windows asks the user once ("Do you want to allow this app to make
/// changes?"). Explorer reads its list of overlay handlers only from HKLM (an HKCU list is ignored), so the three
/// names need it, once; the handlers themselves (the DLL path, which changes with each version) stay in HKCU. Returns
/// when done; whether it worked is checked by reading the registry afterwards (declined: unchanged).
/// PowerShell only shows the prompt (`-Verb RunAs`); the system folder comes from Windows, not from the environment.
fn change_list_as_admin(root: &str, add: bool) {
    let command = list_command("*", root, add);
    let script = format!(
        "$s = [Environment]::SystemDirectory; $p = Start-Process -FilePath ($s + '\\cmd.exe') -ArgumentList ('{command}'.Replace('*', $s + '\\reg.exe')) -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode"
    );
    let ps = system32(r"WindowsPowerShell\v1.0\powershell.exe");
    let _ = hidden(Command::new(ps).args(["-NoProfile", "-NonInteractive", "-Command", &script]))
        .status();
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
pub fn add_to_list() -> Result<(), String> {
    if listed() {
        return Ok(());
    }
    change_list_as_admin("HKLM", true);
    if listed() {
        Ok(())
    } else {
        Err("Not allowed to add the badges to File Explorer".into())
    }
}

/// Takes them out of Explorer's list again (asks for administrator permission; declined: they stay listed, unused).
pub fn remove_from_list() {
    let any = NAMES
        .iter()
        .any(|n| reg(&["query", &format!(r"HKLM\{OVERLAYS}\{n}"), "/reg:64"]).0);
    if any {
        change_list_as_admin("HKLM", false);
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
    fn one_command_changes_the_three_names_with_full_paths_and_the_leading_spaces() {
        let exe = r"C:\Windows\System32\reg.exe";
        let add = list_command(exe, "HKLM", true);
        assert!(add.starts_with(&format!(r#"/d /s /c ""{exe}" add "#)));
        for (n, id) in NAMES.iter().zip(CLSIDS) {
            assert!(n.starts_with("  Cloudy"));
            assert!(add.contains(&format!(
                r#""{exe}" add "HKLM\{OVERLAYS}\{n}" /ve /t REG_SZ /d "{id}" /f /reg:64"#
            )));
        }
        let remove = list_command(exe, "HKLM", false);
        for n in NAMES {
            assert!(remove.contains(&format!(
                r#""{exe}" delete "HKLM\{OVERLAYS}\{n}" /f /reg:64"#
            )));
        }
        for c in [&add, &remove] {
            assert_eq!(c.matches(exe).count(), 3);
            // nothing cmd.exe or the PowerShell line around it would take for more than text
            assert!(!c.contains(['%', '\'', '^', '|', '<', '>', '*', '\n']));
        }
    }

    /// Runs `change` (add, then remove) on a key of this test's own, for this user: the names there after each.
    #[cfg(windows)]
    fn tried(what: &str, change: impl Fn(&str, bool)) -> [Vec<bool>; 2] {
        let top = format!(r"HKCU\Software\Cloudy test {what} {}", std::process::id());
        let there = || {
            let one = |(n, id): (&str, &str)| {
                let key = format!(r"{top}\{OVERLAYS}\{n}");
                let (ok, out) = reg(&["query", &key, "/ve", "/reg:64"]);
                ok && out.contains(id)
            };
            NAMES.into_iter().zip(CLSIDS).map(one).collect()
        };
        change(&top, true);
        let added = there();
        change(&top, false);
        let left = there();
        reg(&["delete", &top, "/f", "/reg:64"]);
        [added, left]
    }

    /// The command as cmd.exe and reg.exe really read it (no administrator).
    #[cfg(windows)]
    #[test]
    fn the_command_works_as_windows_reads_it() {
        use std::os::windows::process::CommandExt;
        let exe = system32("reg.exe").to_string_lossy().into_owned();
        let got = tried("cmd", |root, add| {
            let out = Command::new(system32("cmd.exe"))
                .raw_arg(list_command(&exe, root, add))
                .output()
                .unwrap();
            println!("{out:?}");
        });
        assert_eq!(got, [vec![true; 3], vec![false; 3]]);
    }

    /// The whole way through PowerShell and `-Verb RunAs`. By hand, from a terminal that already is an administrator's
    /// (anywhere else Windows asks): `cargo test -p cloudy-desktop -- --ignored the_whole_way`
    #[cfg(windows)]
    #[test]
    #[ignore = "asks for administrator permission"]
    fn the_whole_way_as_administrator() {
        let got = tried("runas", change_list_as_admin);
        assert_eq!(got, [vec![true; 3], vec![false; 3]]);
    }
}
