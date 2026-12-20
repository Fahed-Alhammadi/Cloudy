import Foundation
import Observation
import UIKit

/// Uploads in progress, shown at the top of the folder they go to. Each one asks iOS for background
/// time so a short upload finishes after the user leaves the app.
///
/// Small files that wait together go to the server in one request (`POST /api/uploads/batch`, server 2.3+) instead of
/// two each; large files, and every file on older servers, keep the resumable one-by-one upload.
@Observable
final class Uploads {
    static let shared = Uploads()

    struct Job: Identifiable {
        let id = UUID()
        let name: String
        let parentId: Int64
        /// The file's size on this iPhone (known before anything is sent).
        var size: Int64 = 0
        var sent: Int64 = 0
        var total: Int64 = 0
        var error: String?
        /// Waiting for its turn (at most `limit` requests run at once).
        var waiting = true
        /// A failed upload whose copy is still here: "Try Again" sends it again.
        var canRetry = false
        var fraction: Double { total > 0 ? Double(sent) / Double(total) : 0 }
    }

    private(set) var jobs: [Job] = []
    /// Counts up each time the last running upload finished well (the app answers with a haptic: one per batch, not per file).
    private(set) var finished = 0
    private var quiet: Task<Void, Never>?
    /// At most this many requests run at once (a batch of small files counts as one); the others wait their turn in the
    /// list. Every picked item used to start at once: 150 photos were 150 uploads, each holding a chunk of up to 8 MiB in
    /// memory and sharing the connection until requests timed out.
    private static let limit = 2
    private var running = 0

    /// A file waiting for its turn or being sent. `single`: never in a batch (its batch failed as a whole).
    private struct Item {
        let id: UUID
        let file: URL
        let name: String
        let parentId: Int64
        let size: Int64
        let deleteAfter: Bool
        var bg: BackgroundTask
        var single = false
    }

    /// One request on its way: a single upload, or a batch of several files.
    private final class Run {
        let items: [Item]
        var task: Task<Void, Never>?
        /// Files of a batch the user dismissed while it ran.
        var dismissed = Set<UUID>()
        /// Whether the whole body went out: then dismissing a file no longer stops it reaching the server (like the last
        /// chunk of a single upload).
        let control = API.BatchControl()
        /// The progress last shown on the batch's rows.
        var shown = 0.0
        /// The sign-in it was started under (`Uploads.generation`): a run from before a sign-out changes nothing.
        let generation: Int
        init(_ items: [Item], generation: Int) { self.items = items; self.generation = generation }
    }

    private var queue: [Item] = []
    private var runs: [UUID: Run] = [:]
    /// Failed uploads, kept with their copy until they are tried again or dismissed (More → Transfers).
    private var failed: [UUID: Item] = [:]
    private var pumpSoon: Task<Void, Never>?
    /// Goes up at each sign-out; runs started before it are stale.
    private var generation = 0

    private func stale(_ run: Run) -> Bool { run.generation != generation }

    /// Counts a batch as finished once nothing has been uploading for a moment: the photos of one pick start one
    /// after the other (each after its export), so "no upload running" alone can be true between two of them.
    @MainActor
    private func batchMayBeDone() {
        quiet?.cancel()
        quiet = Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled, !jobs.contains(where: { $0.error == nil }) { finished += 1 }
        }
    }

    func jobs(in folder: Int64) -> [Job] { jobs.filter { $0.parentId == folder } }

    /// Uploads `file` (a local copy this class may delete afterwards) into `parentId`.
    @MainActor
    func start(_ file: URL, name: String, parentId: Int64, deleteAfter: Bool = true) {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value ?? 0
        let job = Job(name: name, parentId: parentId, size: size)
        jobs.append(job)
        queue.append(Item(id: job.id, file: file, name: name, parentId: parentId, size: size, deleteAfter: deleteAfter,
                          bg: Self.backgroundTime()))
        pumpShortly()
    }

    private static func backgroundTime() -> BackgroundTask {
        let bg = BackgroundTask()
        bg.id = UIApplication.shared.beginBackgroundTask(withName: "upload") { bg.end() }
        return bg
    }

    @MainActor
    private func pumpShortly() {
        // A moment's wait lets the files of one pick or import, which arrive one after the other, travel together.
        guard pumpSoon == nil else { return }
        pumpSoon = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(150))
            pumpSoon = nil
            pump()
        }
    }

    /// Starts waiting files while fewer than `limit` requests run: the first waiting file on its own when it is large,
    /// else it and the other small waiting files (in order, up to the server's limits) as one batch.
    @MainActor
    private func pump() {
        while running < Self.limit, !queue.isEmpty {
            let first = queue.removeFirst()
            var group = [first]
            if !first.single, let lim = API.shared.batchLimits(Session.shared.user?.uploadBatch), first.size <= lim.bytes {
                var bytes = first.size
                var i = 0
                while i < queue.count, group.count < lim.files {
                    let next = queue[i]
                    if !next.single, bytes + next.size <= lim.bytes {
                        group.append(queue.remove(at: i))
                        bytes += next.size
                    } else {
                        i += 1
                    }
                }
            }
            running += 1
            let ids = Set(group.map(\.id))
            for i in jobs.indices where ids.contains(jobs[i].id) { jobs[i].waiting = false }
            if group.count > 1 { sendBatch(group) } else { sendSingle(first) }
        }
    }

    @MainActor
    private func sendSingle(_ item: Item) {
        let run = Run([item], generation: generation)
        runs[item.id] = run
        run.task = Task {
            do {
                // keepBoth: a file that already has this name stays; the upload used to replace it without a question.
                let node = try await API.shared.uploadNode(item.parentId, name: item.name, file: item.file, keepBoth: true) { sent, total in
                    DispatchQueue.main.async { self.update(item.id) { $0.sent = sent; $0.total = total } }
                }
                if !stale(run) { stored([(item, node)]) }
                done(item)
            } catch is CancellationError {
                jobs.removeAll { $0.id == item.id } // cancelled by the user
                done(item)
            } catch let e as URLError where e.code == .cancelled {
                jobs.removeAll { $0.id == item.id }
                done(item)
            } catch {
                if stale(run) { done(item) } else { fail(item, error) }
            }
            ended(run)
        }
    }

    @MainActor
    private func sendBatch(_ items: [Item]) {
        let run = Run(items, generation: generation)
        for item in items { runs[item.id] = run }
        run.task = Task {
            let files = items.map { API.BatchFile(parentId: $0.parentId, name: $0.name, file: $0.file) }
            do {
                let ids = Set(items.map(\.id))
                let results = try await API.shared.uploadBatch(files, keepBoth: true, control: run.control) { sent, total in
                    DispatchQueue.main.async {
                        // The batch's progress is each of its files' progress: in steps of 2 % (up to 500 rows redraw).
                        let fraction = total > 0 ? Double(sent) / Double(total) : 1
                        guard fraction - run.shown >= 0.02 || sent >= total else { return }
                        run.shown = fraction
                        for i in self.jobs.indices where ids.contains(self.jobs[i].id) {
                            self.jobs[i].sent = sent
                            self.jobs[i].total = total
                        }
                    }
                }
                if stale(run) { items.forEach(done); ended(run); return }
                var ok: [(Item, UploadedNode?)] = []
                var again: [Item] = []
                for (item, result) in zip(items, results) {
                    switch result {
                    case .stored(let node): ok.append((item, node))
                    case .failed(let e):
                        if !run.dismissed.contains(item.id) { fail(item, e); continue }
                    case .resend:
                        // The answer was lost and this file isn't on the server: it goes again, on its own.
                        if !run.dismissed.contains(item.id) { again.append(item); continue }
                    }
                    done(item)
                }
                requeue(again, single: true)
                stored(ok)
            } catch {
                if stale(run) { items.forEach(done); ended(run); return }
                let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled
                let api = error as? APIError
                if cancelled {
                    // Dismissed by the user: the dismissed files go, the others wait again for their turn.
                    requeue(items.filter { !run.dismissed.contains($0.id) }, single: false)
                } else if let api, [401, 403, 507].contains(api.status) {
                    // The same for every file of it (signed out, no right to the folder, server full): show it on each.
                    for item in items where !run.dismissed.contains(item.id) { fail(item, api) }
                } else {
                    // Network error, server error, older server (404), refused as a whole: send them one by one,
                    // so nothing is lost.
                    requeue(items.filter { !run.dismissed.contains($0.id) }, single: true)
                }
                for item in items where run.dismissed.contains(item.id) { done(item) }
            }
            ended(run)
        }
    }

    /// Files that reached the server (with their new id when the answer named it): gone from the list, noted in
    /// Transfers, their folders reload.
    @MainActor
    private func stored(_ items: [(Item, UploadedNode?)]) {
        guard !items.isEmpty else { return }
        let ids = Set(items.map(\.0.id))
        jobs.removeAll { ids.contains($0.id) }
        // The name it was stored under: "name (2).ext" when the folder had one already.
        for (item, node) in items { Transfers.shared.uploaded(name: node?.name ?? item.name, bytes: item.size, nodeId: node?.id) }
        batchMayBeDone()
        NotificationCenter.default.post(name: .cloudyChange, object: ChangeEvent(folders: Array(Set(items.map(\.0.parentId)))))
    }

    /// An upload that failed: it stays in the list with the reason; its copy stays too, for "Try Again".
    @MainActor
    private func fail(_ item: Item, _ error: Error) {
        let canRetry = FileManager.default.fileExists(atPath: item.file.path)
        update(item.id) { $0.error = errorText(error); $0.waiting = false; $0.canRetry = canRetry }
        if canRetry { failed[item.id] = item } else { done(item) }
        item.bg.end()
    }

    /// Sends a failed upload again (More → Transfers), on its own and at the end of the queue.
    @MainActor
    func retry(_ id: UUID) {
        guard var item = failed.removeValue(forKey: id) else { return }
        guard FileManager.default.fileExists(atPath: item.file.path) else {
            update(id) { $0.canRetry = false }
            return
        }
        update(id) { $0.error = nil; $0.canRetry = false; $0.sent = 0; $0.total = 0; $0.waiting = true }
        item.bg = Self.backgroundTime()
        item.single = true
        queue.append(item)
        pumpShortly()
    }

    /// Signing out: every upload of the account ends now, with its copy. Running ones are cancelled (they must not go on
    /// with the next account's token) and whatever they answer later is ignored.
    @MainActor
    func signedOut() {
        generation += 1
        pumpSoon?.cancel()
        pumpSoon = nil
        var seen = Set<ObjectIdentifier>()
        for run in runs.values where seen.insert(ObjectIdentifier(run)).inserted { run.task?.cancel() }
        runs = [:]
        for item in queue { done(item) }
        queue = []
        for item in failed.values { done(item) }
        failed = [:]
        jobs = []
        quiet?.cancel()
    }

    /// Copies of files to upload live in tmp folders named "upload-…" (`FileCache.uploadCopyURL`). At launch none is
    /// in use: the ones a quit or crash left behind go.
    static func sweepCopies() {
        let fm = FileManager.default
        for name in (try? fm.contentsOfDirectory(atPath: fm.temporaryDirectory.path)) ?? [] where name.hasPrefix("upload-") {
            try? fm.removeItem(at: fm.temporaryDirectory.appendingPathComponent(name))
        }
    }

    /// Puts files back at the front of the queue, in their order, with their progress reset.
    @MainActor
    private func requeue(_ items: [Item], single: Bool) {
        for item in items { update(item.id) { $0.sent = 0; $0.total = 0; $0.waiting = true } }
        queue.insert(contentsOf: items.map { var i = $0; if single { i.single = true }; return i }, at: 0)
    }

    /// A file is over (stored, failed, or dismissed): its copy goes, its background time ends.
    @MainActor
    private func done(_ item: Item) {
        if item.deleteAfter {
            let dir = item.file.deletingLastPathComponent()
            // Its own "upload-…" folder goes with it.
            try? FileManager.default.removeItem(at: dir.lastPathComponent.hasPrefix("upload-") ? dir : item.file)
        }
        item.bg.end()
    }

    /// A request is over: its slot goes to the next waiting files.
    @MainActor
    private func ended(_ run: Run) {
        for item in run.items where runs[item.id] === run { runs[item.id] = nil }
        running -= 1
        pump()
    }

    /// Removes a failed upload from the list, or stops one that is waiting or running.
    @MainActor
    func dismiss(_ id: UUID) {
        if let i = queue.firstIndex(where: { $0.id == id }) {
            // Still waiting for its turn: it ends now.
            let item = queue.remove(at: i)
            jobs.removeAll { $0.id == id }
            done(item)
        } else if let run = runs[id] {
            if run.items.count == 1 {
                run.task?.cancel()
            } else {
                // One file of a batch: it leaves the list; the request stops (the others are sent again) unless it is
                // all on the server already.
                run.dismissed.insert(id)
                jobs.removeAll { $0.id == id }
                // Decided now, from the request itself (progress reports reach the main thread later).
                if !run.control.everythingSent { run.task?.cancel() }
            }
        } else {
            // A failed one: its kept copy goes too.
            if let item = failed.removeValue(forKey: id) { done(item) }
            jobs.removeAll { $0.id == id }
        }
    }

    private func update(_ id: UUID, _ change: (inout Job) -> Void) {
        if let i = jobs.firstIndex(where: { $0.id == id }) { change(&jobs[i]) }
    }
}

/// Background time for one upload; ended once, either when the upload is over or when iOS's time runs out.
private final class BackgroundTask: @unchecked Sendable {
    var id = UIBackgroundTaskIdentifier.invalid

    /// Called on the main thread (the expiration handler and the upload task both run there); iOS needs the
    /// expiration handler to end the task before it returns.
    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
