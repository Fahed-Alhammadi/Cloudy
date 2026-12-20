import ExtensionFoundation
import Foundation
import Photos
import os

private let log = Logger(subsystem: "io.cloudy.app", category: "backup")

/// Photo backup while Cloudy is closed (iOS 27 and later): PhotoKit's background upload extension. iOS starts it when
/// it likes (new photos, a job finished, the iPhone charging on Wi-Fi) and gives it a short time. It uploads nothing
/// itself and asks the server nothing: it hands photos to the system as upload jobs, each with the request the system
/// is to send (`BackupPlan.destination`: one `PUT` per file, safe to send twice), and writes down what became of
/// them in the ledger it shares with the app (`BackupStore`). Every file goes this way whatever its size (the server
/// takes any length in one request). What the system fails to send (a reverse proxy that refuses long requests, a
/// connection that keeps breaking) goes to the app, which uploads it in chunks when it is opened.
///
/// The app switches this on and off (`PHPhotoLibrary.enableUploadJobExtension`), and writes the settings read here:
/// the server, the upload folder, the switches. The device token comes from the shared Keychain.
/// iOS does not run this in the Simulator.
@main
final class BackupExtension: PHBackgroundResourceUploadJobExtension {
    /// Set when iOS is about to stop the extension: the loops end at their next step.
    private let stopping = OSAllocatedUnfairLock(initialState: false)

    required init() {}

    func willTerminate() async {
        stopping.withLock { $0 = true }
    }

    func processJobs() async -> PHBackgroundResourceUploadProcessingResult {
        stopping.withLock { $0 = false }
        let settings: BackupSettings
        do {
            settings = try BackupStore.settings()
        } catch {
            return .failure // the settings can't be read yet (before the iPhone's first unlock): later
        }
        var token: String?
        switch Keychain.read("token") {
        case .value(let t): token = t
        case .missing: token = nil
        // Not "signed out": the Keychain can't be read right now. Nothing is decided on that.
        case .unavailable: return .failure
        }
        guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else { return .completed }
        var pass = Pass(settings: settings, token: token ?? "", stopping: { [stopping] in stopping.withLock { $0 } })
        do {
            guard settings.enabled, let token, !token.isEmpty, settings.account != nil else {
                // Backup was switched off, or nobody is signed in: nothing new, and what is under way is called back.
                try pass.windDown()
                return .completed
            }
            // The app has not found or made the upload folder yet, or the server takes no file in one request.
            guard settings.folderId != nil, settings.uploadFile else { return .completed }
            try pass.load()
            try pass.settle()
            let inFlight = try pass.reconcile()
            let made = try pass.createJobs(inFlight: inFlight)
            // "Processing": iOS calls again when the jobs it has are through. Only while it has some: with nothing
            // under way (nothing waits, or new jobs are paused) there is nothing to be called back for.
            return inFlight + made > 0 ? .processing : .completed
        } catch let e as PHPhotosError where e.code == .limitExceeded {
            return .processing // the system has as many jobs as it takes: again when some are through
        } catch {
            log.error("backup pass failed: \(brief(error), privacy: .public)")
            return .failure
        }
    }
}

/// An error's kind and number, without what it says (which may name a file or an address).
private func brief(_ error: Error) -> String {
    let e = error as NSError
    return "\(e.domain) \(e.code)"
}

/// One call of `processJobs`.
private struct Pass {
    let settings: BackupSettings
    let token: String
    let stopping: () -> Bool
    let library = PHPhotoLibrary.shared()
    let now = BackupPlan.now

    /// The ledger as last read or written by this pass.
    var ledger = BackupLedger()
    /// What this pass found out, not written yet (many files in one write).
    var notes: [String: BackupLedger.State] = [:]
    /// The upload jobs the system has that are neither finished nor failed.
    var live = Set<String>()

    /// At most this many new jobs per call: the time iOS gives is short, and it calls again.
    static let perPass = 100
    /// So many notes are written to the ledger together (each write reads the whole file).
    static let notesPerWrite = 50
    /// Jobs that all failed: no new ones for an hour, twice as long each time it happens again, a day at most.
    static let firstPause = 60 * 60

    mutating func load() throws { ledger = try BackupStore.ledger() }

    private mutating func flush() throws {
        guard !notes.isEmpty else { return }
        let notes = self.notes
        ledger = try BackupStore.ledger { ledger in
            for (key, state) in notes {
                // A file the app took meanwhile (it is uploading it right now) stays the app's, unless it is stored.
                if case .claimed(let at)? = ledger[key], fresh(at), state != .done { continue }
                ledger.set(key, state)
            }
            return ledger
        }
        self.notes = [:]
    }

    /// The app's claim made at `at` still holds. By the clock of this moment, not of the pass's start: the app may
    /// have claimed the file while the pass was under way.
    private func fresh(_ at: Int) -> Bool { abs(BackupPlan.now - at) < BackupPlan.claimLasts }

    /// A job made for this sign-in (`BackupPlan.ours`). When the request does not tell (no sign-in header on it),
    /// only a job this ledger has written down under its id: another account's ledger was removed with it.
    private func ours(_ job: PHAssetResourceUploadJob, _ key: String?) -> Bool {
        guard job.type == .upload, let server = settings.account?.server else { return false }
        if let ours = BackupPlan.ours(job.destination, server: server, token: token) { return ours }
        guard let key, case .job(let id, _, _)? = ledger[key] else { return false }
        return !id.isEmpty && id == job.localIdentifier
    }

    /// The ledger's name for the file a job uploads; nil when the photo is gone from the library.
    private func key(of job: PHAssetResourceUploadJob) -> String? {
        PHAssetResource.assetResource(forUploadJob: job).map { BackupPlan.key($0.assetLocalIdentifier, $0.type) }
    }

    private func destination(for resource: PHAssetResource) -> URLRequest? {
        guard let account = settings.account, let folder = settings.folderId else { return nil }
        let names = BackupPlan.names(original: resource.filename, type: resource.type, asset: resource.assetLocalIdentifier)
        return BackupPlan.destination(server: account.server, token: token, folder: folder, name: names.name, alt: names.alt,
                                      wifiOnly: settings.wifiOnly)
    }

    /// Why a job failed, as far as the system tells (its error is a general one, not the server's answer).
    private enum Why {
        /// The server was not reached, as far as can be told (no connection, away from its network, a certificate
        /// that is not trusted; also every error the system does not tell apart). Counts as one of the file's tries
        /// only when other files went through in the same pass.
        case unreachable
        /// The request can't be sent, or the file can't be read: another job would end the same way. The app's.
        case unsendable
        /// Anything else, most of all an answer that refuses the upload (no room, signed out, too long for a proxy
        /// before the server): counts as a try.
        case refused
    }

    private func why(_ error: Error?) -> Why {
        guard let error = error as NSError?, error.domain == NSURLErrorDomain else { return .refused }
        switch URLError.Code(rawValue: error.code) {
        case .badURL, .unsupportedURL, .dataLengthExceedsMaximum, .appTransportSecurityRequiresSecureConnection,
             .fileDoesNotExist, .noPermissionsToReadFile, .fileIsDirectory, .requestBodyStreamExhausted:
            return .unsendable
        case .badServerResponse, .userAuthenticationRequired, .httpTooManyRedirects, .redirectToNonExistentLocation,
             .cannotParseResponse, .cannotDecodeContentData, .cannotDecodeRawData, .zeroByteResource:
            return .refused
        default:
            return .unreachable
        }
    }

    /// 1. Jobs that are over: written down first, then acknowledged, which makes room for new jobs and takes the
    /// job's record away. Stored (the server's answer carries the file's id): done. Failed: a new job later (never
    /// the system's own "retry": that counts against the same limit, and a new job gets a freshly built request),
    /// or after `maxTries` the app's. Jobs made for another sign-in are acknowledged and nothing is noted.
    /// When every job of this pass failed, the fault is hardly the photos' (the iPhone is away from the server's
    /// network, the server is down): no new jobs for a while (`pause.txt`), and what did not reach the server keeps
    /// its tries.
    mutating func settle() throws {
        let finished = PHAssetResourceUploadJob.fetchJobs(action: .acknowledge, options: nil)
        guard finished.count > 0 else { return }
        var all: [PHAssetResourceUploadJob] = []
        var stored = 0, failed = 0
        var unreached: [(key: String, tries: Int)] = []
        for i in 0..<finished.count {
            let job = finished.object(at: i)
            all.append(job)
            guard let key = key(of: job), ours(job, key) else { continue }
            if job.state == .succeeded, BackupExtension.storedHeader(job.responseHeaderFields) {
                notes[key] = .done
                stored += 1
                continue
            }
            failed += 1
            // The file is the system's to upload while it has no line yet or a job's line; else the app has it now
            // (claimed) or it is settled, and this job's end changes nothing.
            var tries = 1
            switch ledger[key] {
            case nil: break
            case .job(_, let had, _)?: tries = max(had, 1)
            default: continue
            }
            // "Succeeded" without the server's header was answered by something else (a proxy's page, a sign-in
            // portal): not taken as stored.
            switch job.state == .succeeded ? Why.refused : why(job.error) {
            case .unreachable: unreached.append((key, tries))
            case .unsendable: notes[key] = .needsApp
            case .refused: notes[key] = tries >= BackupPlan.maxTries ? .needsApp : .job(id: "", tries: tries, at: now)
            }
            if let error = job.error { log.info("upload job failed: \(brief(error), privacy: .public)") }
        }
        for file in unreached {
            let counts = stored > 0
            notes[file.key] = counts && file.tries >= BackupPlan.maxTries ? .needsApp
                : .job(id: "", tries: counts ? file.tries : file.tries - 1, at: now)
        }
        try flush()
        for start in stride(from: 0, to: all.count, by: 50) {
            let some = all[start..<min(start + 50, all.count)]
            try library.performChangesAndWait {
                for job in some { PHAssetResourceUploadJobChangeRequest(for: job)?.acknowledge() }
            }
        }
        if stored > 0 {
            BackupStore.setPause(nil)
        } else if failed > 0 {
            let streak = min(BackupStore.pause().streak + 1, 6)
            let wait = min(Pass.firstPause << (streak - 1), BackupPlan.retryFailedAfter)
            BackupStore.setPause((now + wait, streak))
        }
    }

    /// 2. The jobs the system still has. Called back: one made for another sign-in, one whose photo is gone, one
    /// whose file is settled or the app's meanwhile (uploaded, or being uploaded by the app right now). One the
    /// ledger does not know (the extension was stopped between making it and writing it down) is written down now.
    /// Returns how many remain.
    mutating func reconcile() throws -> Int {
        var unwanted: [PHAssetResourceUploadJob] = []
        let waiting = PHAssetResourceUploadJob.fetchJobs(action: .process, options: nil)
        for i in 0..<waiting.count {
            let job = waiting.object(at: i)
            guard job.type == .upload else { continue }
            guard let key = key(of: job), ours(job, key) else { unwanted.append(job); continue }
            switch ledger[key] {
            case .job(let id, _, _)? where id == job.localIdentifier:
                live.insert(id)
            case nil:
                notes[key] = .job(id: job.localIdentifier, tries: 1, at: now)
                live.insert(job.localIdentifier)
            case .job(_, let tries, _)?:
                notes[key] = .job(id: job.localIdentifier, tries: max(tries, 1), at: now)
                live.insert(job.localIdentifier)
            case .claimed(let at)? where !fresh(at):
                // The app was stopped while it had the file: the system's again.
                notes[key] = .job(id: job.localIdentifier, tries: 1, at: now)
                live.insert(job.localIdentifier)
            case .done?, .absent?, .needsApp?, .failed?, .claimed?:
                unwanted.append(job)
            }
        }
        try? flush()
        if !unwanted.isEmpty {
            try? library.performChangesAndWait {
                for job in unwanted { PHAssetResourceUploadJobChangeRequest(for: job)?.cancel() }
            }
        }
        return live.count
    }

    /// Whether the extension should make a job for a file in this state. `paused`: jobs that all failed a while
    /// ago; only files that never had a job get one meanwhile (a new photo is not held up by an old failure).
    /// A failure the app found (the server refused the file, its original can't be read) stays the app's, which
    /// counts its tries; only a file that was missing is looked at again here.
    private func pending(_ state: BackupLedger.State?, paused: Bool) -> Bool {
        switch state {
        case nil: return true
        case .done?, .absent?, .needsApp?: return false
        case .failed(let count, let at, let reason)?:
            return !paused && reason == BackupPlan.noOriginal && BackupPlan.due(count, at, now: BackupPlan.now)
        case .claimed(let at)?: return !paused && !fresh(at)
        case .job(let id, _, _)?: return !paused && (id.isEmpty || !live.contains(id))
        }
    }

    /// 3. New jobs for files that wait, newest photos first, until the system has as many as it takes (or this call
    /// has made enough, or iOS wants the extension to stop). Returns how many were made.
    mutating func createJobs(inFlight: Int) throws -> Int {
        // Jobs that all failed a while ago: none for now, except for files that never had one. (A moment far ahead
        // is a clock that was set back.)
        let pause = BackupStore.pause()
        let paused = pause.until > now && pause.until - now <= BackupPlan.retryFailedAfter
        defer { try? flush() }
        var room = min(PHAssetResourceUploadJob.jobLimit - inFlight, Pass.perPass)
        var made = 0, refused = 0
        let assets = BackupPlan.assets(videos: settings.includeVideos)
        for i in 0..<assets.count {
            if room <= 0 || stopping() { break }
            let full: Bool = try autoreleasepool {
                let asset = assets.object(at: i)
                let wanted = BackupPlan.types(of: asset, videos: settings.includeVideos)
                    .filter { pending(ledger[BackupPlan.key(asset.localIdentifier, $0)], paused: paused) }
                guard !wanted.isEmpty, BackupPlan.isNew(asset, since: settings.since) else { return false }
                let resources = PHAssetResource.assetResources(for: asset)
                for type in wanted {
                    let key = BackupPlan.key(asset.localIdentifier, type)
                    guard let resource = resources.first(where: { $0.type == type }) else {
                        if let state = BackupPlan.missing(type, of: asset, was: ledger[key], now: now) { notes[key] = state }
                        continue
                    }
                    // Jobs this file has had (one that failed, or was lost by the system).
                    var tries = 0
                    if case .job(_, let had, _)? = ledger[key] { tries = max(had, 0) }
                    // The app's: its jobs failed too often, or no request can be built.
                    guard tries < BackupPlan.maxTries, let destination = destination(for: resource) else {
                        notes[key] = .needsApp
                        continue
                    }
                    var id = ""
                    do {
                        try library.performChangesAndWait {
                            let request = PHAssetResourceUploadJobChangeRequest.creationRequestForJob(destination: destination, resource: resource)
                            id = request.placeholderForCreatedAssetResourceUploadJob?.localIdentifier ?? ""
                        }
                    } catch let e as PHPhotosError where e.code == .limitExceeded {
                        return true
                    } catch {
                        // This file's own problem, most likely: the app uploads it. Several in a row are not the files'.
                        refused += 1
                        if refused >= 3 { throw error }
                        notes[key] = .needsApp
                        continue
                    }
                    refused = 0
                    notes[key] = .job(id: id, tries: tries + 1, at: now)
                    made += 1
                    room -= 1
                }
                return false
            }
            if full { break }
            if notes.count >= Pass.notesPerWrite { try? flush() }
        }
        return made
    }

    /// Backup is off or nobody is signed in: jobs under way are called back, finished ones acknowledged. What this
    /// sign-in's jobs stored is still written down (the ledger is kept while backup is off and across a sign-out of
    /// the same account); signed out, no job is this sign-in's and nothing is written.
    mutating func windDown() throws {
        if settings.account != nil { try load() }
        try settle()
        let waiting = PHAssetResourceUploadJob.fetchJobs(action: .process, options: nil)
        guard waiting.count > 0 else { return }
        try library.performChangesAndWait {
            for i in 0..<waiting.count { PHAssetResourceUploadJobChangeRequest(for: waiting.object(at: i))?.cancel() }
        }
    }

}

extension BackupExtension {
    /// The server's "X-Cloudy-Node" answer header, in any case: plain HTTP/1.1 (a server on the home network) keeps the
    /// server's spelling, HTTP/2 makes it lower case, and these keys are compared as they are.
    nonisolated static func storedHeader(_ fields: [String: String]?) -> Bool {
        fields?.keys.contains { $0.caseInsensitiveCompare("X-Cloudy-Node") == .orderedSame } == true
    }
}
