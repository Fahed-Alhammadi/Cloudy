// App updates with Sparkle 2 (global rule: the standard updater, never a hand-written one).
//
// Sparkle reads `SUFeedURL` (appcast.xml of the newest GitHub release, never the GitHub API), checks once a day, and
// downloads a new version in the background. It installs only an update whose EdDSA signature matches
// `SUPublicEDKey` (the desktop's UPDATE_SIGNING_KEY) and that carries the same Developer ID. Cloudy never restarts by
// itself: a downloaded update is installed when Cloudy quits, or at once with "Restart to update" (menu, Settings).
// Settings → Updates → "Look for a new version once a day" (on by default) turns the daily check and download off.
// A check the user starts always runs and shows Sparkle's own window.
//
// Development builds have no feed (empty keys in Info.plist): no updater at all.
import AppKit
import Sparkle

/// The updater's state for the core's pushes (`update("state")` comes from a core thread).
final class UpdateBox: @unchecked Sendable {
    static let shared = UpdateBox()
    private let lock = NSLock()
    private var json = "null"
    func set(_ s: UpdateState?) {
        let text = s.flatMap { try? JSONEncoder().encode($0) }.map { String(decoding: $0, as: UTF8.self) } ?? "null"
        lock.withLock { json = text }
    }
    func get() -> String { lock.withLock { json } }
}

@MainActor
final class Updater: NSObject, ObservableObject {
    static let shared = Updater()

    private var controller: SPUStandardUpdaterController?
    private var installNow: (() -> Void)?
    private var started = false
    /// The state shown in Settings and the menu (nil: this build cannot update itself).
    @Published private(set) var state: UpdateState?
    /// Called when an update is ready (notification, menu).
    var onReady: ((String) -> Void)?
    var onChange: (() -> Void)?

    var isAvailable: Bool { controller != nil }

    override private init() {
        super.init()
        let info = Bundle.main.infoDictionary ?? [:]
        guard let feed = info["SUFeedURL"] as? String, !feed.isEmpty,
              let key = info["SUPublicEDKey"] as? String, !key.isEmpty else { return }
        controller = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
        set(UpdateState(state: "idle"))
    }

    /// Starts the daily check; `automatic` is the Settings switch.
    func start(automatic: Bool) {
        guard let controller, !started else { return }
        started = true
        setAutomatic(automatic)
        do { try controller.updater.start() } catch {
            set(UpdateState(state: "error", message: error.localizedDescription))
        }
    }

    func setAutomatic(_ on: Bool) {
        guard let u = controller?.updater else { return }
        if u.automaticallyChecksForUpdates != on { u.automaticallyChecksForUpdates = on }
        if u.automaticallyDownloadsUpdates != on { u.automaticallyDownloadsUpdates = on }
    }

    /// "Check for updates": Sparkle's own window says what it found and may ask before downloading.
    func check() {
        guard let controller else { return }
        if state?.state == "ready" { return }
        set(UpdateState(state: "checking", version: state?.version))
        controller.checkForUpdates(nil)
    }

    /// "Restart to update": installs the downloaded update and opens Cloudy again.
    func install() {
        guard let installNow else { check(); return }
        self.installNow = nil
        installNow()
    }

    private func set(_ s: UpdateState?) {
        state = s
        UpdateBox.shared.set(s)
        onChange?()
    }
}

extension Updater: SPUUpdaterDelegate {
    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        // No percentage: Sparkle reports download progress only to its own window, not to this delegate.
        if state?.state != "ready" { set(UpdateState(state: "downloading", version: item.displayVersionString)) }
    }

    func updaterDidNotFindUpdate(_ updater: SPUUpdater) {
        set(UpdateState(state: "none", checkedAt: Date().timeIntervalSince1970 * 1000))
    }

    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem,
                 immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
        installNow = immediateInstallHandler
        let first = state?.state != "ready"
        set(UpdateState(state: "ready", version: item.displayVersionString))
        if first { onReady?(item.displayVersionString) }
        return true // Cloudy tells the user itself (menu, Settings, a notification); it installs when Cloudy quits
    }

    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        let code = (error as NSError).code
        if code == Int(SUError.noUpdateError.rawValue) || code == Int(SUError.installationCanceledError.rawValue) { return }
        if state?.state == "ready" { return }
        set(UpdateState(state: "error", message: error.localizedDescription))
    }

    /// The end of every check, also when the user chose Remind Me Later or Skip, closed Sparkle's window, or the
    /// download stopped: whatever is not "ready" by now is not coming, so "Check for updates" works again.
    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        switch state?.state {
        case "checking":
            set(UpdateState(state: "none", checkedAt: Date().timeIntervalSince1970 * 1000))
        case "downloading":
            let quiet = [SUError.noUpdateError, .installationCanceledError, .installationAuthorizeLaterError].map { Int($0.rawValue) }
            if let error, !quiet.contains((error as NSError).code) {
                set(UpdateState(state: "error", message: error.localizedDescription))
            } else {
                set(UpdateState(state: "idle"))
            }
        default:
            break
        }
    }
}
