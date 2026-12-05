import Foundation
import Observation
import Photos
import CryptoKit
import os

private let log = Logger(subsystem: "io.cloudy.app", category: "backup")

/// Settings → Photo backup: uploads the photos and videos of this iPhone to a folder on the server ("Camera Uploads"),
/// the same feature with the same switches as the Android app's (`work/Workers.kt`).
///
/// Two things upload, and they share what they know (`BackupStore`: the settings and a ledger with a line per file):
/// - this class, while Cloudy is open: when backup is switched on, on "Back up now", and when the app comes to the
///   front (at most every 15 minutes). It works on every iOS version and with every server.
/// - the `CloudyBackup` extension, while Cloudy is closed (iOS 27 and later, servers that take a file in one request):
///   switched on and off from here (`applySystem`). Whatever the system fails to send is uploaded here.
/// The server never stores the same bytes twice under a photo's name, so a file both of them send arrives once.
///
/// What the page shows is read and changed on the main thread; a run works off it, on a copy of the settings.
@Observable
final class Backup: @unchecked Sendable {
    static let shared = Backup()

    /// The photo being uploaded (counted from 1) of those this run has to do.
    struct Progress: Equatable {
        var index: Int
        var total: Int
    }

    /// Photos and videos (not their files: a Live Photo is one): on the server, still to do, and with a problem of their own.
    struct Counts: Equatable {
        var done = 0
        var waiting = 0
        var failed = 0
    }

    private(set) var settings = BackupSettings()
    /// A run is under way; `progress` is nil while it is still looking at the library and the folder.
    private(set) var running = false
    private(set) var progress: Progress?
    /// The last run did not start, or stopped: "Only on Wi-Fi" is on and this is mobile data. It starts by itself.
    private(set) var waitingForWifi = false
    private(set) var counts: Counts?
    private(set) var access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    /// iOS uploads new photos while Cloudy is closed (the extension is switched on).
    private(set) var background = false
    /// Switching the extension on was refused by iOS (always in the Simulator).
    private(set) var backgroundRefused = false

    /// The settings were read (they can't be before the iPhone's first unlock); nothing is saved over them until then.
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var task: Task<Void, Never>?
    /// A run asked for while one was ending (switched off and on again): it follows. The value is its `asked`.
    @ObservationIgnored private var next: Bool?
    @ObservationIgnored private var wifiWatch: Task<Void, Never>?
    @ObservationIgnored private var lastAttempt = Date.distantPast
    /// Counted up when everything is removed (sign-out): a run that began before it writes nothing afterwards.
    @ObservationIgnored private var epoch = 0
    private let epochLock = NSLock()
    /// Switching the extension on and off, one after the other and off the main thread.
    private let system = DispatchQueue(label: "io.cloudy.app.backup.system", qos: .utility)

    private init() { load() }

    private func load() {
        guard !loaded, let saved = try? BackupStore.settings() else { return }
        settings = saved
        loaded = true
    }

    /// Changes the settings and saves them. Main thread.
    private func change(_ edit: (inout BackupSettings) -> Void) {
        load()
        var new = settings
        edit(&new)
        guard new != settings else { return }
        settings = new
        if loaded { try? BackupStore.save(new) }
    }

    private var currentEpoch: Int { epochLock.withLock { epoch } }

    // MARK: - Accounts

    /// The account signed in right now; nil while signed out, while the Keychain can't be read, and until the
    /// account's name is known.
    @MainActor
    private var current: BackupSettings.Account? {
        let s = Session.shared
        guard s.isLoggedIn, let user = s.user?.id, !user.isEmpty else { return nil }
        return BackupSettings.Account(server: Backup.address(s.server), user: user)
    }

    private static func address(_ server: String) -> String { sameServer(server) }

    /// Called when an account signs in and whenever its details arrive. A backup set up by another account (or for
    /// another server) goes, before the new sign-in is stored where the extension reads it. What `/api/me` says the
    /// server can do is noted for the extension.
    @MainActor
    func signedIn(server: String, user: User) {
        guard !user.id.isEmpty else { return }
        load()
        let now = BackupSettings.Account(server: Backup.address(server), user: user.id)
        if let kept = settings.account, kept != now { clearAll() }
        // Only `/api/me` tells (it also names the top folder); the answer to a sign-in does not.
        guard user.rootId != nil, settings.account == now else { return }
        change {
            $0.uploadFile = Backup.takesFiles(user)
            $0.oneRequest = Backup.oneRequest(user)
        }
        applySystem()
    }

    /// Removes the settings and the ledger and switches the extension off: another account signing in, the account
    /// deleted. Signing out keeps them (`signedOut`).
    @MainActor
    func clearAll() {
        epochLock.withLock { epoch += 1 }
        task?.cancel()
        task = nil
        next = nil
        wifiWatch?.cancel()
        settings = BackupSettings()
        running = false
        progress = nil
        waitingForWifi = false
        counts = nil
        BackupStore.clear()
        loaded = true
        applySystem(cancelJobs: true)
    }

    /// Signed out: nothing is uploaded any more, here or by iOS, and the uploads iOS has in hand are withdrawn.
    /// `byUser`: the user's own "Sign out" also switches backup off; a sign-out forced by the server (it answered
    /// 401) leaves it set up for when the same account signs in again.
    /// The list of what was uploaded is kept either way (it names photos of this iPhone, nothing of the account's):
    /// without it, switching backup on again would have iOS send the whole library once more just to hear that
    /// the server has it. It goes when another account signs in (`signedIn`) or the account is deleted.
    @MainActor
    func signedOut(byUser: Bool = false) {
        next = nil
        task?.cancel()
        wifiWatch?.cancel()
        waitingForWifi = false
        if byUser { change { $0.enabled = false } }
        applySystem(cancelJobs: true, signedOut: true)
    }

    /// Reads again what the Settings app says about access to the photo library (the page opened, or the app is back
    /// from the Settings app).
    @MainActor
    func checkAccess() {
        load()
        let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status != access {
            access = status
            applySystem()
        }
        unasked()
        refreshCounts()
    }

    /// Backup is on but iOS has not asked about the photo library (privacy settings were reset, or the app's data
    /// came from another iPhone): only the switch may bring that question up, so backup goes off until it is
    /// switched on again.
    @MainActor
    private func unasked() {
        if settings.enabled, access == .notDetermined { turnOff() }
    }

    // MARK: - What the server can do

    /// The server takes a file in one request, safe to send twice (`uploadFile` in `/api/me`).
    static func takesFiles(_ user: User?) -> Bool {
        #if DEBUG
        // Simulator testing: `CLOUDY_BACKUP_NO_PUT=1` backs up as with a server before that route (chunked uploads).
        if ProcessInfo.processInfo.environment["CLOUDY_BACKUP_NO_PUT"] != nil { return false }
        #endif
        return user?.uploadFile == true
    }

    /// The largest file this app sends in one request while it is open; larger ones go up in chunks, as everywhere
    /// in the app (a chunk that fails is sent again, not the whole video). `/api/me` tells the size of a chunk as the
    /// size of a batch of small files (a chunk less its list of names). The extension has no such limit: the system
    /// sends every file whole, and the server takes any length.
    private static func oneRequest(_ user: User?) -> Int64 { user?.uploadBatch?.bytes ?? 0 }

    // MARK: - The page's switches

    /// The system's question for access to the photo library, asked straight from the switch. True: all photos.
    @MainActor
    func requestAccess() async -> Bool {
        let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        access = status
        return status == .authorized
    }

    /// Backup on. `all`: also what is already on this iPhone; else only what is added from now on. False when it
    /// can't be switched on yet: the account's details have not arrived from the server (it belongs to an account).
    @MainActor @discardableResult
    func turnOn(all: Bool) -> Bool {
        guard let account = current else { return false }
        // A ledger without an account is nobody's: never taken over.
        if settings.account != account { BackupStore.clear() }
        let user = Session.shared.user
        change {
            $0.enabled = true
            $0.since = all ? nil : Date()
            $0.account = account
            $0.uploadFile = Backup.takesFiles(user)
            $0.oneRequest = Backup.oneRequest(user)
        }
        applySystem()
        run(asked: true)
        return true
    }

    @MainActor
    func turnOff() {
        change { $0.enabled = false }
        next = nil
        task?.cancel()
        wifiWatch?.cancel()
        waitingForWifi = false
        applySystem()
    }

    @MainActor
    func setWifiOnly(_ on: Bool) {
        change { $0.wifiOnly = on }
        applySystem()
        if on { restart() } else if waitingForWifi { run(asked: false) }
    }

    @MainActor
    func setIncludeVideos(_ on: Bool) {
        change { $0.includeVideos = on }
        if !on { restart() }
        refreshCounts(runIfNew: on && settings.enabled)
    }

    /// Another upload folder: what is uploaded from now on goes there (what was uploaded stays where it is).
    @MainActor
    func setFolder(id: Int64, name: String) {
        change { $0.folderId = id; $0.folderName = name }
        restart()
    }

    /// A run works on a copy of the settings: when one is under way and a setting it must not go on without has
    /// changed (Wi-Fi only switched on, videos off, another folder), it stops and a new one follows.
    @MainActor
    private func restart() {
        guard task != nil else { return }
        next = next ?? false
        task?.cancel()
    }

    // MARK: - Uploads while Cloudy is closed

    /// Switches the `CloudyBackup` extension on when backup is on, the account is signed in, Cloudy may read all
    /// photos and the server takes a file in one request; off otherwise. iOS 27 and later. `cancelJobs`: uploads iOS
    /// still has in hand are withdrawn too (they carry the sign-in of the account that is leaving).
    @MainActor
    private func applySystem(cancelJobs: Bool = false, signedOut: Bool = false) {
        guard #available(iOS 27, *) else { return }
        // `signedOut`: the sign-in is being removed right now (`Session` still shows it).
        let want = settings.enabled && settings.folderId != nil && !signedOut && current != nil
            && current == settings.account && settings.uploadFile
        let wifiOnly = settings.wifiOnly
        system.async { [self] in
            // Not before the user was asked for the photo library (nothing here may bring up that question).
            let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
            guard status != .notDetermined else { return }
            let library = PHPhotoLibrary.shared()
            var refused = false
            do {
                if want, status == .authorized {
                    let options = PHAssetResourceUploadJobOptions()
                    options.preventsExpensiveNetworkAccess = wifiOnly
                    if library.uploadJobExtensionEnabled {
                        try library.setUploadJobExtensionOptions(options)
                    } else {
                        try library.enableUploadJobExtension(with: options)
                    }
                } else {
                    if cancelJobs, status == .authorized { Backup.cancelJobs(library) }
                    if library.uploadJobExtensionEnabled { try library.disableUploadJobExtension() }
                }
            } catch {
                refused = want
                log.error("background uploads \(want ? "on" : "off", privacy: .public) failed: \(Backup.brief(error), privacy: .public)")
            }
            let on = library.uploadJobExtensionEnabled
            DispatchQueue.main.async {
                self.background = on
                // What iOS said the last time it was asked to switch them on (kept while backup is off).
                if want { self.backgroundRefused = refused }
            }
        }
    }

    @available(iOS 27, *)
    private static func cancelJobs(_ library: PHPhotoLibrary) {
        let jobs = PHAssetResourceUploadJob.fetchJobs(action: .process, options: nil)
        guard jobs.count > 0 else { return }
        do {
            try library.performChangesAndWait {
                for i in 0..<jobs.count { PHAssetResourceUploadJobChangeRequest(for: jobs.object(at: i))?.cancel() }
            }
        } catch {
            log.error("uploads in hand not withdrawn: \(brief(error), privacy: .public)")
        }
    }

    /// An error's kind and number, without what it says (which may name a file or an address).
    fileprivate static func brief(_ error: Error) -> String {
        let e = error as NSError
        return "\(e.domain) \(e.code)"
    }

    // MARK: - Running

    /// Seconds between two runs started by coming to the front.
    private static var interval: TimeInterval {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["CLOUDY_BACKUP_INTERVAL"].flatMap(TimeInterval.init) { return s }
        #endif
        return 15 * 60
    }

    /// The app came to the front (signed in): what the page shows is brought up to date, and a run starts when the
    /// last one was a while ago, or when there are photos no run has seen yet (taken a moment ago: they don't wait
    /// for the quarter of an hour; what a run could not finish does).
    @MainActor
    func activated() {
        load()
        access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        unasked()
        guard settings.enabled else { return }
        applySystem()
        if Date().timeIntervalSince(lastAttempt) >= Backup.interval || waitingForWifi {
            run(asked: false)
        } else {
            refreshCounts(runIfNew: true)
        }
    }

    /// Starts a run unless one is under way. `asked`: the user wants it now ("Back up now", backup switched on):
    /// files that failed before are tried again at once, and files the system has but has not sent yet are sent here.
    @MainActor
    func run(asked: Bool) {
        guard settings.enabled, loaded, let account = current, account == settings.account else { return }
        if task != nil {
            next = asked || next == true
            return
        }
        lastAttempt = Date()
        wifiWatch?.cancel()
        waitingForWifi = false
        running = true
        progress = nil
        let run = BackupRun(self, settings, user: Session.shared.user, asked: asked, epoch: currentEpoch,
                            system: background)
        task = Task.detached(priority: .utility) { [self] in
            let outcome = await BackgroundTime.hold("backup") { await run.go() }
            await finished(outcome, run)
        }
    }

    @MainActor
    private func finished(_ outcome: BackupRun.Outcome, _ run: BackupRun) {
        guard run.epoch == currentEpoch else { return } // everything was removed meanwhile
        task = nil
        running = false
        progress = nil
        if let text = outcome.text {
            change { $0.lastRun = Date(); $0.lastResult = text }
        }
        if let counts = outcome.counts { self.counts = counts } else { refreshCounts() }
        #if DEBUG
        NSLog("CLOUDY backup: %@", outcome.text ?? "stopped")
        #endif
        applySystem() // the upload folder may have been found or made only now
        if let asked = next {
            next = nil
            self.run(asked: asked)
        } else if outcome.wifi, settings.enabled {
            waitForWifi(asked: run.asked)
        }
    }

    /// While the app is open and a run waits for Wi-Fi: looks every 15 seconds whether it is there.
    @MainActor
    private func waitForWifi(asked: Bool) {
        waitingForWifi = true
        wifiWatch?.cancel()
        wifiWatch = Task { @MainActor [self] in
            while waitingForWifi, settings.enabled {
                try? await Task.sleep(for: .seconds(15))
                if Task.isCancelled { return }
                if await !Connection.shared.isMetered() { return run(asked: asked) }
            }
        }
    }

    // Called by a run, from its own thread.

    fileprivate func show(_ progress: Progress, _ run: BackupRun) async {
        await MainActor.run { if run.epoch == currentEpoch { self.progress = progress } }
    }

    fileprivate func found(folder id: Int64, name: String, _ run: BackupRun) async {
        await MainActor.run {
            guard run.epoch == currentEpoch else { return }
            change { $0.folderId = id; $0.folderName = name }
            // Now, not when the run ends: the first run may be cut short by leaving the app, and iOS is to go on.
            applySystem()
        }
    }

    /// A change to the ledger by a run; refused once everything was removed.
    fileprivate func note<T>(_ run: BackupRun, _ change: (inout BackupLedger) -> T) throws -> T {
        try BackupStore.ledger { ledger in
            guard currentEpoch == run.epoch else { throw CancellationError() }
            return change(&ledger)
        }
    }

    // MARK: - What there is to do

    /// One photo or video with files to upload.
    fileprivate struct Item {
        let asset: String
        let files: [(key: String, type: PHAssetResourceType)]
    }

    /// Whether the app uploads a file in this state now. `system`: the extension is on, so a file it gave to the
    /// system within the last day is left to it. When the user asked for the run, the pictures among those are sent
    /// here all the same (in one request, which the server stores once whoever sends it; the few that are larger go
    /// in chunks, see `BackupRun.send`); videos stay with the system, which has them in hand: sent from here in
    /// chunks while the system sends them too, they could arrive twice. A claim is always this app's own, from a
    /// run that was cut short.
    fileprivate static func wants(_ state: BackupLedger.State?, _ type: PHAssetResourceType, now: Int, asked: Bool, system: Bool) -> Bool {
        switch state {
        case nil, .needsApp?, .claimed?: return true
        case .done?, .absent?: return false
        case .failed(let count, let at, _)?: return asked || BackupPlan.due(count, at, now: now)
        case .job(let id, _, let at)?:
            return !system || id.isEmpty || now - at >= BackupPlan.retryFailedAfter || at > now || (asked && type == .photo)
        }
    }

    /// Goes through the library (only called with access to all photos): what a run has to upload, and the numbers
    /// for the page. No file is touched: which files a photo has is told from its kind.
    /// `fresh`: some of it was never tried before.
    fileprivate static func look(_ settings: BackupSettings, _ ledger: BackupLedger, asked: Bool, system: Bool)
        -> (items: [Item], counts: Counts, fresh: Bool) {
        let now = BackupPlan.now
        var items: [Item] = []
        var counts = Counts()
        var fresh = false
        BackupPlan.assets(videos: settings.includeVideos).enumerateObjects { asset, _, _ in
            let id = asset.localIdentifier
            var settled = true, failed = false, untried = false
            var files: [(key: String, type: PHAssetResourceType)] = []
            for type in BackupPlan.types(of: asset, videos: settings.includeVideos) {
                let key = BackupPlan.key(id, type)
                let state = ledger[key]
                if state == .done || state == .absent { continue }
                settled = false
                if case .failed? = state { failed = true }
                if wants(state, type, now: now, asked: asked, system: system) {
                    files.append((key, type))
                    if state == nil { untried = true }
                }
            }
            if settled { counts.done += 1; return }
            guard BackupPlan.isNew(asset, since: settings.since) else { return }
            if failed { counts.failed += 1 } else { counts.waiting += 1 }
            if !files.isEmpty { items.append(Item(asset: id, files: files)) }
            if untried { fresh = true }
        }
        return (items, counts, fresh)
    }

    /// Counts again for the page (off the main thread; nothing while a run is under way, which counts at its end).
    /// `runIfNew`: a run starts when photos wait that no run has tried yet.
    @MainActor
    func refreshCounts(runIfNew: Bool = false) {
        guard access == .authorized, loaded, settings.account != nil, !running else { return }
        let settings = self.settings, epoch = currentEpoch, system = background
        Task.detached(priority: .utility) { [self] in
            guard let ledger = try? BackupStore.ledger() else { return }
            let found = Backup.look(settings, ledger, asked: false, system: system)
            await MainActor.run {
                guard epoch == currentEpoch, !running else { return }
                counts = found.counts
                if runIfNew, found.fresh { run(asked: false) }
            }
        }
    }
}

/// One run of the backup while the app is open: makes sure the upload folder is there, lists it once, then exports,
/// compares and uploads each waiting file. Files are claimed in the ledger while they are worked on (the extension
/// leaves them alone), and what became of them is written down for many files at a time.
private final class BackupRun: @unchecked Sendable {
    struct Outcome {
        /// What the page says about this run; nil: nothing to say (switched off, signed out).
        var text: String?
        var wifi = false
        var counts: Backup.Counts?
    }

    /// Why a run ends early, with what to tell.
    private enum Stop: Error {
        case wifi
        case ended(String)
    }

    let asked: Bool
    let epoch: Int
    private let backup: Backup
    private var settings: BackupSettings
    /// iOS uploads too (the extension is switched on): files it has in hand are left to it (`Backup.wants`).
    private var system: Bool
    private let api = API.shared
    private let fm = FileManager.default
    /// Files go up in one request each (servers that take them so) when they are at most `oneRequest` bytes.
    private var oneRequest: Bool
    private var folder: Int64 = 0
    /// The upload folder's files by name, as listed once and then kept up while uploading.
    private var listing: [String: (size: Int64, sha256: String?)] = [:]
    private var folderLooks = 0
    private var uploaded = 0
    private var failedNow = 0
    private var failedInARow = 0
    private var unfetchedInARow = 0
    private var lastProblem = ""

    /// So many failures one after the other are hardly the photos' fault: the run stops and continues later.
    private static let maxFailedInARow = 20
    /// Originals iCloud did not hand out, one after the other: the run stops, the rest is tried later.
    private static let maxUnfetchedInARow = 3
    /// Files claimed and written down together.
    private static let batch = 20

    init(_ backup: Backup, _ settings: BackupSettings, user: User?, asked: Bool, epoch: Int, system: Bool) {
        self.backup = backup
        self.settings = settings
        self.asked = asked
        self.epoch = epoch
        self.system = system
        oneRequest = settings.uploadFile && settings.oneRequest > 0
    }

    func go() async -> Outcome {
        guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
            // Access was taken away, or narrowed to some photos, in the Settings app.
            return Outcome(text: String(localized: "Cloudy needs access to all photos to back them up."))
        }
        // Asked of iOS itself: what the page knows may not be there yet right after the app was started.
        if #available(iOS 27, *) { system = PHPhotoLibrary.shared().uploadJobExtensionEnabled }
        var stopped: String?
        var wifi = false
        do {
            clearTemp()
            let items = Backup.look(settings, try BackupStore.ledger(), asked: asked, system: system).items
            // Nothing waits and the folder is known: the server is not asked anything (the folder's listing can be long).
            if !items.isEmpty || settings.folderId == nil {
                if settings.wifiOnly, await Connection.shared.isMetered() { throw Stop.wifi }
                try await onWifi {
                    try await self.findFolder()
                    var index = 0
                    for start in stride(from: 0, to: items.count, by: BackupRun.batch) {
                        try await self.upload(Array(items[start..<min(start + BackupRun.batch, items.count)]), index: &index, total: items.count)
                    }
                }
            }
        } catch is CancellationError {
            return Outcome() // switched off, or everything was removed
        } catch let e as APIError where e.status == 401 {
            return Outcome() // signed out by the server: everything stays as it is
        } catch Stop.wifi {
            wifi = true
        } catch Stop.ended(let why) {
            stopped = why
        } catch is BackupStore.Failure {
            stopped = String(localized: "Photo backup can't read its list of uploaded photos right now.")
        } catch let e as APIError where e.status >= 400 && !e.said && e.status != 413 {
            // Something else answered in the server's place (away from its network, a Wi-Fi sign-in page).
            stopped = String(localized: "Can't reach the server")
        } catch {
            stopped = errorText(error)
        }
        clearTemp()
        // Switched off while a request or an export was under way: those end with errors of their own.
        if Task.isCancelled { return Outcome() }
        let counts = (try? BackupStore.ledger()).map { Backup.look(settings, $0, asked: false, system: system).counts }
        let sent = uploaded == 0 ? String(localized: "Nothing new to upload")
            : uploaded == 1 ? String(localized: "Uploaded 1 new item") : String(localized: "Uploaded \(uploaded) new items")
        var text: String
        if wifi {
            text = String(localized: "Waiting for Wi-Fi")
        } else if let stopped {
            text = uploaded == 0 ? String(localized: "Failed: \(stopped)") : String(localized: "\(sent), then it stopped: \(stopped)")
        } else if failedNow > 0 {
            text = String(localized: "\(sent). \(failedNow) could not be uploaded (\(lastProblem)) and will be tried again later.")
        } else {
            text = sent
        }
        if text.count > 300 { text = String(text.prefix(300)) + "…" }
        // The server takes files again: the extension need not hold back any longer.
        if uploaded > 0 { BackupStore.setPause(nil) }
        return Outcome(text: text, wifi: wifi, counts: counts)
    }

    /// Runs `work`, and with "Only on Wi-Fi" stops it (`Stop.wifi`) as soon as the connection becomes mobile data, a
    /// hotspot or Low Data Mode: a video can take many minutes, and its chunks are plain requests that would go on.
    private func onWifi(_ work: @escaping @Sendable () async throws -> Void) async throws {
        guard settings.wifiOnly else { return try await work() }
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask(operation: work)
            group.addTask {
                while true {
                    try await Task.sleep(for: .seconds(5))
                    if await Connection.shared.isMetered() { throw Stop.wifi }
                }
            }
            // The first to end: the work (done, or failed with its own error), or the watch with `Stop.wifi`.
            // Leaving the group stops the other and waits for it (the work gives back its claims).
            defer { group.cancelAll() }
            _ = try await group.next()
        }
    }

    // MARK: the folder

    /// The upload folder: the one last used if it is still there and can be written to, else the folder of that name
    /// in the top folder, else a new one (also when the user deleted it). Lists it.
    private func findFolder() async throws {
        folderLooks += 1
        var root = await MainActor.run { Session.shared.rootId }
        if root == 0 {
            await Session.shared.refresh()
            root = await MainActor.run { Session.shared.rootId }
            guard root != 0 else { throw Stop.ended(String(localized: "Can't reach the server")) }
        }
        var found: NodeListing?
        if let id = settings.folderId {
            do {
                let listing = try await api.node(id)
                if listing.node.isDir, listing.canEdit { found = listing }
            } catch let e as APIError where (e.status == 404 || e.status == 403) && e.said {
                // Deleted, or no longer shared with this account (the server itself says so).
            }
        }
        if found == nil {
            let top = try await api.node(root)
            if let there = top.children?.first(where: { $0.isDir && $0.name == settings.folderName }) {
                found = try await api.node(there.id)
            } else {
                found = NodeListing(node: try await api.mkdir(root, settings.folderName), perm: "owner", breadcrumb: [], children: [])
            }
        }
        guard let found else { return }
        folder = found.node.id
        listing = [:]
        for child in found.children ?? [] where !child.isDir {
            listing[child.name.precomposedStringWithCanonicalMapping] = (child.bytes, child.sha256)
        }
        // The top folder itself keeps the name the app shows for it.
        let name = folder == root ? settings.folderName : found.node.name
        if settings.folderId != folder || settings.folderName != name {
            settings.folderId = folder
            settings.folderName = name
            await backup.found(folder: folder, name: name, self)
        }
    }

    // MARK: the files

    private func upload(_ items: [Backup.Item], index: inout Int, total: Int) async throws {
        let now = BackupPlan.now
        // Claimed in one write. What the extension settled meanwhile is left out; what stood there before is kept,
        // to be put back when the run stops before a file's turn.
        var before: [String: BackupLedger.State] = [:]
        var open = Set<String>()
        let asked = self.asked, system = self.system
        try backup.note(self) { ledger in
            for item in items {
                for file in item.files {
                    // As the ledger says now, not when the run began: iOS may have taken the file in hand since.
                    let state = ledger[file.key]
                    guard Backup.wants(state, file.type, now: now, asked: asked, system: system) else { continue }
                    before[file.key] = state
                    ledger.set(file.key, .claimed(at: now))
                    open.insert(file.key)
                }
            }
        }
        // The claims are made again every few minutes while this lot is worked on (one long video can take more
        // than the hour a claim lasts), so the extension goes on leaving the files alone. Only what is still
        // claimed: what was settled or given back meanwhile stays as it is.
        let mine = Array(open)
        let renewal = Task.detached(priority: .utility) { [backup, self] in
            while true {
                try await Task.sleep(for: .seconds(BackupPlan.claimLasts / 6))
                _ = try backup.note(self) { ledger in
                    let again = BackupPlan.now
                    for key in mine { if case .claimed? = ledger[key] { ledger.set(key, .claimed(at: again)) } }
                }
            }
        }
        defer { renewal.cancel() }
        var results: [String: BackupLedger.State] = [:]
        var written = Date()
        /// Writes down what is settled; `release`: also gives back the claims on what is not.
        func write(release: Bool) throws {
            guard !results.isEmpty || (release && !open.isEmpty) else { return }
            let settled = results
            try backup.note(self) { ledger in
                for (key, state) in settled { ledger.set(key, state) }
                open.subtract(settled.keys)
                guard release else { return }
                for key in open { if case .claimed? = ledger[key] { ledger.set(key, before[key]) } }
            }
            results = [:]
            written = Date()
        }
        do {
            let assets = PHAsset.fetchAssets(withLocalIdentifiers: items.map(\.asset), options: nil)
            var byId: [String: PHAsset] = [:]
            assets.enumerateObjects { asset, _, _ in byId[asset.localIdentifier] = asset }
            for item in items {
                try Task.checkCancellation()
                if settings.wifiOnly, await Connection.shared.isMetered() { throw Stop.wifi }
                index += 1
                await backup.show(Backup.Progress(index: index, total: total), self)
                #if DEBUG
                // Simulator testing: `CLOUDY_BACKUP_SLOW=<seconds>` waits that long before each photo.
                if let s = ProcessInfo.processInfo.environment["CLOUDY_BACKUP_SLOW"].flatMap(Double.init) { try await Task.sleep(for: .seconds(s)) }
                #endif
                // Deleted from the library since the run began: its lines go.
                guard let asset = byId[item.asset] else { continue }
                let resources = PHAssetResource.assetResources(for: asset)
                var new = false
                for file in item.files where open.contains(file.key) {
                    guard let resource = resources.first(where: { $0.type == file.type }) else {
                        // A Live Photo without its video has nothing to upload. A photo without its picture is
                        // looked at again (it may still be on its way: just taken, or coming from iCloud).
                        let state = BackupPlan.missing(file.type, of: asset, was: before[file.key], now: BackupPlan.now)
                        if let state { results[file.key] = state }
                        if case .failed? = state {
                            lastProblem = String(localized: "The original is not on this iPhone")
                            failedNow += 1
                        }
                        continue
                    }
                    let names = BackupPlan.names(original: BackupRun.fileName(resource), type: resource.type, asset: item.asset)
                    do {
                        if try await store(resource, names) { new = true }
                        results[file.key] = .done
                        failedInARow = 0
                        unfetchedInARow = 0
                    } catch {
                        // The file's own problem: noted, and the rest goes on. Anything else ends the run (and so
                        // does whatever a request or an export says when the run is stopped under it).
                        guard BackupRun.ownProblem(error), !Task.isCancelled else { throw error }
                        var count = 1
                        if case .failed(let earlier, _, _)? = before[file.key] { count = earlier + 1 }
                        let reason = BackupRun.unfetched(error)
                            ? String(localized: "The original is in iCloud and could not be fetched") : errorText(error)
                        results[file.key] = .failed(count: count, at: BackupPlan.now, reason: String(reason.prefix(200)))
                        lastProblem = "\(names.name): \(reason)"
                        failedNow += 1
                        failedInARow += 1
                        if failedInARow >= BackupRun.maxFailedInARow { throw Stop.ended(lastProblem) }
                        // One original that iCloud does not hand out must not hold up the photos after it; several
                        // in a row say iCloud can't be reached at all right now.
                        if BackupRun.unfetched(error) {
                            unfetchedInARow += 1
                            if unfetchedInARow >= BackupRun.maxUnfetchedInARow { throw Stop.ended(reason) }
                        }
                    }
                }
                if new { uploaded += 1 }
                // A video can take minutes: what is done is written down now and then, not only with the whole lot.
                if Date().timeIntervalSince(written) > 10 { try write(release: false) }
            }
            try write(release: true)
        } catch {
            try? write(release: true)
            throw error
        }
    }

    /// The name the Photos library has for a file ("IMG_0001.HEIC").
    private static func fileName(_ resource: PHAssetResource) -> String? {
        if #available(iOS 27, *) { return resource.filename }
        return resource.originalFilename
    }

    /// Whether `error` is about this one file (unreadable, refused by the server) and not about the connection, the
    /// sign-in or the server as a whole.
    private static func ownProblem(_ error: Error) -> Bool {
        if error is CancellationError || error is URLError || error is Stop || error is BackupStore.Failure { return false }
        if let e = error as? APIError {
            // 401 signed out, 408 and 429 "later", 507 no room, 5xx the server: not the file's. Nor is an answer that
            // is not the Cloudy server's own (a Wi-Fi sign-in page, a proxy's error page): the server was not reached.
            if e.status == 0 { return true }
            return e.said && (400..<500).contains(e.status) && ![401, 408, 429].contains(e.status)
        }
        return true
    }

    /// The original is in iCloud and can't be fetched now.
    private static func unfetched(_ error: Error) -> Bool {
        guard let e = error as? PHPhotosError else { return false }
        return e.code == .networkError || e.code == .networkAccessRequired
    }

    /// Brings one file to the server; true when it was stored, false when the folder already held it (under its
    /// name or its second name, with the same content).
    private func store(_ resource: PHAssetResource, _ names: (name: String, alt: String)) async throws -> Bool {
        let dir = fm.temporaryDirectory.appendingPathComponent(BackupRun.tempPrefix + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }
        let file = dir.appendingPathComponent("file", isDirectory: false)
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true // originals kept in iCloud are fetched
        try await PHAssetResourceManager.default().writeData(for: resource, toFile: file, options: options)
        let (size, sha256) = try BackupRun.measure(file)
        while true {
            try Task.checkCancellation()
            if has(names.name, size, sha256) || has(names.alt, size, sha256) { return false }
            let known = folder
            do {
                return try await send(file, names, size: size, sha256: sha256)
            } catch let e as APIError where (e.status == 404 || e.status == 409) && folderLooks < 4 {
                // The folder is gone (deleted while the run was under way): found or made again, a few times per run.
                try await findFolder()
                if folder != known { continue }
                // The folder is there: a 404 to a one-request upload then says the server (or a proxy before it)
                // has no such route. In chunks from here on.
                guard e.status == 404, oneRequest else { throw e }
                oneRequest = false
            }
        }
    }

    /// A file of that name with the same content. Only a server that tells no hashes at all (before 1.16, long
    /// before it took a file in one request) is taken at the size; a newer one that has no hash for a file yet is
    /// sent the file, and says itself whether it has it.
    private func has(_ name: String, _ size: Int64, _ sha256: String) -> Bool {
        guard let there = listing[name], there.size == size else { return false }
        if let hash = there.sha256 { return hash == sha256 }
        return !settings.uploadFile
    }

    private func send(_ file: URL, _ names: (name: String, alt: String), size: Int64, sha256: String) async throws -> Bool {
        if oneRequest, size <= settings.oneRequest, let token = api.token,
           let request = BackupPlan.destination(server: api.server, token: token, folder: folder, name: names.name, alt: names.alt,
                                                wifiOnly: settings.wifiOnly) {
            // The server picks the name: the photo's own, its second name, or a numbered one; or it has the file.
            let answer = try await api.sendFile(request, file: file)
            let node: FileNode = try api.decode(answer.data)
            listing[node.name.precomposedStringWithCanonicalMapping] = (size, sha256)
            return answer.status == 201
        }
        // In chunks. Another photo has the name: under the second name ("keep both" numbers that one if it is taken too).
        let name = listing[names.name] == nil ? names.name : names.alt
        let id = try await api.upload(folder, name: name, file: file, keepBoth: true) { _, _ in }
        listing[name] = (size, sha256)
        // Stored under another name than asked for: a file of that name arrived while this one was on its way. If
        // that is this very file (iOS sent it in the background at the same moment), the copy just made goes to
        // the trash, so the folder has it once.
        if let id, settings.uploadFile, let stored = try? await api.node(id).node, !stored.isDir,
           stored.name.precomposedStringWithCanonicalMapping != name,
           let now = try? await api.node(folder).children {
            listing[stored.name.precomposedStringWithCanonicalMapping] = (size, sha256)
            let twin = now.contains { $0.id != id && !$0.isDir && $0.bytes == size && $0.sha256 == sha256
                && [names.name, names.alt].contains($0.name.precomposedStringWithCanonicalMapping) }
            if twin, (try? await api.delete(id)) != nil {
                listing[stored.name.precomposedStringWithCanonicalMapping] = nil
                return false
            }
        }
        return true
    }

    /// Size and SHA-256 of a file, read a megabyte at a time.
    private static func measure(_ file: URL) throws -> (Int64, String) {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        var size: Int64 = 0
        while true {
            let piece = try autoreleasepool { try handle.read(upToCount: 1 << 20) } ?? Data()
            if piece.isEmpty { break }
            hash.update(data: piece)
            size += Int64(piece.count)
        }
        return (size, hash.finalize().map { String(format: "%02x", $0) }.joined())
    }

    private static let tempPrefix = "backup-"

    /// Exports a stopped run left behind.
    private func clearTemp() {
        for name in (try? fm.contentsOfDirectory(atPath: fm.temporaryDirectory.path)) ?? [] where name.hasPrefix(BackupRun.tempPrefix) {
            try? fm.removeItem(at: fm.temporaryDirectory.appendingPathComponent(name))
        }
    }
}
