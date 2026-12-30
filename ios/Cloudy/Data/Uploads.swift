import Foundation
import Observation
import UIKit

/// Uploads in progress, shown at the top of the folder they go to. Each one asks iOS for background
/// time so a short upload finishes after the user leaves the app; what is left then goes on in `BackgroundUploads`.
///
/// Small files that wait together go to the server in one request (`POST /api/uploads/batch`, server 2.3+) instead of
/// two each; large files, and every file on older servers, keep the resumable one-by-one upload.
@Observable
final class Uploads {
    static let shared = Uploads()

    struct Job: Identifiable {
        var id = UUID()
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
        var bg: BackgroundTask
        var single = false
        /// It was under way before (the app ended, or the sign-in): the server's upload, and that it may be stored already.
        var started: UploadSession?
        var again = false
    }

    /// One request on its way: a single upload, or a batch of several files.
    private final class Run {
        let items: [Item]
        var task: Task<Void, Never>?
        /// Files the user dismissed while it ran.
        var dismissed = Set<UUID>()
        /// Whether the whole body went out: then dismissing a file no longer stops it reaching the server (like the last
        /// chunk of a single upload).
        let control = API.BatchControl()
        /// The progress last shown on the batch's rows.
        var shown = 0.0
        /// The sign-in it was started under (`Uploads.generation`): a run from before a sign-out changes nothing.
        let generation: Int
        /// Cancelled because iOS goes on with its files: they are not this run's any more.
        var handedOver = false
        /// Cancelled because the server ended the sign-in: its files wait for the next one.
        var kept = false
        init(_ items: [Item], generation: Int) { self.items = items; self.generation = generation }
    }

    private var queue: [Item] = []
    private var runs: [UUID: Run] = [:]
    /// Failed uploads, kept with their copy until they are tried again or dismissed (More → Transfers).
    private var failed: [UUID: Item] = [:]
    /// Files iOS sends by itself since the app left the screen (`BackgroundUploads`), and those it gave back meanwhile.
    private var handed: [UUID: Item] = [:]
    private var returned: [BackgroundUploads.Job] = []
    private var pumpSoon: Task<Void, Never>?
    /// Goes up at each sign-out; runs started before it are stale.
    private var generation = 0
    /// The last sign-out was the server's: what was not sent waits.
    private var waits = false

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

    /// The sign-in a file is picked under: it may have ended by the time the file is ready (a large copy, a photo from iCloud).
    struct Owner { let server: String, user: String, generation: Int }
    @MainActor var owner: Owner? { Session.shared.user.map { Owner(server: sameServer(Session.shared.server), user: $0.id, generation: generation) } }

    /// Uploads `file` (a local copy, which this class deletes afterwards) into `parentId`. `owner`: the sign-in it was
    /// picked under, when getting it ready took a while.
    @MainActor
    func start(_ file: URL, name: String, parentId: Int64, owner: Owner? = nil) {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value ?? 0
        if let owner, owner.generation != generation { return late(file, name: name, size: size, parentId: parentId, owner) }
        let job = Job(name: name, parentId: parentId, size: size)
        jobs.append(job)
        let file = keep(job, file)
        queue.append(Item(id: job.id, file: file, name: name, parentId: parentId, size: size, bg: Self.backgroundTime()))
        pumpShortly()
    }

    /// The sign-in ended before the file was ready: it waits like the others when the server ended it, and goes on at
    /// once when its owner is back already. After the user's own sign-out, or for another account, it goes.
    @MainActor
    private func late(_ file: URL, name: String, size: Int64, parentId: Int64, _ owner: Owner) {
        let now = self.owner
        if now == nil || oneServer(now!.server, owner.server) && now!.user == owner.user, waits {
            let job = BackgroundUploads.Job(parentId: parentId, name: name, size: size, photo: nil, server: owner.server,
                                            user: owner.user.isEmpty ? noOwner : owner.user)
            if BackgroundUploads.keep(job, file: file) != nil, now != nil { BackgroundUploads.shared.goOn(job) }
        }
        let folder = file.deletingLastPathComponent()
        try? FileManager.default.removeItem(at: folder.lastPathComponent.hasPrefix("upload-") ? folder : file)
    }

    /// From here on the file is not lost when the app ends (iOS ends a closed app when it likes, the user may swipe it
    /// away): the next start finds it and goes on.
    @MainActor
    private func keep(_ job: Job, _ file: URL) -> URL {
        let s = Session.shared
        guard let user = s.user?.id,
              let kept = BackgroundUploads.keep(.init(id: job.id, parentId: job.parentId, name: job.name, size: job.size, photo: nil,
                                                      server: sameServer(s.server), user: user), file: file) else { return file }
        let old = file.deletingLastPathComponent()
        if old.lastPathComponent.hasPrefix("upload-") { try? FileManager.default.removeItem(at: old) }
        return kept
    }

    /// A file "Share to Cloudy" was still sending when its sheet ended. The server may have it already, so it goes the way
    /// that is safe to send twice (`BackgroundUploads`), where the server offers it.
    @MainActor
    func takeOver(_ file: URL, name: String, size: Int64, parentId: Int64) {
        let s = Session.shared
        guard let user = s.user?.id else { return }
        let job = BackgroundUploads.Job(parentId: parentId, name: name, size: size, photo: nil, server: sameServer(s.server), user: user)
        guard BackgroundUploads.keep(job, file: file) != nil else { return start(file, name: name, parentId: parentId) }
        BackgroundUploads.shared.goOn(job)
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
            // Picked before the app was left, ready only now (a photo that came from iCloud first).
            if LeavingApp.gone { handOver() }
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
                let node = try await API.shared.uploadNode(item.parentId, name: item.name, file: item.file, keepBoth: true, started: item.started,
                                                           maybeThere: item.again, began: { BackgroundUploads.began(item.id, $0) }) { sent, total in
                    DispatchQueue.main.async { self.update(item.id) { $0.sent = sent; $0.total = total } }
                }
                if run.handedOver { takeBack([item]) } // it was through at the same moment
                if !stale(run) { stored([(item, node)]) } else if run.kept { dismiss(item.id) } // through at the last moment
                done(item)
            } catch where run.handedOver || run.kept {
                // iOS goes on with it, or it waits.
                if run.dismissed.contains(item.id) { jobs.removeAll { $0.id == item.id }; done(item) } else { item.bg.end() }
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

    /// The server had these files after all when iOS was given them: iOS need not send them.
    @MainActor
    private func takeBack(_ items: [Item]) {
        for item in items where handed.removeValue(forKey: item.id) != nil { BackgroundUploads.shared.cancel(item.id) }
    }

    @MainActor
    private func sendBatch(_ items: [Item]) {
        let run = Run(items, generation: generation)
        for item in items { runs[item.id] = run }
        run.task = Task {
            let files = items.map { API.BatchFile(parentId: $0.parentId, name: $0.name, file: $0.file) }
            do {
                let ids = Set(items.map(\.id))
                let results = try await API.shared.uploadBatch(files, control: run.control) { sent, total in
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
                if run.handedOver { takeBack(items) }
                if stale(run) {
                    for (item, result) in zip(items, results) {
                        if run.kept, !run.dismissed.contains(item.id) {
                            guard case .stored = result else { item.bg.end(); continue }
                            dismiss(item.id)
                        }
                        done(item)
                    }
                    ended(run)
                    return
                }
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
                if run.handedOver { ended(run); return } // iOS goes on with them
                if stale(run) {
                    for item in items { if run.kept, !run.dismissed.contains(item.id) { item.bg.end() } else { done(item) } }
                    ended(run)
                    return
                }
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
        var item = item
        if (error as? APIError)?.said == true { item.started = nil } // refused: another try begins anew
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

    // MARK: - Going on without the app

    /// Cloudy has been off the screen for a moment: what waits and what is being sent goes to iOS, each file as one
    /// request. A file too large for the way to this server stays, and continues when Cloudy is open.
    @MainActor
    func handOver() {
        let s = Session.shared
        guard let user = s.user?.id, let token = API.shared.token else { return }
        var seen = Set<ObjectIdentifier>()
        var going: [Item] = []
        for run in runs.values where seen.insert(ObjectIdentifier(run)).inserted {
            // All sent already, only the answer is missing: that comes in the time the app still has.
            if run.items.count > 1, run.control.everythingSent { continue }
            guard run.items.allSatisfy({ BackgroundUploads.takes(size: $0.size, server: s.server) }) else { continue }
            run.handedOver = true
            run.task?.cancel()
            going += run.items.filter { !run.dismissed.contains($0.id) }
        }
        going += queue.filter { BackgroundUploads.takes(size: $0.size, server: s.server) }
        let ids = Set(going.map(\.id))
        queue.removeAll { ids.contains($0.id) }
        for item in going {
            let job = BackgroundUploads.Job(id: item.id, parentId: item.parentId, name: item.name, size: item.size, photo: nil,
                                            server: sameServer(s.server), user: user)
            guard let request = BackupPlan.destination(server: s.server, token: token, folder: item.parentId, name: item.name,
                                                       alt: nil, wifiOnly: false),
                  BackgroundUploads.shared.add(job, file: item.file, request: request) else {
                queue.append(item)
                continue
            }
            if let started = item.started { API.shared.dropUpload(started.id) } // iOS sends the whole file
            let old = item.file.deletingLastPathComponent()
            if old.lastPathComponent.hasPrefix("upload-"), item.file != BackgroundUploads.file(item.id) { try? FileManager.default.removeItem(at: old) }
            handed[item.id] = Item(id: item.id, file: BackgroundUploads.file(item.id), name: item.name, parentId: item.parentId,
                                   size: item.size, bg: BackgroundTask(), single: true)
            update(item.id) { $0.waiting = false; $0.sent = 0; $0.total = item.size }
            item.bg.end()
        }
    }

    /// An upload iOS went on with while the app was closed: it is in the list again.
    @MainActor
    func adopt(_ job: BackgroundUploads.Job) {
        guard !has(job.id) else { return }
        var row = Job(id: job.id, name: job.name, parentId: job.parentId, size: job.size)
        row.total = job.size
        row.waiting = false
        jobs.append(row)
        handed[job.id] = Item(id: job.id, file: BackgroundUploads.file(job.id), name: job.name, parentId: job.parentId,
                              size: job.size, bg: BackgroundTask(), single: true)
    }

    /// An upload that was under way when the app ended, which iOS can't send: the app sends it, now or once it is open.
    @MainActor
    func resume(_ job: BackgroundUploads.Job) {
        guard !has(job.id) else { return }
        jobs.append(Job(id: job.id, name: job.name, parentId: job.parentId, size: job.size))
        queue.append(Item(id: job.id, file: BackgroundUploads.file(job.id), name: job.name, parentId: job.parentId, size: job.size,
                          bg: Self.backgroundTime(), single: true, started: job.upload, again: true))
        if UIApplication.shared.applicationState != .background { pumpShortly() }
    }

    func has(_ id: UUID) -> Bool { jobs.contains { $0.id == id } }

    func backgroundProgress(_ id: UUID, _ sent: Int64, _ total: Int64) {
        guard handed[id] != nil else { return }
        update(id) { $0.sent = sent; $0.total = total }
    }

    /// How an upload ended that iOS was given.
    @MainActor
    func background(_ job: BackgroundUploads.Job, _ result: BackgroundUploads.Result) {
        adopt(job) // the app was closed meanwhile
        guard let item = handed[job.id] else { return }
        switch result {
        case .stored(let node, _):
            handed[job.id] = nil
            stored([(item, node)])
            done(item)
        case .refused(let error):
            handed[job.id] = nil
            fail(item, error)
        case .tooLarge:
            // In chunks, by the app itself: now if it is open, else when it is.
            handed[job.id] = nil
            update(job.id) { $0.waiting = true; $0.sent = 0 }
            queue.append(item)
            if UIApplication.shared.applicationState != .background { pumpShortly() }
        case .again:
            if job.tries >= 5 {
                handed[job.id] = nil
                return fail(item, APIError(status: 0, message: String(localized: "Can't reach the server")))
            }
            update(job.id) { $0.sent = 0 }
            returned.append(job)
            if UIApplication.shared.applicationState == .active { cameBack() }
        }
    }

    /// Cloudy is on the screen again: files iOS could not send get another try, and what stayed here goes on.
    @MainActor
    func cameBack() {
        let again = returned
        returned = []
        for job in again where handed[job.id] != nil {
            Task { @MainActor in
                // A moment apart, so that a server that is down is not asked five times in a second.
                try? await Task.sleep(for: .seconds(Double(1 << min(job.tries, 5))))
                if handed[job.id] != nil { BackgroundUploads.shared.retry(job) }
            }
        }
        if !queue.isEmpty { pumpShortly() }
    }

    /// Signing out: every upload of the account ends now, with its copy. Running ones are cancelled (they must not go on
    /// with the next account's token) and whatever they answer later is ignored.
    /// `keeping`: the server ended the sign-in, the user did not ask for it. What was not sent yet stays on this iPhone and
    /// goes on when the same account signs in again (`BackgroundUploads.goOnWithKept`).
    @MainActor
    func signedOut(keeping: Bool = false, user: String? = nil) {
        func over(_ item: Item) {
            if keeping, item.file == BackgroundUploads.file(item.id) { item.bg.end() } else { done(item) }
        }
        generation += 1
        waits = keeping
        pumpSoon?.cancel()
        pumpSoon = nil
        var seen = Set<ObjectIdentifier>()
        for run in runs.values where seen.insert(ObjectIdentifier(run)).inserted {
            run.kept = keeping
            run.task?.cancel()
        }
        runs = [:]
        for item in queue { over(item) }
        queue = []
        for item in failed.values { over(item) }
        failed = [:]
        handed = [:]
        returned = []
        BackgroundUploads.shared.signedOut(keeping: keeping, user: user)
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
        let dir = item.file.deletingLastPathComponent()
        // Its own "upload-…" folder goes with it.
        try? FileManager.default.removeItem(at: dir.lastPathComponent.hasPrefix("upload-") ? dir : item.file)
        item.bg.end()
    }

    /// A request is over: its slot goes to the next waiting files.
    @MainActor
    private func ended(_ run: Run) {
        for item in run.items where runs[item.id] === run { runs[item.id] = nil }
        running -= 1
        if !run.handedOver { pump() } // else what is left waits for the app to be open again
    }

    /// Removes a failed upload from the list, or stops one that is waiting or running.
    @MainActor
    func dismiss(_ id: UUID) {
        if let i = queue.firstIndex(where: { $0.id == id }) {
            // Still waiting for its turn: it ends now.
            let item = queue.remove(at: i)
            jobs.removeAll { $0.id == id }
            done(item)
        } else if handed.removeValue(forKey: id) != nil {
            returned.removeAll { $0.id == id }
            jobs.removeAll { $0.id == id }
            BackgroundUploads.shared.cancel(id)
        } else if let run = runs[id] {
            if run.items.count == 1 {
                run.dismissed.insert(id)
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
