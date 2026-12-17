// What only the Mac app can do for the core (app.rs `Platform`): Keychain, Trash, notifications, dialogs, Finder,
// the login item, the theme, the Finder extension and Sparkle. The core calls these from its own threads and waits;
// anything that needs AppKit hops to the main thread (which never waits for the core, see CoreHost).
import AppKit
import ServiceManagement
import SystemConfiguration
import UserNotifications

final class MacPlatform: PlatformCallback, @unchecked Sendable {
    private let secrets: SecretStore
    private let dev: Bool

    init(secrets: SecretStore, dev: Bool) {
        self.secrets = secrets
        self.dev = dev
    }

    private func onMain<T: Sendable>(_ f: @MainActor () -> T) -> T {
        if Thread.isMainThread { return MainActor.assumeIsolated(f) }
        return DispatchQueue.main.sync { MainActor.assumeIsolated(f) }
    }

    // MARK: secrets

    func secretGet(key: String) -> String? { secrets.get(key) }
    func secretSet(key: String, value: String) -> Bool { secrets.set(key, value) }
    func secretDelete(key: String) { secrets.delete(key) }
    func secureStorage() -> Bool { true }

    // MARK: files

    func trash(path: String) -> Bool {
        #if DEBUG
        // Development (CLOUDY_TEST_TRASH=<folder>): "the Trash" is a folder of the test, not the user's own Trash.
        if let dir = ProcessInfo.processInfo.environment["CLOUDY_TEST_TRASH"], !dir.isEmpty {
            let src = URL(fileURLWithPath: path)
            let dest = URL(fileURLWithPath: dir).appendingPathComponent("\(UUID().uuidString.prefix(8))-\(src.lastPathComponent)")
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            return (try? FileManager.default.moveItem(at: src, to: dest)) != nil
        }
        #endif
        do {
            try FileManager.default.trashItem(at: URL(fileURLWithPath: path), resultingItemURL: nil)
            return true
        } catch { return false }
    }

    func openUrl(url: String) {
        guard let u = URL(string: url), ["https", "http", "x-apple.systempreferences"].contains(u.scheme ?? "") else { return }
        DispatchQueue.main.async { NSWorkspace.shared.open(u) }
    }

    func showInFileManager(path: String) {
        let u = URL(fileURLWithPath: path)
        DispatchQueue.main.async { NSWorkspace.shared.activateFileViewerSelecting([u]) }
    }

    func openPath(path: String) {
        let u = URL(fileURLWithPath: path)
        DispatchQueue.main.async { NSWorkspace.shared.open(u) }
    }

    func copyText(text: String) {
        DispatchQueue.main.async {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        }
    }

    // MARK: notifications and dialogs

    func notify(title: String, body: String, page: String?, account: String?) {
        Notifications.post(title: title, body: body, page: page, account: account)
    }

    func confirm(message: String, detail: String, ok: String, cancel: String) -> Bool {
        onMain {
            let alert = NSAlert()
            alert.messageText = message
            alert.informativeText = detail
            alert.addButton(withTitle: ok)
            alert.addButton(withTitle: cancel)
            NSApp.activate()
            return alert.runModal() == .alertFirstButtonReturn
        }
    }

    func chooseFolder(title: String, message: String, button: String, defaultPath: String) -> String? {
        onMain {
            let panel = NSOpenPanel()
            panel.title = title
            panel.message = message
            panel.prompt = button
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = true
            panel.allowsMultipleSelection = false
            panel.directoryURL = URL(fileURLWithPath: defaultPath, isDirectory: true)
            NSApp.activate()
            return panel.runModal() == .OK ? panel.url?.path : nil
        }
    }

    // MARK: system

    func setOpenAtLogin(on: Bool) {
        guard !dev else { return } // a development build never adds itself as a login item
        do {
            if on {
                if SMAppService.mainApp.status != .enabled { try SMAppService.mainApp.register() }
            } else if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            }
        } catch {
            NSLog("Cloudy: login item: \(error.localizedDescription)")
        }
    }

    func setTheme(theme: String) {
        DispatchQueue.main.async {
            NSApp.appearance = switch theme {
            case "light": NSAppearance(named: .aqua)
            case "dark": NSAppearance(named: .darkAqua)
            default: nil
            }
        }
    }

    func computerName() -> String {
        (SCDynamicStoreCopyComputerName(nil, nil) as String?) ?? ""
    }

    // MARK: Finder extension

    func startBadges(wanted: Bool) -> String {
        dev ? "missing" : FinderExtension.start()
    }

    func setBadges(on: Bool) -> String {
        dev ? "missing" : FinderExtension.set(on)
    }

    // MARK: updates

    func update(action: String) -> String {
        switch action {
        case "state":
            return UpdateBox.shared.get()
        case "check":
            DispatchQueue.main.async { Updater.shared.check() }
            return "checking"
        case "install":
            DispatchQueue.main.async { Updater.shared.install() }
            return "installing"
        case "open":
            openUrl(url: "https://github.com/Fahed-Alhammadi/Cloudy/releases/latest")
            return "opened"
        default:
            return ""
        }
    }
}

/// System notifications. Clicking one opens the page it is about (`openPage` in the core).
enum Notifications {
    nonisolated(unsafe) static var onClick: (@Sendable (String?, String?) -> Void)?
    private static let delegate = Delegate()

    static func setUp() {
        UNUserNotificationCenter.current().delegate = delegate
    }

    static func post(title: String, body: String, page: String?, account: String?) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            var info: [String: String] = [:]
            if let page { info["page"] = page }
            if let account { info["account"] = account }
            content.userInfo = info
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
        }
    }

    final class Delegate: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
        func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
            completionHandler([.banner, .list])
        }

        func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                    withCompletionHandler completionHandler: @escaping () -> Void) {
            let info = response.notification.request.content.userInfo
            Notifications.onClick?(info["page"] as? String, info["account"] as? String)
            completionHandler()
        }
    }
}
