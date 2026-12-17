// Cloudy for macOS: a menu bar app with one window. The Rust core does the syncing (CoreHost); this file starts it with
// the right folders, owns the window, the menu bar item, the app menu, Sparkle, sleep/wake and quitting.
import AppKit
import SwiftUI

@main
enum Main {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}

/// Where this copy keeps its data. A development build never uses the installed Cloudy's folders (global rule §16).
struct Places {
    let data: URL
    let home: URL
    let dev: Bool
    let badgePortFile: URL?

    static func current() -> Places {
        let env = ProcessInfo.processInfo.environment
        let fm = FileManager.default
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        #if DEBUG
        let dev = true
        let data = env["CLOUDY_USER_DATA"].map { URL(fileURLWithPath: $0) } ?? support.appendingPathComponent("Cloudy Dev")
        #else
        let dev = false
        let data = env["CLOUDY_USER_DATA"].map { URL(fileURLWithPath: $0) } ?? support.appendingPathComponent("Cloudy")
        #endif
        let home = env["CLOUDY_HOME"].map { URL(fileURLWithPath: $0) } ?? fm.homeDirectoryForCurrentUser
        try? fm.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // The Finder extension reads ~/Library/Application Support/Cloudy/finder.json: only the installed app serves it.
        #if DEBUG
        let port: URL? = nil
        #else
        let port: URL? = data.appendingPathComponent("finder.json")
        #endif
        return Places(data: data, home: home, dev: dev, badgePortFile: port)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let model = AppModel()
    private var window: NSWindow?
    private var statusMenu: StatusMenu?
    private var atLogin = false
    private var quitting = false
    private var lastAutoUpdate: Bool?

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Only known while the launch is handled: started by the login item?
        if let event = NSAppleEventManager.shared().currentAppleEvent,
           event.eventID == kAEOpenApplication,
           event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem {
            atLogin = true
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        NSApp.mainMenu = mainMenu()
        Notifications.setUp()
        Notifications.onClick = { [weak self] page, account in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self else { return }
                    if let page { self.model.send("openPage", page, account) } else { self.showWindow() }
                }
            }
        }
        let places = Places.current()
        let info = Bundle.main.infoDictionary ?? [:]
        let service = info["CloudyKeychainService"] as? String ?? "io.cloudy.desktop"
        var secrets: SecretStore = Keychain(service: service)
        #if DEBUG
        if ProcessInfo.processInfo.environment["CLOUDY_TEST_SECRETS"] == "file" { secrets = FileSecrets(folder: places.data) }
        #endif
        let platform = MacPlatform(secrets: secrets, dev: places.dev)
        let config = CoreConfig(
            dataDir: places.data.path, homeDir: places.home.path,
            appVersion: info["CFBundleShortVersionString"] as? String ?? "0.0.0", dev: places.dev,
            resourcesDir: Bundle.main.resourcePath, badgePortFile: places.badgePortFile?.path, atLogin: atLogin)

        let updater = Updater.shared
        statusMenu = StatusMenu(model: model, updater: updater)
        model.showWindow = { [weak self] in self?.showWindow() }
        model.onMenu = { [weak self] m in self?.statusMenu?.show(m) }
        model.onState = { [weak self] s in self?.stateChanged(s) }
        updater.onChange = { [weak self] in self?.statusMenu?.refresh() }
        updater.onReady = { [weak self] version in
            guard self?.model.state?.notify.update == true else { return }
            Notifications.post(title: "Cloudy \(version) is ready", body: "It is installed when you restart or quit Cloudy.",
                               page: nil, account: nil)
        }
        model.start(config: config, platform: platform)

        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) {
            [weak self] _ in MainActor.assumeIsolated { self?.model.send("wake") }
        }
        Debug.apply(model)
    }

    private var shownOnce = false
    private func stateChanged(_ s: AppState) {
        if lastAutoUpdate == nil {
            Updater.shared.start(automatic: s.autoUpdate)
        } else if lastAutoUpdate != s.autoUpdate {
            Updater.shared.setAutomatic(s.autoUpdate)
        }
        lastAutoUpdate = s.autoUpdate
        if !shownOnce {
            shownOnce = true
            // First run, signed out, or an account still to set up: always. Opened by the user (not the login item): too.
            if !atLogin || s.accounts.isEmpty || s.accounts.contains(where: { !$0.configured }) || Debug.wantsWindow {
                showWindow()
            }
        }
    }

    // MARK: window

    func showWindow() {
        if window == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                             backing: .buffered, defer: false)
            w.title = "Cloudy"
            w.titlebarAppearsTransparent = true
            w.titleVisibility = .hidden
            w.minSize = NSSize(width: 760, height: 560)
            w.isReleasedWhenClosed = false
            w.delegate = self
            w.contentViewController = NSHostingController(rootView: RootView(model: model))
            w.setContentSize(NSSize(width: 1100, height: 720))
            w.center()
            w.setFrameAutosaveName("CloudyMain")
            Debug.style(w)
            window = w
        }
        // The Dock icon shows only while the window is open.
        NSApp.setActivationPolicy(.regular)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    func windowWillClose(_ notification: Notification) {
        guard !quitting else { return }
        DispatchQueue.main.async { NSApp.setActivationPolicy(.accessory) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let core = model.core, !quitting else { return .terminateNow }
        quitting = true
        // Engines stop and save what their cycles finished (bounded by the core), then Cloudy quits.
        DispatchQueue.global(qos: .userInitiated).async {
            core.shutdown()
            DispatchQueue.main.async { NSApp.reply(toApplicationShouldTerminate: true) }
        }
        return .terminateLater
    }

    // MARK: app menu (while the window is open)

    private func mainMenu() -> NSMenu {
        let bar = NSMenu()
        let appItem = NSMenuItem()
        let app = NSMenu(title: "Cloudy")
        app.addItem(ClosureItem(title: "About Cloudy") { [weak self] in
            self?.model.go(.settings, tab: .about)
            self?.showWindow()
        })
        let check = ClosureItem(title: "Check for Updates…") { Updater.shared.check() }
        check.isHidden = !Updater.shared.isAvailable
        app.addItem(check)
        app.addItem(.separator())
        let settings = ClosureItem(title: "Settings…") { [weak self] in
            self?.model.go(.settings, tab: .general)
            self?.showWindow()
        }
        settings.keyEquivalent = ","
        app.addItem(settings)
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Cloudy", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let others = app.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        others.keyEquivalentModifierMask = [.command, .option]
        app.addItem(.separator())
        app.addItem(withTitle: "Quit Cloudy", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app
        bar.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        bar.addItem(editItem)

        let windowItem = NSMenuItem()
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = win
        bar.addItem(windowItem)
        NSApp.windowsMenu = win
        return bar
    }
}
