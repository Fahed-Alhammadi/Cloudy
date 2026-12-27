//! What only the Mac needs:
//!   data folder    ~/Library/Application Support/Cloudy ("Cloudy Dev" for development builds)
//!   sign-in        the login Keychain, service = the app's identifier, account = the account id (secrets.rs)
//!   login item     the app itself, registered with Login Items (SMAppService), not a LaunchAgent file: a second
//!                  registration would start Cloudy twice
//!   Finder badges  CloudyFinder.appex in Contents/PlugIns, turned on or off with pluginkit
//!   Dock icon      only while the window is open (the app is a menu bar app)

use std::path::{Path, PathBuf};
use std::process::Command;

use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_foundation::NSAppleEventManager;
use objc2_service_management::{SMAppService, SMAppServiceStatus};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Wry};

/// The app menu: Cloudy (About, Check for Updates…, Settings… ⌘,, Hide, Quit ⌘Q), Edit (so
/// ⌘C/⌘V work in the window's fields), Window. Quit stops the engines first (`Shell::quit`).
pub fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let sep = || PredefinedMenuItem::separator(app);
    let cloudy = Submenu::with_items(
        app,
        "Cloudy",
        true,
        &[
            &MenuItem::with_id(app, "app:about", "About Cloudy", true, None::<&str>)?,
            &MenuItem::with_id(app, "app:check", "Check for Updates…", true, None::<&str>)?,
            &sep()?,
            &MenuItem::with_id(app, "app:settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &sep()?,
            &PredefinedMenuItem::hide(app, Some("Hide Cloudy"))?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &sep()?,
            &MenuItem::with_id(app, "app:quit", "Quit Cloudy", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&cloudy, &edit, &window])
}

/// The app's own data folder: "Cloudy" for the installed app (io.cloudy.desktop), "Cloudy Dev" for development
/// builds, and a test copy with another identifier (app/macos/build.sh CLOUDY_IDENTIFIER) its identifier, so a test
/// copy never opens the installed Cloudy's data, also when macOS starts it without CLOUDY_USER_DATA (after an update).
pub fn data_dir(home: &Path, dev: bool, identifier: &str) -> PathBuf {
    let support = home.join("Library").join("Application Support");
    if dev {
        support.join("Cloudy Dev")
    } else if identifier == "io.cloudy.desktop" {
        support.join("Cloudy")
    } else {
        support.join(identifier)
    }
}

/// How quickly the second click has to follow (System Settings → Mouse).
pub fn double_click_time() -> std::time::Duration {
    // SAFETY: a class method without arguments that returns seconds.
    let s: f64 = unsafe { msg_send![class!(NSEvent), doubleClickInterval] };
    std::time::Duration::from_secs_f64(s.clamp(0.1, 5.0))
}

/// The tray panel: a window without a title bar has square corners on the Mac, so its content is rounded here. It
/// opens on the desktop in front, also beside a full-screen app.
pub fn round_panel(w: &tauri::WebviewWindow) {
    const MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
    let w2 = w.clone();
    let _ = w.run_on_main_thread(move || {
        let Ok(window) = w2.ns_window() else { return };
        // SAFETY: on the main thread, where AppKit wants it; the pointer is this window's NSWindow.
        unsafe {
        let window = &*(window as *const AnyObject);
        let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![window, setOpaque: false];
        let _: () = msg_send![window, setBackgroundColor: clear];
        let _: () =
            msg_send![window, setCollectionBehavior: MOVE_TO_ACTIVE_SPACE | FULL_SCREEN_AUXILIARY];
        let view: *mut AnyObject = msg_send![window, contentView];
        let _: () = msg_send![view, setWantsLayer: true];
        let layer: *mut AnyObject = msg_send![view, layer];
        let _: () = msg_send![layer, setCornerRadius: 12.0f64];
        let _: () = msg_send![layer, setMasksToBounds: true];
        let _: () = msg_send![window, invalidateShadow];
    }
    });
}

/// The tray panel was closed by hand: the app used before is in front again (unless Cloudy's window is open).
pub fn give_focus_back(app: &AppHandle) {
    let open = app
        .get_webview_window(crate::shell::MAIN)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if !open {
        let _ = app.hide();
    }
}

/// After an update: opens this app again once this process has ended. False when that could not be arranged (or this is
/// no `.app`, a development run).
pub fn open_when_ended() -> bool {
    let program = std::env::current_exe().unwrap_or_default();
    let Some(bundle) = bundle_of(&program) else {
        return false;
    };
    let mut open = Command::new("/usr/bin/open");
    open.arg(bundle);
    start_after(std::process::id(), &open)
        .inspect_err(|e| {
            eprintln!("Cloudy: the restart could not wait for this version to end: {e}")
        })
        .is_ok()
}

/// The `.app` a program is in.
fn bundle_of(program: &Path) -> Option<&Path> {
    let macos = program.parent()?;
    let bundle = macos.parent()?.parent()?;
    (macos.ends_with("Contents/MacOS") && bundle.extension().is_some_and(|e| e == "app"))
        .then_some(bundle)
}

/// Runs `command` once the process `id` has ended (after 30 seconds in any case). Returns at once: a small shell
/// waits, which outlives this process. A command that fails is tried again: the system may need a moment to notice
/// that the old copy is gone, and without a new try the app would stay closed.
fn start_after(id: u32, command: &Command) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt as _;
    use std::process::Stdio;
    // The program and its arguments are handed over as arguments, never put into the script.
    let wait = r#"id=$1; shift; n=0; while kill -0 "$id" 2>/dev/null && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done; n=0; until "$@"; do n=$((n+1)); [ $n -ge 10 ] && exit 1; sleep 0.5; done"#;
    Command::new("/bin/sh")
        .args(["-c", wait, "sh", &id.to_string()])
        .arg(command.get_program())
        .args(command.get_args())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map(|_| ())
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
    fn the_new_version_starts_only_when_the_old_one_has_ended() {
        let folder = tempfile::tempdir().unwrap();
        let started = folder.path().join("started 'here'");
        let mut old = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let mut new = Command::new("/usr/bin/touch");
        new.arg(&started);
        start_after(old.id(), &new).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert!(!started.exists(), "the old one still runs");
        old.kill().unwrap();
        old.wait().unwrap();
        let end = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !started.exists() && std::time::Instant::now() < end {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(started.exists(), "started once it had ended");
    }

    #[test]
    fn only_a_program_in_an_app_is_opened_as_one() {
        let bundle = |p: &str| bundle_of(Path::new(p)).map(|b| b.to_string_lossy().into_owned());
        assert_eq!(
            bundle("/Applications/Cloudy.app/Contents/MacOS/cloudy").as_deref(),
            Some("/Applications/Cloudy.app")
        );
        assert_eq!(bundle("/work/target/debug/cloudy"), None);
        assert_eq!(bundle(""), None);
    }

    #[test]
    fn the_data_folder_is_application_support_cloudy() {
        let home = Path::new("/Users/someone");
        assert_eq!(
            data_dir(home, false, "io.cloudy.desktop"),
            Path::new("/Users/someone/Library/Application Support/Cloudy")
        );
        assert_eq!(
            data_dir(home, false, "io.cloudy.desktop.test"),
            Path::new("/Users/someone/Library/Application Support/io.cloudy.desktop.test")
        );
        assert_eq!(
            data_dir(home, true, "io.cloudy.desktop.dev"),
            Path::new("/Users/someone/Library/Application Support/Cloudy Dev")
        );
    }
}

/// System notifications through Apple's User Notifications framework (the notification
/// plugin uses the older NSUserNotification API, which Apple no longer develops). Clicking one opens the page it is
/// about: the page and account travel in the request's identifier (JSON), so nothing else has to be kept.
/// Only for a real app bundle: the framework stops the process when the binary is not inside one (`cargo run`), and
/// [`notifications_available`] says so first.
pub mod notifications {
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicU64, Ordering};

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AllocAnyThread, define_class, msg_send};
    use objc2_foundation::{NSBundle, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use serde_json::{Value, json};

    type OnClick = Box<dyn Fn(Option<String>, Option<String>) + Send + Sync>;
    static ON_CLICK: OnceLock<OnClick> = OnceLock::new();
    static NEXT: AtomicU64 = AtomicU64::new(1);

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "CloudyNotificationDelegate"]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Shown as a banner even while Cloudy is the active app.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                handler.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                handler: &block2::DynBlock<dyn Fn()>,
            ) {
                let id = response.notification().request().identifier().to_string();
                let (page, account) = target(&id);
                if let Some(f) = ON_CLICK.get() {
                    f(page, account);
                }
                handler.call(());
            }
        }
    );

    impl Delegate {
        fn new() -> Retained<Self> {
            let this = Self::alloc().set_ivars(());
            unsafe { msg_send![super(this), init] }
        }
    }

    /// The request identifier for a notification about `page` of `account` (unique: banners never replace each
    /// other), and back.
    pub(crate) fn identifier(page: Option<&str>, account: Option<&str>) -> String {
        json!({ "page": page, "account": account, "n": NEXT.fetch_add(1, Ordering::Relaxed) })
            .to_string()
    }

    pub(crate) fn target(identifier: &str) -> (Option<String>, Option<String>) {
        let v: Value = serde_json::from_str(identifier).unwrap_or(Value::Null);
        let s = |k: &str| v[k].as_str().filter(|s| !s.is_empty()).map(str::to_string);
        (s("page"), s("account"))
    }

    /// Inside a signed app bundle with an identifier: the framework works only there.
    pub fn notifications_available() -> bool {
        NSBundle::mainBundle().bundleIdentifier().is_some()
            && NSBundle::mainBundle()
                .bundlePath()
                .to_string()
                .ends_with(".app")
    }

    /// Becomes the framework's delegate (once, at start-up), so clicks reach `on_click`.
    pub fn set_up(on_click: OnClick) {
        if !notifications_available() || ON_CLICK.set(on_click).is_err() {
            return;
        }
        let delegate = Delegate::new();
        UNUserNotificationCenter::currentNotificationCenter()
            .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center keeps only a weak reference: the delegate lives as long as the app.
        std::mem::forget(delegate);
    }

    /// Shows a notification. The first one asks macOS for permission; without it nothing is shown.
    pub fn post(title: &str, body: &str, page: Option<&str>, account: Option<&str>) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&identifier(page, account)),
            &content,
            None,
        );
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let add = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            if granted.as_bool() {
                UNUserNotificationCenter::currentNotificationCenter()
                    .addNotificationRequest_withCompletionHandler(&request, None);
            }
        });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &add,
        );
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_identifier_carries_the_page_and_account() {
            let a = identifier(Some("conflicts"), Some("10fa506e17f1"));
            let b = identifier(Some("conflicts"), Some("10fa506e17f1"));
            assert_ne!(a, b);
            assert_eq!(
                target(&a),
                (Some("conflicts".into()), Some("10fa506e17f1".into()))
            );
            assert_eq!(target(&identifier(None, None)), (None, None));
            assert_eq!(target("not json"), (None, None));
        }

        // The delegate class registers with the Objective-C runtime (objc2 checks each method's types against the
        // protocol in debug builds) and answers the two messages the framework sends.
        #[test]
        fn the_delegate_answers_the_frameworks_messages() {
            use objc2::sel;
            let delegate = Delegate::new();
            let proto: &ProtocolObject<dyn UNUserNotificationCenterDelegate> =
                ProtocolObject::from_ref(&*delegate);
            assert!(proto.respondsToSelector(sel!(
                userNotificationCenter:willPresentNotification:withCompletionHandler:
            )));
            assert!(proto.respondsToSelector(sel!(
                userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:
            )));
            assert!(delegate.conformsToProtocol(
                objc2::runtime::AnyProtocol::get(c"UNUserNotificationCenterDelegate").unwrap()
            ));
        }
    }
}
