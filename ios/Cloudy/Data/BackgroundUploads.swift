import Foundation
import UIKit

/// Uploads that go on when Cloudy leaves the screen or the iPhone is locked. iOS suspends an app after about half a
/// minute, and its requests with it; what a background `URLSession` was given, iOS sends by itself.
///
/// While Cloudy is open nothing goes this way: `Uploads` and `Backup` send their files themselves (many small ones in
/// one request, large ones in chunks). When Cloudy has been off the screen for a moment (`leave`), they hand over what
/// is left: each file as one request that is safe to send twice (`PUT /api/nodes/<folder>/files/<name>`, servers that
/// announce `uploadFile`). iOS wakes the app when all of it is through; photo backup then hands over its next lot.
///
/// Each file waits in a folder of its own, `Application Support/BackgroundUploads/upload-<id>/`, beside `job.json`: what
/// it is, for an app that iOS ended meanwhile. No folder means nobody wants the answer any more (cancelled, signed out).
/// A file the user picked is there from the start (`keep`): whenever the app ends, the next start goes on with it.
final class BackgroundUploads: NSObject, @unchecked Sendable {
    static let shared = BackgroundUploads()

    struct Job: Codable, Equatable {
        var id = UUID()
        /// The file picked by the user (`Uploads`), or nil for a photo of Camera Backup.
        var parentId: Int64
        var name: String
        var size: Int64
        /// Camera Backup: the file's key in the ledger.
        var photo: String?
        /// Whose upload it is: never sent or noted for another account.
        var server: String
        var user: String
        /// How often it ended without an answer from the server.
        var tries = 0
        /// iOS was given it (nil: so far only the app itself is sending it).
        var handed: Bool?
    }

    enum Result {
        /// On the server; `new`: false when it already had this very file.
        case stored(UploadedNode?, new: Bool)
        /// The server refused this file.
        case refused(APIError)
        /// A proxy in front of the server takes no request of this size: only in chunks, by the open app.
        case tooLarge
        /// Not through (no connection, server down, stopped by iOS or by the user closing the app): to be tried again.
        case again
    }

    static let identifier = "io.cloudy.app.uploads"

    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.background(withIdentifier: BackgroundUploads.identifier)
        c.sessionSendsLaunchEvents = true
        c.isDiscretionary = false
        c.httpCookieStorage = nil
        c.urlCache = nil
        c.httpMaximumConnectionsPerHost = 2
        c.timeoutIntervalForResource = 3 * 24 * 60 * 60
        return URLSession(configuration: c, delegate: self, delegateQueue: queue)
    }()
    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        return q
    }()
    /// Answers as they come in, by task (delegate queue only).
    private var bodies: [Int: Data] = [:]
    private var shown: [Int: Date] = [:]

    // Main thread:
    private var photos: [(key: String, state: BackupLedger.State?, new: Bool)] = []
    private var flushSoon: Task<Void, Never>?
    /// iOS woke the app for this session and waits to hear that it is done.
    private var wokenFor: (() -> Void)?

    // MARK: - Files on disk

    static let directory: URL = {
        var dir = URL.applicationSupportDirectory.appendingPathComponent("BackgroundUploads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }()

    private static func folder(_ id: UUID) -> URL {
        directory.appendingPathComponent("upload-" + id.uuidString, isDirectory: true)
    }
    static func file(_ id: UUID) -> URL { folder(id).appendingPathComponent("file", isDirectory: false) }
    private static func note(_ id: UUID) -> URL { folder(id).appendingPathComponent("job.json", isDirectory: false) }

    private static func waiting(_ id: UUID) -> Bool { FileManager.default.fileExists(atPath: note(id).path) }
    private static func remove(_ id: UUID) { try? FileManager.default.removeItem(at: folder(id)) }

    // MARK: - What can go this way

    /// The size from which a proxy refused a request (413), for this server.
    private static let limitKey = "backgroundUploadLimit"
    private static func limit(_ server: String) -> Int64 {
        let known = UserDefaults.standard.dictionary(forKey: limitKey) ?? [:]
        return (known[sameServer(server)] as? NSNumber)?.int64Value ?? .max
    }

    static func takes(size: Int64, server: String) -> Bool { size < limit(server) }

    // MARK: - Handing over

    /// Moves a file the user just picked here, before anything is sent. Returns where it is now; nil: it could not be
    /// moved and is where it was.
    static func keep(_ job: Job, file: URL) -> URL? {
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: folder(job.id), withIntermediateDirectories: true)
            try JSONEncoder().encode(job).write(to: note(job.id), options: .atomic)
            try fm.moveItem(at: file, to: self.file(job.id))
            return self.file(job.id)
        } catch {
            remove(job.id)
            return nil
        }
    }

    /// Moves `file` here and gives it to iOS. False: it could not be (nothing was changed).
    func add(_ job: Job, file: URL, request: URLRequest) -> Bool {
        let fm = FileManager.default
        var job = job
        job.handed = true
        do {
            try fm.createDirectory(at: Self.folder(job.id), withIntermediateDirectories: true)
            try JSONEncoder().encode(job).write(to: Self.note(job.id), options: .atomic)
            // (A file the user picked is in its place already.)
            if file.standardizedFileURL != Self.file(job.id).standardizedFileURL { try fm.moveItem(at: file, to: Self.file(job.id)) }
        } catch {
            if !fm.fileExists(atPath: Self.file(job.id).path) { Self.remove(job.id) }
            return false
        }
        send(job, request)
        return true
    }

    private func send(_ job: Job, _ request: URLRequest) {
        let task = session.uploadTask(with: request, fromFile: Self.file(job.id))
        task.taskDescription = (try? JSONEncoder().encode(job)).map { String(decoding: $0, as: UTF8.self) }
        task.countOfBytesClientExpectsToSend = job.size + 1024
        task.countOfBytesClientExpectsToReceive = 4096
        task.resume()
    }

    private static func job(_ task: URLSessionTask) -> Job? {
        task.taskDescription.flatMap { try? JSONDecoder().decode(Job.self, from: Data($0.utf8)) }
    }

    /// A file's request again, with the sign-in as it is now. Nil when it is another account's, or signed out.
    @MainActor
    private func request(_ job: Job) -> URLRequest? {
        let s = Session.shared
        guard let token = API.shared.token, s.user?.id == job.user, sameServer(s.server) == job.server else { return nil }
        return BackupPlan.destination(server: s.server, token: token, folder: job.parentId, name: job.name, alt: nil, wifiOnly: false)
    }

    // MARK: - What is under way

    /// The keys of Camera Backup's files that iOS has now, or whose answer is not in the ledger yet.
    func photoKeys() async -> Set<String> {
        let sending = await session.allTasks.compactMap { task -> String? in
            guard let job = Self.job(task), Self.waiting(job.id) else { return nil }
            return job.photo
        }
        let noted = await MainActor.run { photos.map(\.key) }
        return Set(sending).union(noted)
    }

    /// The app started: the files iOS still has show up in Transfers again. Those it lost, and those the app was still
    /// sending itself when it ended, are given to iOS (or go the app's own way when iOS can't send them to this server).
    /// (Sent twice they are stored once.)
    @MainActor
    func start() {
        _ = session // from here on iOS delivers what happened while the app was gone
        Task { @MainActor in
            let live = await session.allTasks.compactMap(Self.job)
            for job in live where job.photo == nil && Self.waiting(job.id) { Uploads.shared.adopt(job) }
            // Before the iPhone's first unlock nobody knows whose files these are: they stay as they are.
            guard !Session.shared.waitingForKeychain else { return }
            let known = Set(live.map(\.id))
            for name in (try? FileManager.default.contentsOfDirectory(atPath: Self.directory.path)) ?? [] {
                guard let id = UUID(uuidString: String(name.dropFirst("upload-".count))), !known.contains(id),
                      !Uploads.shared.has(id) else { continue }
                guard let data = try? Data(contentsOf: Self.note(id)), let job = try? JSONDecoder().decode(Job.self, from: data),
                      job.photo == nil, FileManager.default.fileExists(atPath: Self.file(id).path), request(job) != nil else {
                    // A photo is in the library still, and another account's file goes.
                    Self.remove(id)
                    continue
                }
                goOn(job)
            }
            Backup.shared.backgroundChanged()
        }
    }

    /// Sends a kept file (`keep`) that may be on the server already: by iOS, else by the app itself.
    @MainActor
    func goOn(_ job: Job) {
        guard Session.shared.user?.uploadFile == true, Self.takes(size: job.size, server: job.server), let request = request(job) else {
            return Uploads.shared.resume(job)
        }
        Uploads.shared.adopt(job)
        send(job, request)
    }

    /// Cloudy is on the screen again: what did not get through is given to iOS once more.
    @MainActor
    func retry(_ job: Job) {
        guard Self.waiting(job.id), let request = request(job) else { return }
        send(job, request)
    }

    // MARK: - Ending

    /// The user dismissed an upload.
    func cancel(_ id: UUID) {
        Self.remove(id)
        session.getAllTasks { tasks in
            for task in tasks where Self.job(task)?.id == id { task.cancel() }
        }
    }

    /// Camera Backup was switched off, or its rules changed: its photos are taken back.
    func cancelPhotos() {
        session.getAllTasks { tasks in
            for task in tasks {
                guard let job = Self.job(task), job.photo != nil else { continue }
                Self.remove(job.id)
                task.cancel()
            }
            DispatchQueue.main.async { Backup.shared.backgroundChanged() }
        }
    }

    /// Cloudy is open again: photos iOS has not begun to send (it may let them wait for hours) are sent by the app.
    @MainActor
    func takeBackPhotos() {
        Task { @MainActor in
            var some = false
            for task in await session.allTasks where task.countOfBytesSent == 0 && task.state == .running {
                guard let job = Self.job(task), job.photo != nil else { continue }
                Self.remove(job.id)
                task.cancel()
                some = true
            }
            if some { Backup.shared.tookBack() }
        }
    }

    /// Signed out: nothing goes on, and no copy stays.
    @MainActor
    func signedOut() {
        flushSoon?.cancel()
        photos = []
        for name in (try? FileManager.default.contentsOfDirectory(atPath: Self.directory.path)) ?? [] {
            try? FileManager.default.removeItem(at: Self.directory.appendingPathComponent(name))
        }
        session.getAllTasks { tasks in tasks.forEach { $0.cancel() } }
    }

    // MARK: - Answers

    /// What an answer means. `status` nil: there was none.
    static func result(status: Int?, body: Data) -> Result {
        guard let status else { return .again }
        if status == 200 || status == 201 {
            // Only Cloudy answers with the file; a Wi-Fi sign-in page also says 200.
            guard let node = try? JSONDecoder().decode(UploadedNode.self, from: body) else { return .again }
            return .stored(node, new: status == 201)
        }
        if status == 413 { return .tooLarge }
        let error = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        // Refused only on the server's own word. 401: signed out, which the app hears itself when it is open.
        guard let message = error?["error"] as? String, (400..<500).contains(status) || status == 507,
              ![401, 408, 429].contains(status) else { return .again }
        return .refused(APIError(status: status, message: message, said: true))
    }

    @MainActor
    private func ended(_ job: Job, _ result: Result) {
        guard Self.waiting(job.id) else { return } // cancelled or signed out
        if case .tooLarge = result {
            var known = UserDefaults.standard.dictionary(forKey: Self.limitKey) ?? [:]
            known[job.server] = NSNumber(value: min(job.size, Self.limit(job.server)))
            UserDefaults.standard.set(known, forKey: Self.limitKey)
        }
        guard let key = job.photo else {
            var job = job
            if case .again = result {
                job.tries += 1
                try? JSONEncoder().encode(job).write(to: Self.note(job.id), options: .atomic)
            }
            return Uploads.shared.background(job, result)
        }
        Self.remove(job.id)
        switch result {
        case .stored(_, let new): photos.append((key, .done, new))
        case .refused(let e): photos.append((key, .failed(count: 1, at: BackupPlan.now, reason: String(e.message.prefix(200))), false))
        case .tooLarge, .again: photos.append((key, nil, false)) // still to be uploaded, as the ledger says
        }
        // Many at a time: the ledger is read and written as a whole.
        flushSoon?.cancel()
        flushSoon = Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled { flush() }
        }
    }

    /// Writes down what became of the photos.
    @MainActor
    private func flush() {
        guard !photos.isEmpty else { return }
        let ended = photos
        photos = []
        Backup.shared.backgroundEnded(ended)
    }

    /// iOS started or woke the app because the session has news (`AppDelegate`).
    @MainActor
    func woken(_ done: @escaping () -> Void) {
        wokenFor = done
        _ = session
        #if DEBUG
        NSLog("CLOUDY background: woken by iOS")
        #endif
    }

    @MainActor
    private func allDelivered() {
        flushSoon?.cancel()
        flush()
        let done = wokenFor
        wokenFor = nil
        #if DEBUG
        NSLog("CLOUDY background: all delivered, state %d, %.0f s left", UIApplication.shared.applicationState.rawValue,
              min(UIApplication.shared.backgroundTimeRemaining, 9999))
        #endif
        guard UIApplication.shared.applicationState != .active else { done?(); return }
        // The next lot of photos, before iOS puts the app to sleep again.
        Backup.shared.continueInBackground { done?() }
    }
}

extension BackgroundUploads: URLSessionDataDelegate {
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard (bodies[dataTask.taskIdentifier]?.count ?? 0) < 1 << 20 else { return } // no answer of Cloudy's is that long
        bodies[dataTask.taskIdentifier, default: Data()].append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
                    totalBytesExpectedToSend: Int64) {
        let now = Date()
        guard now.timeIntervalSince(shown[task.taskIdentifier] ?? .distantPast) > 0.5 || totalBytesSent >= totalBytesExpectedToSend,
              let job = Self.job(task), job.photo == nil else { return }
        shown[task.taskIdentifier] = now
        DispatchQueue.main.async { Uploads.shared.backgroundProgress(job.id, totalBytesSent, totalBytesExpectedToSend) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let body = bodies.removeValue(forKey: task.taskIdentifier) ?? Data()
        shown[task.taskIdentifier] = nil
        guard let job = Self.job(task) else { return }
        let status = error == nil ? (task.response as? HTTPURLResponse)?.statusCode : nil
        #if DEBUG
        NSLog("CLOUDY background upload: %@ %@", job.name, status.map(String.init) ?? "\(error.map(String.init(describing:)) ?? "no answer")")
        #endif
        let result = Self.result(status: status, body: body)
        DispatchQueue.main.async { self.ended(job, result) }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { self.allDelivered() }
    }

    /// The device token goes to the server's own address only, as for every request: a redirect elsewhere is not followed.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(request.url?.host == task.originalRequest?.url?.host ? request : nil)
    }
}

/// Notices that Cloudy left the screen, and hands the uploads over once it has been gone for a moment: someone who only
/// looks at a message comes back to uploads that never stopped.
@MainActor
enum LeavingApp {
    private static var soon: Task<Void, Never>?
    /// The uploads were handed over and the app is still closed: a file that gets ready now goes to iOS as well.
    private(set) static var gone = false

    private static var after: TimeInterval {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["CLOUDY_HANDOVER"].flatMap(TimeInterval.init) { return s }
        #endif
        return 8
    }

    static func left() {
        guard Session.shared.isLoggedIn, Session.shared.user?.uploadFile == true, soon == nil else { return }
        soon = Task { @MainActor in
            await BackgroundTime.hold("handover") {
                try? await Task.sleep(for: .seconds(after))
                guard !Task.isCancelled, UIApplication.shared.applicationState == .background else { return }
                gone = true
                #if DEBUG
                NSLog("CLOUDY background: handing over")
                #endif
                Uploads.shared.handOver()
                await Backup.shared.handOver()
            }
            soon = nil
        }
    }

    static func back() {
        soon?.cancel()
        soon = nil
        gone = false
        Uploads.shared.cameBack()
        BackgroundUploads.shared.takeBackPhotos()
    }
}

/// iOS tells only an app delegate that a background session has news.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        BackgroundUploads.shared.start()
        return true
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        guard identifier == BackgroundUploads.identifier else { return completionHandler() }
        BackgroundUploads.shared.woken(completionHandler)
    }
}
