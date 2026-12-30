import Foundation
import Observation
import BackgroundTasks
import UIKit

/// Whether `error` says the server could not be reached at all: no connection, a reverse proxy answering 502, 503
/// or 504 while the server behind it is down, or something else answering in its place (the address of a server at
/// home, opened on another network: a page that is no answer of the server's, or a refusal without the server's own
/// `{error}`). Then, and only then, the app falls back to what it keeps offline.
func serverUnreachable(_ error: Error) -> Bool {
    if let e = error as? URLError { return e.code != .cancelled }
    if let e = error as? APIError { return (502...504).contains(e.status) || (e.status >= 200 && !e.said) }
    return error is DecodingError
}

/// "Available offline": keeps pinned files and folders on this iPhone (same model and rules as the Android app's
/// `data/Offline.kt`). Layout under Application Support/Offline (not Caches: the system must not purge it; left out of
/// iCloud and computer backups):
///   files/<nodeId>/<name>     downloaded content
///   dirs/<nodeId>.json        a folder's listing as last seen (for browsing without a connection)
///   state.json                pinned ids, the etag and details of each downloaded file, and whose account it is
///   tmp/<nodeId>/<name>       a new version on its way: it replaces the copy in files/ only once it is complete
/// Disk and network work run off the main thread, one change at a time (`gate`); the getters only read the state in
/// memory. `pinned` is what screens watch: read and changed on the main thread only.
@Observable
final class Offline: @unchecked Sendable {
    static let shared = Offline()

    /// The pinned ids, for the screens: rows showing the "available offline" mark redraw when it changes.
    private(set) var pinned = Set<Int64>()
    /// Counted up (on the main thread) whenever what is kept on disk changed: the Settings row adds it up again.
    private(set) var changes = 0
    /// The file a sync is downloading right now, for More → Transfers (main thread; nil between files).
    private(set) var downloading: FileNode?
    /// Its request, for how far it got (read by Transfers while it shows; not watched).
    @ObservationIgnored private(set) var downloadingTask: URLSessionTask?

    /// Whose files these are: node ids mean nothing on another server or for another user.
    struct Account: Codable, Equatable {
        var server: String
        var user: String
    }

    private struct State {
        var pinned = Set<Int64>()
        /// The version (etag) of each downloaded file.
        var etags: [Int64: String] = [:]
        /// Each pinned item, and everything inside pinned folders, as last seen on the server.
        var nodes: [Int64: FileNode] = [:]
        var account: Account?
    }

    /// state.json: ids as text keys (JSON objects have no number keys).
    private struct Saved: Codable {
        var pinned: [Int64]?
        var etags: [String: String]?
        var nodes: [String: FileNode]?
        var account: Account?
    }

    /// What one `sync()` did. `failed`: the first refusal per pinned item (its id), other than "gone".
    struct SyncResult {
        var complete = true
        var failed: [Int64: Error] = [:]
    }

    /// One run's bookkeeping. `epoch`: the state's generation when the run began, see `clearAll`.
    private final class Run {
        let epoch: Int
        /// Started by itself (the app came to the front, the background task): nothing is downloaded on mobile data.
        let unmetered: Bool
        var result = SyncResult()
        var keep = Set<Int64>()
        var savedAt = Date()
        /// Pinned items the server called "not found", and whether anything at all was (see `confirmGone`).
        var gone = Set<Int64>()
        var sawGone = false
        init(epoch: Int, unmetered: Bool) { self.epoch = epoch; self.unmetered = unmetered }
    }

    private let root: URL
    private let api = API.shared
    private let fm = FileManager.default
    /// Guards `state`, `epoch`, `loaded`, `running` and `syncedAt`: short, never held across a wait.
    private let lock = NSLock()
    @ObservationIgnored private var state = State()
    /// Counted up when everything is removed: a run that began before it must not write its results afterwards.
    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var running: Task<SyncResult, Error>?
    @ObservationIgnored private var syncedAt = Date.distantPast
    /// One writer of state.json at a time, each with the state as it is at that moment.
    private let saveLock = NSLock()
    private let gate = Gate()
    // state.json grows with the pinned folders (thousands of files), so it is not read on the main thread while the
    // app starts. Until it is loaded nothing counts as offline; `ready()` waits for it.
    @ObservationIgnored private var loading: Task<Void, Never>!

    private init() {
        root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Offline", isDirectory: true)
        loading = Task.detached(priority: .userInitiated) { [self] in await load() }
    }

    private var stateFile: URL { root.appendingPathComponent("state.json", isDirectory: false) }
    private var filesDir: URL { root.appendingPathComponent("files", isDirectory: true) }
    private var dirsDir: URL { root.appendingPathComponent("dirs", isDirectory: true) }
    private var tmpDir: URL { root.appendingPathComponent("tmp", isDirectory: true) }
    private func listingFile(_ id: Int64) -> URL { dirsDir.appendingPathComponent("\(id).json", isDirectory: false) }
    private func copyDir(_ id: Int64) -> URL { filesDir.appendingPathComponent("\(id)", isDirectory: true) }

    // MARK: - State

    private func load() async {
        var data: Data?
        while true {
            data = try? Data(contentsOf: stateFile)
            if data != nil { break }
            if !fm.fileExists(atPath: stateFile.path) {
                // No list of what is kept: everything was removed (`clearAll`) and the app was closed before the
                // copies had gone, or nothing was ever written down. Copies without a list are nobody's.
                if lock.withLock({ epoch == 0 }) { try? fm.removeItem(at: root) }
                break
            }
            // There, but it can't be read: the iPhone has not been unlocked since it started. Waited for, never taken
            // as "nothing is kept" (the next save would then write an empty list over it).
            try? await Task.sleep(for: .seconds(2))
        }
        var read: Saved?
        if let data {
            read = Self.decode(data)
            if read == nil, lock.withLock({ epoch == 0 }) {
                // Not a list at all (never written like this: writes are whole). Kept aside to look at; the copies
                // no list knows are nobody's, as when there is no list.
                saveLock.withLock {
                    let aside = root.appendingPathComponent("state.damaged.json", isDirectory: false)
                    try? fm.removeItem(at: aside)
                    try? fm.moveItem(at: stateFile, to: aside)
                    for dir in [filesDir, dirsDir, tmpDir] { try? fm.removeItem(at: dir) }
                }
            }
        }
        let changed: Bool = lock.withLock {
            defer { loaded = true }
            // Everything was removed while the file was being read (a sign-out right at the start): it stays removed.
            guard let read, epoch == 0 else { return false }
            var s = State()
            s.pinned = Set(read.pinned ?? [])
            for (k, v) in read.etags ?? [:] { if let id = Int64(k) { s.etags[id] = v } }
            for (k, v) in read.nodes ?? [:] { if let id = Int64(k) { s.nodes[id] = v } }
            s.account = read.account
            // Something pinned in the first moment, before this read finished, keeps its pin.
            s.pinned.formUnion(state.pinned)
            s.nodes.merge(state.nodes) { _, new in new }
            if s.account == nil { s.account = state.account }
            state = s
            return true
        }
        if changed { publish() }
    }

    /// state.json as written. When the whole no longer decodes (one entry the app can't read any more, e.g. after a
    /// change to `FileNode`), every part that still does is kept: the pins and whose account it is above all, so one
    /// bad entry can't drop every pin (and the next save write an empty list over them). What is left out comes back
    /// with the next sync. Nil only when this is not a JSON object.
    private static func decode(_ data: Data) -> Saved? {
        if let whole = try? JSONDecoder().decode(Saved.self, from: data) { return whole }
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        func part<T: Decodable>(_ value: Any?, as: T.Type) -> T? {
            guard let value, JSONSerialization.isValidJSONObject([value]),
                  let d = try? JSONSerialization.data(withJSONObject: [value]) else { return nil }
            return (try? JSONDecoder().decode([T].self, from: d))?.first
        }
        var out = Saved()
        out.pinned = (obj["pinned"] as? [Any])?.compactMap { part($0, as: Int64.self) }
        out.account = part(obj["account"], as: Account.self)
        out.etags = (obj["etags"] as? [String: Any])?.compactMapValues { $0 as? String }
        out.nodes = (obj["nodes"] as? [String: Any])?.compactMapValues { part($0, as: FileNode.self) }
        return out
    }

    /// Returns once the saved state is in memory.
    func ready() async { await loading.value }

    /// Changes the state in one step: pinning and unpinning don't wait for a running download, and nothing is lost.
    private func update(_ change: (inout State) -> Void) {
        let moved: Bool = lock.withLock {
            let before = state.pinned
            change(&state)
            return before != state.pinned
        }
        if moved { publish() }
    }

    /// The same for a running `sync`: after everything was removed (`clearAll`) it must add nothing back.
    private func update(_ run: Run, _ change: (inout State) -> Void) throws {
        let moved: Bool? = lock.withLock {
            guard epoch == run.epoch else { return nil }
            let before = state.pinned
            change(&state)
            return before != state.pinned
        }
        guard let moved else { throw CancellationError() }
        if moved { publish() }
    }

    /// Brings `pinned` (what the screens watch) in line with the state, on the main thread.
    private func publish() {
        let show = {
            let now = self.lock.withLock { self.state.pinned }
            if self.pinned != now { self.pinned = now }
        }
        if Thread.isMainThread { show() } else { DispatchQueue.main.async(execute: show) }
    }

    private func touched() {
        DispatchQueue.main.async { self.changes += 1 }
    }

    private func isPinnedNow(_ id: Int64) -> Bool { lock.withLock { state.pinned.contains(id) } }

    private func makeRoot() {
        guard !fm.fileExists(atPath: root.path) else { return }
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)
        // Copies of files that are on the server anyway: not for iCloud or computer backups.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = root
        try? url.setResourceValues(values)
    }

    /// Written next to the file and moved into place: a stop in the middle of writing can't leave half a file (and
    /// no pins).
    private func save() {
        saveLock.withLock {
            let s = lock.withLock { state }
            // Nothing kept and nobody's (everything was removed): no list. A save asked for just before that must
            // not bring the folder back with what it saw then; it sees the state as it is now.
            if s.pinned.isEmpty, s.etags.isEmpty, s.account == nil {
                try? fm.removeItem(at: stateFile)
                return
            }
            var out = Saved(pinned: s.pinned.sorted(), etags: [:], nodes: [:], account: s.account)
            for (id, tag) in s.etags { out.etags?["\(id)"] = tag }
            for (id, node) in s.nodes { out.nodes?["\(id)"] = node }
            guard let data = try? JSONEncoder().encode(out) else { return }
            makeRoot()
            try? data.write(to: stateFile, options: .atomic)
        }
    }

    /// Disk work, one piece at a time and in the order asked for; never on the main thread.
    private func io<T>(_ work: () async throws -> T) async rethrows -> T {
        await ready()
        await gate.enter()
        do {
            let value = try await work()
            await gate.leave()
            return value
        } catch {
            await gate.leave()
            throw error
        }
    }

    // MARK: - What the screens ask

    func isPinned(_ id: Int64) -> Bool { pinned.contains(id) }

    /// The copy on this iPhone, when it is the version `node` describes. The check in memory comes first, so files
    /// that aren't offline never touch the disk.
    func localFile(_ node: FileNode) -> URL? {
        guard !node.isDir, let tag = lock.withLock({ state.etags[node.id] }), tag == (node.etag ?? "") else { return nil }
        let url = copyDir(node.id).appendingPathComponent(safeFileName(node.name), isDirectory: false)
        return fm.fileExists(atPath: url.path) ? url : nil
    }

    /// The copy on this iPhone whatever its version, for opening it while the server can't be reached. (Not looked up
    /// by the name in the state: a refresh that failed half-way has already noted the file's new name and version.)
    func savedCopy(_ id: Int64) -> URL? {
        guard lock.withLock({ state.etags[id] }) != nil else { return nil }
        let names = (try? fm.contentsOfDirectory(atPath: copyDir(id).path)) ?? []
        return names.first.map { copyDir(id).appendingPathComponent($0, isDirectory: false) }
    }

    /// A pinned item as last seen on the server (its row while the server can't be reached).
    func savedNode(_ id: Int64) -> FileNode? { lock.withLock { state.pinned.contains(id) ? state.nodes[id] : nil } }

    /// A saved text file's content, read off the main thread; `utf8` false: shown with a lossy decoding, as online.
    func savedText(_ id: Int64) async -> (text: String, utf8: Bool)? {
        await ready()
        guard let url = savedCopy(id), let data = try? Data(contentsOf: url) else { return nil }
        if let s = String(data: data, encoding: .utf8) { return (s, true) }
        return (String(data: data, encoding: .windowsCP1252) ?? String(decoding: data, as: UTF8.self), false)
    }

    /// The folder's listing as saved for browsing without a connection, if it was.
    func savedListing(_ id: Int64) async -> NodeListing? {
        await ready()
        return readListing(id)
    }

    /// When the saved listing was last written: the moment the folder was last seen on the server.
    func savedListingDate(_ id: Int64) async -> Date? {
        await ready()
        return (try? fm.attributesOfItem(atPath: listingFile(id).path))?[.modificationDate] as? Date
    }

    private func readListing(_ id: Int64) -> NodeListing? {
        (try? Data(contentsOf: listingFile(id))).flatMap { try? JSONDecoder().decode(NodeListing.self, from: $0) }
    }

    private func writeListing(_ listing: NodeListing) {
        guard let data = try? JSONEncoder().encode(listing) else { return }
        try? fm.createDirectory(at: dirsDir, withIntermediateDirectories: true)
        try? data.write(to: listingFile(listing.node.id), options: .atomic)
    }

    /// A folder loaded fine: when it is one of those kept for offline browsing, its saved listing follows.
    func loaded(_ listing: NodeListing) {
        let id = listing.node.id
        Task.detached(priority: .utility) { [self] in
            await ready()
            guard fm.fileExists(atPath: listingFile(id).path) else { return } // most folders: no waiting, no writing
            await io {
                // Looked at again now that it is this change's turn: unpinned meanwhile, it must not come back.
                if fm.fileExists(atPath: listingFile(id).path) { writeListing(listing) }
            }
        }
    }

    /// Adds up the copies on disk; walks the whole folder, so never called on the main thread.
    func usedBytes() async -> Int64 {
        await ready()
        var total: Int64 = 0
        guard let walk = fm.enumerator(at: filesDir, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) else { return 0 }
        while let url = walk.nextObject() as? URL {
            guard let v = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]), v.isRegularFile == true else { continue }
            total += Int64(v.fileSize ?? 0)
        }
        return total
    }

    // MARK: - Pinning

    /// Marks `node` at once (also while another download is running) and downloads it in the background, on any
    /// connection. The returned task fails with what stopped this item's download, if anything did.
    @MainActor @discardableResult
    func pin(_ node: FileNode) -> Task<Void, Error> {
        let account = Offline.current
        update {
            $0.pinned.insert(node.id)
            $0.nodes[node.id] = node
            if $0.account == nil { $0.account = account }
        }
        return Task.detached { [self] in
            await ready()
            save()
            // Only this item: pinning one file on mobile data must not fetch what changed in every other pinned folder.
            let result = try await BackgroundTime.hold("offline") { try await self.sync(only: node.id) }
            if let error = result.failed[node.id] { throw error }
        }
    }

    /// Removes the pin at once (a running download of it stops at its next file), then its copies.
    @MainActor
    func unpin(_ ids: Set<Int64>) {
        guard !ids.isDisjoint(with: pinned) else { return }
        update { $0.pinned.subtract(ids) }
        Task.detached { [self] in
            await ready()
            save()
            await io { tidy() }
        }
    }

    @MainActor
    func unpin(_ id: Int64) { unpin([id]) }

    // MARK: - Keeping copies current

    /// Downloads everything pinned that changed on the server (`only`: just that pinned item, and nothing is tidied
    /// up). Nothing happens while signed out, or while these copies belong to another account. `unmetered`: stops,
    /// with an error, when the connection is or becomes mobile data, a hotspot or Low Data Mode.
    @discardableResult
    func sync(only: Int64? = nil, unmetered: Bool = false) async throws -> SyncResult {
        try await io {
            let task = Task { try await self.walk(only: only, unmetered: unmetered) }
            lock.withLock { running = task }
            defer { lock.withLock { running = nil } }
            return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        }
    }

    private func walk(only: Int64?, unmetered: Bool) async throws -> SyncResult {
        let run = Run(epoch: lock.withLock { epoch }, unmetered: unmetered)
        let pins = lock.withLock { state.pinned }.sorted().filter { only == nil || $0 == only }
        guard !pins.isEmpty else { return run.result }
        var account = await MainActor.run { Offline.current }
        if account == nil, await MainActor.run(body: { Session.shared.isLoggedIn }) {
            // Signed in, but the account's details are still on their way.
            await Session.shared.refresh()
            account = await MainActor.run { Offline.current }
        }
        guard let account, lock.withLock({ state.account == nil || state.account == account }) else {
            run.result.complete = false
            return run.result
        }
        try update(run) { $0.account = account }
        do {
            for id in pins {
                try Task.checkCancellation()
                guard isPinnedNow(id) else { continue } // unpinned while the ones before it were fetched
                do {
                    try await visit(id, pin: id, run)
                } catch let e as APIError where e.status != 401 {
                    // Gone from the server (deleted, or no longer shared): its pin goes, its copy with the clean-up,
                    // once the server has shown that it is the one answering (`confirmGone`).
                    if Offline.gone(e) { run.gone.insert(id) } else { refused(id, e, run) }
                }
            }
            if run.sawGone || !run.gone.isEmpty { try await confirmGone(run, account) }
        } catch {
            save() // also when cancelled or the connection is lost
            touched()
            throw error
        }
        save()
        // Tidied up only after a run that saw everything pinned: not after one item's own run, and not when the pins
        // changed under it (a folder unpinned and something inside it pinned instead: its copies were not looked at).
        if run.result.complete, only == nil, lock.withLock({ state.pinned }).isSubset(of: pins) { cleanup(keep: run.keep) }
        touched()
        return run.result
    }

    /// "Not found" in the server's own words. A 404 from whatever else answers at the address is no such thing.
    private static func gone(_ e: APIError) -> Bool { e.status == 404 && e.said }

    /// Before a "not found" costs a pin or a copy, the server shows that it is the one these copies belong to: it
    /// answers for the signed-in account. A reverse proxy that says 404 for every address while the server behind it
    /// is being updated, or another device at the same address on another network, used to empty everything kept
    /// offline, exactly when it was needed.
    private func confirmGone(_ run: Run, _ account: Account) async throws {
        var proven = false
        do {
            proven = try await api.me().id == account.user
        } catch let e as APIError where e.status != 401 {
        } catch is DecodingError {
        }
        guard proven else { run.result.complete = false; return }
        let gone = run.gone
        if !gone.isEmpty { try update(run) { $0.pinned.subtract(gone) } }
    }

    /// The server refused something for a reason other than "gone" (a proxy's 502 while the server restarts, a 500):
    /// what is on the server is then not known, and nothing is removed from the device this time. Every copy that
    /// was not reached used to be deleted on Android, so one bad answer emptied a pinned folder.
    private func refused(_ pin: Int64, _ error: Error, _ run: Run) {
        run.result.complete = false
        if run.result.failed[pin] == nil { run.result.failed[pin] = error }
    }

    /// What has been downloaded is written down every few seconds (and when the run is cut short). Saved only at the
    /// very end, every file was downloaded again after a stop (the background task's time limit, the app closed).
    private func fetchedOne(_ run: Run) {
        if Date().timeIntervalSince(run.savedAt) > 5 {
            save()
            run.savedAt = Date()
            touched()
        }
    }

    /// `pin`: the pinned item this belongs to.
    private func visit(_ id: Int64, pin: Int64, _ run: Run) async throws {
        let listing = try await api.node(id)
        let n = listing.node
        run.keep.insert(n.id)
        try update(run) { $0.nodes[n.id] = n }
        if n.isDir {
            writeListing(listing)
            for c in listing.children ?? [] {
                try Task.checkCancellation()
                // Unpinned meanwhile: leave the rest of it (this run then removes nothing; the unpin tidies up).
                guard isPinnedNow(pin) else { run.result.complete = false; return }
                // One item at a time; a refusal skips only that item, so one bad file doesn't stop the files after it.
                do {
                    if c.isDir { try await visit(c.id, pin: pin, run) } else if try await fetchFile(c, run) { fetchedOne(run) }
                } catch let e as APIError where e.status != 401 {
                    // Deleted since the listing: its copy goes with the clean-up (after `confirmGone`).
                    if Offline.gone(e) { run.sawGone = true } else { refused(pin, e, run) }
                }
            }
        } else if try await fetchFile(n, run) {
            fetchedOne(run)
        }
    }

    /// Downloads `n` unless this version is already here; true when it was fetched.
    private func fetchFile(_ n: FileNode, _ run: Run) async throws -> Bool {
        run.keep.insert(n.id)
        try update(run) { $0.nodes[n.id] = n }
        if localFile(n) != nil { return false }
        // The new version goes to a side folder first: if the download fails (connection lost), the previous copy
        // stays and can still be opened offline.
        if run.unmetered, await Connection.shared.isMetered() { throw URLError(.dataNotAllowed) } // off the Wi-Fi since the run began
        let tmp = tmpDir.appendingPathComponent("\(n.id)", isDirectory: true)
        try? fm.removeItem(at: tmp)
        makeRoot()
        let file = tmp.appendingPathComponent(safeFileName(n.name), isDirectory: false)
        DispatchQueue.main.async { self.downloading = n; self.downloadingTask = nil }
        defer {
            DispatchQueue.main.async {
                if self.downloading?.id == n.id { self.downloading = nil; self.downloadingTask = nil }
            }
        }
        try await api.download(n.id, to: file) { task in
            DispatchQueue.main.async { if self.downloading?.id == n.id { self.downloadingTask = task } }
        }
        // Whatever answers 200 at the address (a Wi-Fi's sign-in page) is not the file unless it has its length: the
        // good copy stays.
        if let want = n.size, let got = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, Int64(got) != want {
            try? fm.removeItem(at: tmp)
            throw APIError(status: 502, message: String(localized: "Download failed (HTTP \(502))"))
        }
        // Everything was removed while it downloaded (sign-out): nothing is put back.
        guard lock.withLock({ epoch == run.epoch }) else { throw CancellationError() }
        try putInPlace(tmp, n.id)
        try update(run) { $0.etags[n.id] = n.etag ?? "" }
        return true
    }

    /// Puts the complete new version in `tmp` where the previous one is. The previous one used to be removed first,
    /// so a stop between the two steps left no copy at all; `replaceItemAt` swaps them in one step (APFS) and keeps
    /// the previous one when it fails.
    private func putInPlace(_ tmp: URL, _ id: Int64) throws {
        let dir = copyDir(id)
        try fm.createDirectory(at: filesDir, withIntermediateDirectories: true)
        if fm.fileExists(atPath: dir.path) {
            _ = try fm.replaceItemAt(dir, withItemAt: tmp, backupItemName: nil, options: [])
        } else {
            try fm.moveItem(at: tmp, to: dir)
        }
    }

    /// The text editor saved `data` as `saved` on the server: a file kept on this iPhone gets these bytes at once, so
    /// reopening it without a connection shows the edit (it used to show the version before it until the next sync).
    /// Files that are not kept offline are left alone.
    func savedEdit(_ saved: FileNode, _ data: Data) async {
        await ready()
        guard lock.withLock({ state.etags[saved.id] }) != nil else { return }
        await io {
            guard lock.withLock({ state.etags[saved.id] }) != nil else { return } // unpinned meanwhile
            let tmp = tmpDir.appendingPathComponent("edit-\(saved.id)", isDirectory: true)
            try? fm.removeItem(at: tmp)
            do {
                try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
                try data.write(to: tmp.appendingPathComponent(safeFileName(saved.name), isDirectory: false))
                try putInPlace(tmp, saved.id)
            } catch {
                try? fm.removeItem(at: tmp)
                return // the copy from before stays; the next sync fetches the new one
            }
            update {
                $0.etags[saved.id] = saved.etag ?? ""
                $0.nodes[saved.id] = saved
            }
            save()
            touched()
        }
    }

    /// After a complete run: deletes content no longer reachable from a pinned item (`keep`: everything the run saw).
    private func cleanup(keep: Set<Int64>) {
        try? fm.removeItem(at: tmpDir) // downloads that were interrupted
        remove(notIn: keep)
    }

    /// After an unpin: the same clean-up without asking the server, from the saved listings (what a pinned folder
    /// holds is what its listing, and its subfolders' listings, name). The space is free at once, also without a
    /// connection.
    private func tidy() {
        var keep = Set<Int64>()
        var queue = Array(lock.withLock { state.pinned })
        while let id = queue.popLast() {
            guard keep.insert(id).inserted else { continue }
            guard fm.fileExists(atPath: listingFile(id).path) else { continue } // a file, or a folder not fetched yet
            // A listing that can't be read: what it holds is not known, so nothing is removed this time.
            guard let listing = readListing(id) else { return }
            for c in listing.children ?? [] {
                if c.isDir { queue.append(c.id) } else { keep.insert(c.id) }
            }
        }
        remove(notIn: keep)
    }

    private func remove(notIn keep: Set<Int64>) {
        for name in (try? fm.contentsOfDirectory(atPath: filesDir.path)) ?? [] where Int64(name).map(keep.contains) != true {
            try? fm.removeItem(at: filesDir.appendingPathComponent(name))
        }
        for name in (try? fm.contentsOfDirectory(atPath: dirsDir.path)) ?? []
        where Int64((name as NSString).deletingPathExtension).map(keep.contains) != true {
            try? fm.removeItem(at: dirsDir.appendingPathComponent(name))
        }
        update { s in
            // Something pinned meanwhile keeps what was noted about it.
            let live = keep.union(s.pinned)
            s.etags = s.etags.filter { keep.contains($0.key) }
            s.nodes = s.nodes.filter { live.contains($0.key) }
        }
        save()
        touched()
    }

    /// When the app comes to the front (`force` false: at most every 15 minutes) and from the background task. Not on
    /// mobile data, a hotspot or in Low Data Mode: only pinning itself downloads on any connection. Returns false
    /// when it was cut short or the server could not be reached.
    @discardableResult
    func refresh(force: Bool = false) async -> Bool {
        await ready()
        guard await MainActor.run(body: { Session.shared.isLoggedIn }) else { return true } // signed out, or the Keychain can't be read yet
        guard !lock.withLock({ state.pinned.isEmpty }) else { return true }
        if !force, Date().timeIntervalSince(lock.withLock { syncedAt }) < Offline.interval { return true }
        if await Connection.shared.isMetered() { return true }
        do {
            _ = try await BackgroundTime.hold("offline") { try await self.sync(unmetered: true) }
            lock.withLock { syncedAt = Date() }
            return true
        } catch {
            return false
        }
    }

    /// Seconds between two refreshes started by coming to the front.
    private static var interval: TimeInterval {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["CLOUDY_OFFLINE_INTERVAL"].flatMap(TimeInterval.init) { return s }
        #endif
        return 15 * 60
    }

    // MARK: - Accounts

    /// The account signed in right now; nil while signed out, while the Keychain can't be read, and until the
    /// account's name is known.
    @MainActor
    private static var current: Account? {
        let s = Session.shared
        guard s.isLoggedIn, let user = s.user?.id, !user.isEmpty else { return nil }
        return Account(server: address(s.server), user: user)
    }

    private static func address(_ server: String) -> String { sameServer(server) }

    /// Called when an account signs in and whenever its details arrive: copies kept for another account (or another
    /// server: node ids are per server) go.
    func signedIn(server: String, user: String) {
        guard !user.isEmpty else { return }
        let now = Account(server: Offline.address(server), user: user)
        let check = { [self] in
            let other: Bool = lock.withLock {
                if let kept = state.account { return kept != now }
                // Nothing noted yet: these (if any) were pinned by this account a moment ago.
                if !state.pinned.isEmpty { state.account = now }
                return false
            }
            if other { clearAll() }
        }
        if lock.withLock({ loaded }) { check() } else { Task.detached { await self.ready(); check() } }
    }

    /// Removes every offline copy and listing ("Log out", another account signing in, the account deleted). What the
    /// screens see is empty at once; a running download is stopped.
    func clearAll() {
        lock.withLock {
            epoch += 1
            state = State()
            syncedAt = .distantPast
            running?.cancel()
        }
        // The list of what is kept goes at once (one small file; after a save that is under way). If the app is
        // closed before the copies have gone, the next start finds no list and removes what is left (`load`): they
        // used to come back with their pins.
        saveLock.withLock { try? fm.removeItem(at: stateFile) }
        publish()
        Task.detached { [self] in
            await BackgroundTime.hold("offline") {
                await io {
                    saveLock.withLock { try? fm.removeItem(at: root) }
                    // Something pinned by the next account in the meantime is written down again.
                    if !lock.withLock({ state.pinned.isEmpty }) { save() }
                }
            }
            touched()
        }
    }
}

/// A server's address for telling whether two are the same server: without the slash at the end, and with the scheme
/// and the host in small letters ("https://Cloud.example.com/" is "https://cloud.example.com").
func sameServer(_ address: String) -> String {
    let plain = address.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard var parts = URLComponents(string: plain), let host = parts.host else { return plain }
    parts.scheme = parts.scheme?.lowercased()
    parts.host = host.lowercased()
    return parts.string ?? plain
}

/// Whether two addresses are one server for the uploads that wait for it: however it was typed, also with its default
/// port written out, and also after a change from http to https.
func oneServer(_ a: String, _ b: String) -> Bool {
    func place(_ address: String) -> String {
        let plain = sameServer(address)
        guard var parts = URLComponents(string: plain), let scheme = parts.scheme, parts.host != nil else { return plain }
        if parts.port == (scheme == "http" ? 80 : 443) { parts.port = nil }
        return String((parts.string ?? plain).dropFirst(scheme.count))
    }
    return place(a) == place(b)
}

/// A little more running time from iOS when the app leaves the screen while some work is under way; ended once, when
/// the work is over or when iOS's time runs out (iOS needs the expiration handler to end it before it returns).
final class BackgroundTime: @unchecked Sendable {
    private var id = UIBackgroundTaskIdentifier.invalid

    @MainActor
    private func begin(_ name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [self] in end() }
    }

    @MainActor
    private func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }

    /// Runs `work` holding background time. The work itself is not stopped when the time runs out: iOS suspends the
    /// app, and what was under way fails or continues when the app is back.
    static func hold<T>(_ name: String, _ work: () async throws -> T) async rethrows -> T {
        let time = BackgroundTime()
        await time.begin(name)
        do {
            let value = try await work()
            await time.end()
            return value
        } catch {
            await time.end()
            throw error
        }
    }
}

/// Lets one piece of work in at a time, in the order they asked.
private actor Gate {
    private var busy = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func enter() async {
        if !busy { busy = true; return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func leave() {
        if waiting.isEmpty { busy = false } else { waiting.removeFirst().resume() }
    }
}

/// The background task that keeps offline copies current while the app is closed (`BGProcessingTask`; iOS chooses
/// when, typically while the iPhone charges). Its identifier is listed in Info.plist
/// (`BGTaskSchedulerPermittedIdentifiers`, with `UIBackgroundModes` = processing).
enum OfflineRefresh {
    static let identifier = "io.cloudy.app.offline"

    /// Once, before the app has finished launching.
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            guard let task = task as? BGProcessingTask else { return task.setTaskCompleted(success: false) }
            run(task)
        }
    }

    /// When the app goes to the background: asks for a run if something is pinned, withdraws the request if not.
    static func schedule() {
        Task.detached(priority: .utility) {
            await Offline.shared.ready()
            let wanted = await MainActor.run { Session.shared.isLoggedIn && !Offline.shared.pinned.isEmpty }
            guard wanted else {
                BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
                return
            }
            let request = BGProcessingTaskRequest(identifier: identifier)
            request.requiresNetworkConnectivity = true
            request.requiresExternalPower = false
            request.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
            do {
                try BGTaskScheduler.shared.submit(request)
            } catch {
                // The simulator has no background tasks, and Background App Refresh may be switched off: the copies
                // are then refreshed when the app is opened.
                #if DEBUG
                NSLog("CLOUDY offline: background task not scheduled: %@", "\(error)")
                #endif
            }
        }
    }

    private static func run(_ task: BGProcessingTask) {
        schedule() // the next one
        // iOS is answered once, by whichever comes first: the run's end, or the end of the time (a run still waiting
        // its turn behind another download can't be stopped, and iOS ends an app that does not answer).
        let answer = Answer(task)
        let work = Task {
            let ok = await Offline.shared.refresh(force: true)
            answer.give(ok && !Task.isCancelled)
        }
        // Out of time: the run stops at its next request and writes down what it has (see `walk`).
        task.expirationHandler = {
            work.cancel()
            answer.give(false)
        }
    }

    private final class Answer: @unchecked Sendable {
        private let task: BGTask
        private let lock = NSLock()
        private var given = false
        init(_ task: BGTask) { self.task = task }

        func give(_ ok: Bool) {
            let first: Bool = lock.withLock {
                defer { given = true }
                return !given
            }
            if first { task.setTaskCompleted(success: ok) }
        }
    }
}
