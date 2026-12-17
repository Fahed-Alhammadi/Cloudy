//! Several accounts: settings, default folders ~/Cloudy/<username>, and the one-time move of an old ~/Cloudy into
//! ~/Cloudy/<username>. Port of test/accounts.test.ts; runs against temporary folders, no server needed.

use std::fs;
use std::path::{Path, PathBuf};

use cloudy_core::accounts::*;
use serde_json::json;

fn temp_home() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("cloudy-home-")
        .tempdir()
        .unwrap()
}

fn acct(f: impl FnOnce(&mut Account)) -> Account {
    let mut a = Account {
        id: "x1".into(),
        server: "https://cloud.example.com".into(),
        user: "fahed".into(),
        ..Default::default()
    };
    f(&mut a);
    a
}

#[test]
fn a_1_4_settings_file_becomes_one_account_an_empty_one_none_the_new_format_is_kept() {
    let old = parse_settings(
        &json!({ "server": "https://c.example", "user": "fahed", "displayName": "Fahed", "token": "dG9r",
        "tokenEncrypted": true, "rootId": 7, "folder": "/home/f/Cloudy", "excluded": ["Photos"], "paused": true, "openAtLogin": false }),
    );
    assert_eq!(old.version, 2);
    assert!(!old.open_at_login);
    assert_eq!(
        serde_json::to_value(&old.accounts).unwrap(),
        json!([{ "id": MIGRATED_ID, "server": "https://c.example", "user": "fahed", "displayName": "Fahed", "token": "dG9r",
            "tokenEncrypted": true, "rootId": 7, "folder": "/home/f/Cloudy", "excluded": ["Photos"], "paused": true }])
    );
    assert!(
        parse_settings(&json!({ "server": "https://c.example", "user": "fahed", "excluded": [], "paused": false, "openAtLogin": true }))
            .accounts
            .is_empty()
    );
    assert_eq!(
        serde_json::to_value(parse_settings(&json!(null))).unwrap(),
        json!({ "version": 2, "accounts": [], "openAtLogin": true })
    );
    let v2 = json!({ "version": 2, "openAtLogin": true, "accounts": [
        { "id": "a", "server": "https://cloud.example.com", "user": "fahed", "excluded": [], "paused": false },
        { "id": "b", "server": "https://cloud.example.com", "user": "demo1", "excluded": [], "paused": false } ] });
    assert_eq!(serde_json::to_value(parse_settings(&v2)).unwrap(), v2);
}

#[test]
fn user_names_become_safe_folder_names() {
    assert_eq!(folder_name("fahed"), "fahed");
    assert_eq!(folder_name("a/b\\c:d*e?"), "a_b_c_d_e_");
    assert_eq!(folder_name("name. "), "name");
    assert_eq!(folder_name(".."), "account");
    assert_eq!(folder_name("con"), "con_");
    assert_eq!(folder_name("Cafe\u{301}"), "Café"); // NFC
}

fn some(p: &str) -> Option<&Path> {
    Some(Path::new(p))
}

#[test]
fn sync_folders_may_not_be_the_same_or_inside_each_other_also_through_case_or_links() {
    assert!(!overlaps(
        Path::new("/h/Cloudy/demo1"),
        &[some("/h/Cloudy/fahed")],
        "linux"
    ));
    assert!(overlaps(
        Path::new("/h/Cloudy/fahed"),
        &[some("/h/Cloudy/fahed")],
        "linux"
    ));
    assert!(overlaps(
        Path::new("/h/Cloudy/demo1"),
        &[some("/h/Cloudy")],
        "linux"
    ));
    assert!(overlaps(
        Path::new("/h/Cloudy"),
        &[some("/h/Cloudy/fahed")],
        "linux"
    ));
    assert!(!overlaps(
        Path::new("/h/Cloudy/fahed2"),
        &[some("/h/Cloudy/fahed"), None],
        "linux"
    ));
    assert!(overlaps(
        Path::new("/h/Cloudy/demo1"),
        &[some("/h/cloudy")],
        "darwin"
    ));
    assert!(!overlaps(
        Path::new("/h/Cloudy/demo1"),
        &[some("/h/cloudy")],
        "linux"
    ));
    let home = temp_home();
    let h = home.path();
    fs::create_dir_all(h.join("real/fahed")).unwrap();
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(h.join("real"), h.join("link")).is_ok();
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_dir(h.join("real"), h.join("link")).is_ok();
    if !linked {
        return; // Windows without Developer Mode may not create symlinks
    }
    let real = h.join("real/fahed");
    assert!(overlaps(
        &h.join("link/fahed/sub"),
        &[Some(real.as_path())],
        "linux"
    ));
}

#[test]
fn default_folders_cloudy_username_numbered_when_taken_never_inside_another_account() {
    let home = temp_home();
    let h = home.path();
    let c = |s: &str| h.join("Cloudy").join(s);
    assert_eq!(default_folder(h, "fahed", &[]), c("fahed"));
    let f = c("fahed");
    assert_eq!(default_folder(h, "demo1", &[Some(&f)]), c("demo1"));
    assert_eq!(default_folder(h, "fahed", &[Some(&f)]), c("fahed (2)"));
    fs::create_dir_all(c("sara")).unwrap();
    fs::write(c("sara").join("notes.txt"), "mine").unwrap();
    assert_eq!(default_folder(h, "sara", &[]), c("sara (2)"));
    fs::create_dir_all(c("empty")).unwrap();
    fs::write(c("empty").join(".DS_Store"), "").unwrap();
    assert_eq!(default_folder(h, "empty", &[]), c("empty"));
    let main = h.join("Cloudy");
    assert_eq!(
        default_folder(h, "demo1", &[Some(&main)]),
        h.join("Cloudy Files").join("demo1")
    );
}

/// What the app does at start: journal the move, run it, and record the result like the settings would.
fn start_up(home: &Path, a: &mut Account) -> Option<MoveResult> {
    if needs_move(home, a, this_platform()) {
        a.moving_from = a.folder.clone();
    }
    a.moving_from.as_ref()?;
    Some(run_move(home, a))
}

#[cfg(unix)]
fn ino(p: &Path) -> u64 {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(p).unwrap().ino()
}
#[cfg(not(unix))]
fn ino(p: &Path) -> u64 {
    fs::metadata(p).unwrap().len()
}

fn old_cloudy(home: &Path) -> u64 {
    let old = home.join("Cloudy");
    fs::create_dir_all(old.join("Photos/fahed")).unwrap();
    fs::create_dir_all(old.join("fahed")).unwrap();
    fs::write(
        old.join("fahed/inside.txt"),
        "in the server folder \"fahed\"",
    )
    .unwrap();
    fs::write(old.join("notes.txt"), "hello").unwrap();
    fs::write(old.join("Photos/fahed/a.jpg"), "jpg").unwrap();
    fs::write(old.join(".hidden"), "x").unwrap();
    ino(&old.join("notes.txt"))
}

fn read(p: PathBuf) -> String {
    fs::read_to_string(p).unwrap()
}

fn names(p: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(p)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into())
        .collect();
    v.sort();
    v
}

fn s(p: &Path) -> Option<String> {
    Some(p.to_string_lossy().into())
}

#[test]
fn an_old_cloudy_moves_into_cloudy_username_same_files_same_identities_hidden_files_too() {
    let home = temp_home();
    let h = home.path();
    let i = old_cloudy(h);
    let mut a = acct(|a| a.folder = s(&h.join("Cloudy")));
    let target = h.join("Cloudy/fahed");
    assert_eq!(start_up(h, &mut a), Some(MoveResult::Moved(target.clone())));
    assert_eq!(read(target.join("notes.txt")), "hello");
    assert_eq!(
        read(target.join("fahed/inside.txt")),
        "in the server folder \"fahed\""
    );
    assert_eq!(read(target.join("Photos/fahed/a.jpg")), "jpg");
    assert_eq!(read(target.join(".hidden")), "x");
    assert_eq!(ino(&target.join("notes.txt")), i);
    assert_eq!(
        names(&h.join("Cloudy")),
        vec![MARKER.to_string(), "fahed".into()]
    );
    assert_eq!(names(h), vec!["Cloudy".to_string()]);
    assert_eq!(start_up(h, &mut acct(|a| a.folder = s(&target))), None);
}

#[test]
fn a_crash_after_the_move_but_before_the_settings_were_saved_never_moves_it_a_second_time() {
    let home = temp_home();
    let h = home.path();
    old_cloudy(h);
    let target = h.join("Cloudy/fahed");
    assert_eq!(
        start_up(h, &mut acct(|a| a.folder = s(&h.join("Cloudy")))),
        Some(MoveResult::Moved(target.clone()))
    );
    let mut again = acct(|a| {
        a.folder = s(&h.join("Cloudy"));
        a.moving_from = s(&h.join("Cloudy"));
    });
    assert_eq!(
        start_up(h, &mut again),
        Some(MoveResult::Moved(target.clone()))
    );
    assert_eq!(
        read(target.join("fahed/inside.txt")),
        "in the server folder \"fahed\""
    );
    assert_eq!(read(target.join("notes.txt")), "hello");
    assert!(!needs_move(
        h,
        &acct(|a| a.folder = s(&h.join("Cloudy"))),
        this_platform()
    ));
}

#[test]
fn an_interrupted_move_is_finished_at_the_next_start_other_folders_are_never_moved() {
    let home = temp_home();
    let h = home.path();
    let aside = h.join(".Cloudy-moving-x1");
    fs::create_dir(&aside).unwrap();
    fs::write(aside.join("notes.txt"), "hello").unwrap();
    let journal = h.join("Cloudy");
    let mut a = acct(|a| {
        a.folder = s(&journal);
        a.moving_from = s(&journal);
    });
    assert_eq!(
        start_up(h, &mut a),
        Some(MoveResult::Moved(h.join("Cloudy/fahed")))
    );
    assert_eq!(read(h.join("Cloudy/fahed/notes.txt")), "hello");
    fs::create_dir_all(h.join("Documents/Cloudy")).unwrap();
    let mut x2 = acct(|a| {
        a.id = "x2".into();
        a.folder = s(&h.join("Documents/Cloudy"));
    });
    assert_eq!(start_up(h, &mut x2), None);
    assert_eq!(start_up(h, &mut acct(|a| a.id = "x3".into())), None);
    let other = temp_home();
    let mut x4 = acct(|a| {
        a.id = "x4".into();
        a.folder = s(&other.path().join("Cloudy"));
    });
    assert_eq!(start_up(other.path(), &mut x4), None);
}

#[test]
fn an_old_folder_chosen_as_lowercase_cloudy_on_macos_is_moved_too() {
    let home = temp_home();
    let h = home.path();
    fs::create_dir(h.join("Cloudy")).unwrap();
    fs::write(h.join("Cloudy/notes.txt"), "hello").unwrap();
    // The comparison folds case as macOS does; on a case-sensitive volume "cloudy" does not exist, so canonical()
    // still lower-cases both spellings for "darwin".
    assert!(needs_move(
        h,
        &acct(|a| a.folder = s(&h.join("cloudy"))),
        "darwin"
    ));
}

#[test]
fn a_place_chosen_with_change_gets_cloudy_username_unless_it_is_already_that_folder() {
    let p = |parts: &[&str]| {
        let mut b = resolve(Path::new("/Users/me"));
        for x in parts {
            b.push(x);
        }
        b
    };
    assert_eq!(
        folder_in(&p(&["Documents"]), "fahed", "darwin"),
        p(&["Documents", "Cloudy", "fahed"])
    );
    assert_eq!(
        folder_in(&p(&["Documents", "Cloudy"]), "fahed", "darwin"),
        p(&["Documents", "Cloudy", "fahed"])
    );
    assert_eq!(
        folder_in(&p(&["Documents", "cloudy"]), "fahed", "darwin"),
        p(&["Documents", "cloudy", "fahed"])
    );
    assert_eq!(
        folder_in(&p(&["Cloudy", "fahed"]), "fahed", "darwin"),
        p(&["Cloudy", "fahed"])
    );
    assert_eq!(
        folder_in(&p(&["Cloudy", "Fahed"]), "fahed", "darwin"),
        p(&["Cloudy", "Fahed"])
    );
    assert_eq!(
        folder_in(&p(&["Cloudy", "Fahed"]), "fahed", "linux"),
        p(&["Cloudy", "Fahed", "Cloudy", "fahed"])
    );
    assert_eq!(
        folder_in(&p(&["Cloudy", "fahed (2)"]), "fahed", "darwin"),
        p(&["Cloudy", "fahed (2)"])
    );
    assert_eq!(
        folder_in(&p(&["Work"]), "a/b", "linux"),
        p(&["Work", "Cloudy", "a_b"])
    );
}

#[test]
fn theme_and_notification_choices_are_kept_anything_unknown_is_dropped() {
    let s = parse_settings(
        &json!({ "version": 2, "accounts": [], "openAtLogin": true, "theme": "dark",
        "notify": { "stopped": false, "update": true, "bogus": true, "conflict": "yes" } }),
    );
    assert_eq!(s.theme.as_deref(), Some("dark"));
    assert_eq!(
        serde_json::to_value(&s.notify).unwrap(),
        json!({ "stopped": false, "update": true })
    );
    let none = parse_settings(
        &json!({ "version": 2, "accounts": [], "openAtLogin": true, "theme": "system", "notify": "all" }),
    );
    assert_eq!(none.theme, None);
    assert_eq!(none.notify, None);
}

#[test]
fn speed_limits_and_ignore_rules_are_kept_bad_values_are_dropped_or_brought_into_range() {
    let s = parse_settings(&json!({ "version": 2, "accounts": [], "openAtLogin": true,
        "speed": { "up": { "on": true, "mbps": 2 }, "down": { "on": false, "mbps": 5000 }, "side": { "on": true, "mbps": 1 } },
        "ignore": ["*.tmp", "node_modules/", "*", "a/b", "", 42, "*.tmp"] }));
    assert_eq!(
        serde_json::to_value(&s.speed).unwrap(),
        json!({ "up": { "on": true, "mbps": 2.0 }, "down": { "on": false, "mbps": 1000.0 } })
    );
    assert_eq!(
        s.ignore,
        Some(vec!["*.tmp".to_string(), "node_modules/".into()])
    );
    let none = parse_settings(
        &json!({ "version": 2, "accounts": [], "openAtLogin": true, "speed": { "up": { "on": "yes", "mbps": 2 } }, "ignore": "x" }),
    );
    assert_eq!(none.speed, None);
    assert_eq!(none.ignore, None);
}
