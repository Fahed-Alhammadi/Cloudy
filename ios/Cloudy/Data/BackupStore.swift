import Foundation
import Photos

// Photo backup's state and rules, shared by the app (`Backup`, the engine that runs while Cloudy is open) and the
// `CloudyBackup` extension (iOS 27+: hands photos to the system, which uploads them while Cloudy is closed). Compiled
// into both targets, so: Foundation and Photos only, no UIKit, no UserDefaults, no network.
//
// Kept in the App Group container under Backup/:
//   settings.json   the switches, the upload folder and whose account it is. Written by the app only.
//   ledger.txt      one line per photo or video file: uploaded, with the system, failed, …
//   lock            held (flock) while the ledger is read, changed and written back, by either process
//   pause.txt       the extension's own: no new upload jobs before a moment (after jobs that all failed)

/// Settings → Photo backup. Same switches and defaults as the Android app.
struct BackupSettings: Codable, Equatable {
    /// Whose backup this is: node ids mean nothing on another server or for another user.
    struct Account: Codable, Equatable {
        var server: String
        var user: String
    }

    static let defaultFolder = "Camera Uploads"

    var enabled = false
    var wifiOnly = true
    var includeVideos = true
    var folderName = BackupSettings.defaultFolder
    /// The upload folder on the server; nil until the app has found or made it.
    var folderId: Int64?
    /// "Only new ones": photos added to this iPhone after this moment. nil: everything.
    var since: Date?
    var lastRun: Date?
    /// The last run's outcome, as shown on the page.
    var lastResult: String?
    var account: Account?
    /// What the server said in `/api/me`, noted for the extension (which asks the server nothing): it takes a file in
    /// one request (`PUT /api/nodes/{id}/files/{name}`), and up to which size the app itself sends a file that way
    /// (larger ones in chunks; the system sends every file whole).
    var uploadFile = false
    var oneRequest: Int64 = 0

    init() {}

    // Every field may be missing (a file written by an older version).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        wifiOnly = try c.decodeIfPresent(Bool.self, forKey: .wifiOnly) ?? true
        includeVideos = try c.decodeIfPresent(Bool.self, forKey: .includeVideos) ?? true
        folderName = try c.decodeIfPresent(String.self, forKey: .folderName) ?? BackupSettings.defaultFolder
        folderId = try c.decodeIfPresent(Int64.self, forKey: .folderId)
        since = try c.decodeIfPresent(Date.self, forKey: .since)
        lastRun = try c.decodeIfPresent(Date.self, forKey: .lastRun)
        lastResult = try c.decodeIfPresent(String.self, forKey: .lastResult)
        account = try c.decodeIfPresent(Account.self, forKey: .account)
        uploadFile = try c.decodeIfPresent(Bool.self, forKey: .uploadFile) ?? false
        oneRequest = try c.decodeIfPresent(Int64.self, forKey: .oneRequest) ?? 0
    }
}

/// What is known about each file of each photo and video, by `BackupPlan.key`. A file without an entry has not been
/// looked at yet.
struct BackupLedger {
    enum State: Equatable {
        /// On the server.
        case done
        /// The photo has no such file (a Live Photo without its video): nothing to upload.
        case absent
        /// With the system (the extension made upload job `id`), `tries` jobs so far, the last made at `at`. An
        /// empty `id`: the job failed and the next one has not been made yet.
        case job(id: String, tries: Int, at: Int)
        /// The file's own problem (unreadable, refused by the server, its original can't be fetched from iCloud), for
        /// the `count`th time: tried again some time after `at` (`BackupPlan.retryDelay`).
        case failed(count: Int, at: Int, reason: String)
        /// The system could not upload it (its jobs failed, or no job could be made): the app does, when open.
        case needsApp
        /// The app is uploading it right now (since `at`): the extension leaves it alone.
        case claimed(at: Int)
    }

    private(set) var items: [String: State] = [:]
    /// The files whose entry was changed since the ledger was read.
    private(set) var touched = Set<String>()
    /// Lines the file had when it was read (more than `items` once entries were written again).
    private(set) var lines = 0
    var changed: Bool { !touched.isEmpty }

    subscript(key: String) -> State? { items[key] }

    /// Notes `state` for `key`. A file that is on the server stays so: `done` is only replaced by `done` (the app may
    /// have uploaded it while the extension was deciding about its failed job, and the other way round).
    mutating func set(_ key: String, _ state: State?) {
        let old = items[key]
        guard old != state, old != .done else { return }
        items[key] = state
        touched.insert(key)
    }

    // One line per file: key, a tab, a letter, and what belongs to it. Tens of thousands of lines for a large library,
    // so a change is added at the end (a later line counts, "-" takes the entry away) and the file is only written
    // afresh now and then (`BackupStore.ledger`).

    init() {}

    init(_ data: Data) {
        for line in String(decoding: data, as: UTF8.self).split(separator: "\n") {
            lines += 1
            let p = line.split(separator: "\t", omittingEmptySubsequences: false)
            guard p.count >= 2, !p[0].isEmpty else { continue } // also a line cut short when the app was stopped
            func number(_ i: Int) -> Int { i < p.count ? Int(p[i]) ?? 0 : 0 }
            let state: State
            switch p[1] {
            case "-":
                items[String(p[0])] = nil
                continue
            case "d": state = .done
            case "x": state = .absent
            case "j": state = .job(id: p.count > 2 ? String(p[2]) : "", tries: number(3), at: number(4))
            case "f": state = .failed(count: number(2), at: number(3), reason: p.count > 4 ? String(p[4]) : "")
            case "n": state = .needsApp
            case "c": state = .claimed(at: number(2))
            default: continue // written by a newer version: looked at again
            }
            items[String(p[0])] = state
        }
    }

    private static func line(_ key: String, _ state: State?) -> String {
        switch state {
        case nil: return key + "\t-\n"
        case .done?: return key + "\td\n"
        case .absent?: return key + "\tx\n"
        case .job(let id, let tries, let at)?: return key + "\tj\t\(id)\t\(tries)\t\(at)\n"
        case .failed(let count, let at, let reason)?:
            return key + "\tf\t\(count)\t\(at)\t" + reason.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ") + "\n"
        case .needsApp?: return key + "\tn\n"
        case .claimed(let at)?: return key + "\tc\t\(at)\n"
        }
    }

    /// The whole ledger, a line per file.
    var data: Data {
        var out = ""
        out.reserveCapacity(items.count * 48)
        for (key, state) in items { out += BackupLedger.line(key, state) }
        return Data(out.utf8)
    }

    /// Only what was changed, to be added at the end of the file.
    var changes: Data {
        var out = ""
        for key in touched { out += BackupLedger.line(key, items[key]) }
        return Data(out.utf8)
    }
}

enum BackupStore {
    enum Failure: Error {
        /// The App Group container is not there, or the lock could not be taken.
        case unavailable
        /// A file is there but can't be read (this iPhone has not been unlocked since it started). Never the same as
        /// "empty": an empty ledger written back would forget everything that was uploaded.
        case unreadable
    }

    static let directory: URL? = {
        let fm = FileManager.default
        var base = fm.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
        #if DEBUG && targetEnvironment(simulator)
        // An unsigned simulator build (./build.sh) has no App Group: the app keeps the state to itself there.
        if base == nil { base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first }
        #endif
        guard var dir = base?.appendingPathComponent("Backup", isDirectory: true) else { return nil }
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            // A list of what is on the server anyway (and photo ids that mean nothing on another iPhone): not for backups.
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? dir.setResourceValues(values)
        }
        return dir
    }()

    private static func file(_ name: String) throws -> URL {
        guard let directory else { throw Failure.unavailable }
        return directory.appendingPathComponent(name, isDirectory: false)
    }

    /// nil when there is no such file; throws when it is there and can't be read.
    private static func read(_ name: String) throws -> Data? {
        let url = try file(name)
        do {
            return try Data(contentsOf: url)
        } catch let e as CocoaError where e.code == .fileReadNoSuchFile || e.code == .fileNoSuchFile {
            return nil
        } catch {
            throw Failure.unreadable
        }
    }

    // MARK: settings

    /// The saved settings; the defaults (backup off) when nothing was saved.
    static func settings() throws -> BackupSettings {
        guard let data = try read("settings.json") else { return BackupSettings() }
        return (try? JSONDecoder().decode(BackupSettings.self, from: data)) ?? BackupSettings()
    }

    /// The app only. Written next to the file and moved into place.
    static func save(_ settings: BackupSettings) throws {
        try JSONEncoder().encode(settings).write(to: try file("settings.json"), options: .atomic)
    }

    // MARK: ledger

    /// One process and one thread at a time, for as long as `work` takes: keep it short (the other side waits).
    private static func locked<T>(_ work: () throws -> T) throws -> T {
        let fd = open(try file("lock").path, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { throw Failure.unavailable }
        defer { close(fd) }
        while flock(fd, LOCK_EX) != 0 { if errno != EINTR { throw Failure.unavailable } }
        defer { flock(fd, LOCK_UN) }
        return try work()
    }

    static func ledger() throws -> BackupLedger {
        try locked { BackupLedger(try read("ledger.txt") ?? Data()) }
    }

    /// Reads the ledger, lets `change` note things in it and writes down what changed, all under the lock. The whole
    /// file is read each time: collect what there is to note and call this once for many files, not once per photo.
    /// Changes are added at the end of the file; when it has grown to twice its entries it is written afresh.
    @discardableResult
    static func ledger<T>(_ change: (inout BackupLedger) throws -> T) throws -> T {
        try locked {
            let url = try file("ledger.txt")
            let old = try read("ledger.txt")
            var ledger = BackupLedger(old ?? Data())
            let value = try change(&ledger)
            guard ledger.changed else { return value }
            let after = ledger.lines + ledger.touched.count
            if let old, after <= 2 * ledger.items.count + 200, let handle = try? FileHandle(forWritingTo: url) {
                defer { try? handle.close() }
                try handle.seekToEnd()
                // A line cut short (the app was stopped while writing) is closed, so the next one stands by itself.
                let cut = !old.isEmpty && old.last != UInt8(ascii: "\n")
                try handle.write(contentsOf: (cut ? Data("\n".utf8) : Data()) + ledger.changes)
            } else {
                try ledger.data.write(to: url, options: .atomic)
            }
            return value
        }
    }

    /// Another account signs in, or the account was deleted: the settings and the ledger go.
    static func clear() {
        guard let directory else { return }
        _ = try? locked {
            for name in ["ledger.txt", "settings.json", "pause.txt"] {
                try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
            }
        }
    }

    // MARK: the extension's pause

    /// After upload jobs that all failed, the extension makes no new ones until `until`; `streak` counts such passes
    /// one after the other (each waits longer). Nothing saved, or unreadable: no pause.
    static func pause() -> (until: Int, streak: Int) {
        guard let data = try? read("pause.txt") else { return (0, 0) }
        let p = String(decoding: data, as: UTF8.self).split(separator: "\t")
        guard p.count == 2, let until = Int(p[0]), let streak = Int(p[1]) else { return (0, 0) }
        return (until, streak)
    }

    /// nil: uploads went through again, the pause is over.
    static func setPause(_ pause: (until: Int, streak: Int)?) {
        guard let url = try? file("pause.txt") else { return }
        if let pause {
            try? Data("\(pause.until)\t\(pause.streak)".utf8).write(to: url, options: .atomic)
        } else {
            try? FileManager.default.removeItem(at: url)
        }
    }
}

/// What is backed up, under which names, and where it is sent: the same answers in the app and in the extension.
enum BackupPlan {
    /// A file the system has had a job for this long without an answer is the app's too; and the longest wait
    /// before a failed file is tried again.
    static let retryFailedAfter = 24 * 60 * 60

    /// How long a file that failed `count` times waits before it is tried again: ten minutes, an hour, then a day.
    /// (An original in iCloud that can't be fetched right now, a photo that is still being written: soon. What keeps
    /// failing: once a day.)
    static func retryDelay(_ count: Int) -> Int {
        count <= 1 ? 10 * 60 : count == 2 ? 60 * 60 : retryFailedAfter
    }

    /// Whether a failed file's wait is over (also when the clock was set back since).
    static func due(_ count: Int, _ at: Int, now: Int) -> Bool { now - at >= retryDelay(count) || at > now }

    /// A photo this young may still be written by the camera (its files are not all there yet).
    static let settlesWithin: TimeInterval = 60 * 60
    /// The app's claim on a file it is uploading holds this long; after that the app is taken to have been stopped.
    static let claimLasts = 60 * 60
    /// Upload jobs the system gets for one file before it is left to the app.
    static let maxTries = 3

    static var now: Int { Int(Date().timeIntervalSince1970) }

    static func key(_ asset: String, _ type: PHAssetResourceType) -> String { "\(asset)|\(type.rawValue)" }

    /// The photos and videos of the library, newest first (what was taken last is on the server first).
    static func assets(videos: Bool) -> PHFetchResult<PHAsset> {
        let options = PHFetchOptions()
        options.predicate = videos
            ? NSPredicate(format: "mediaType == %d OR mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
            : NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue)
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        return PHAsset.fetchAssets(with: options)
    }

    /// The files wanted of one photo or video: the originals only (not edited versions): the picture, the video, and
    /// a Live Photo's video when videos are included.
    static func types(of asset: PHAsset, videos: Bool) -> [PHAssetResourceType] {
        switch asset.mediaType {
        case .image: return videos && asset.mediaSubtypes.contains(.photoLive) ? [.photo, .pairedVideo] : [.photo]
        case .video: return videos ? [.video] : []
        default: return []
        }
    }

    /// "Only new ones": whether `asset` came after `since`. By the day it was added to this iPhone where iOS tells
    /// (iOS 26 and later), so a picture received today that was taken last year counts as new; else by the day it was taken.
    static func isNew(_ asset: PHAsset, since: Date?) -> Bool {
        guard let since else { return true }
        var date = asset.creationDate
        if #available(iOS 26, *) { date = asset.addedDate ?? date }
        return (date ?? .distantPast) > since
    }

    /// The names a file is stored under on the server: its own (`original`, as the Photos library has it), and the
    /// name it gets when another photo already has that one (two cameras both made "IMG_0001.JPG"): the same with the
    /// first 8 letters and digits of the photo's id. The server takes the first that is free or already holds these
    /// very bytes (then nothing is stored).
    static func names(original: String?, type: PHAssetResourceType, asset: String) -> (name: String, alt: String) {
        let id = String(asset.unicodeScalars.filter { $0.isASCII && CharacterSet.alphanumerics.contains($0) }.prefix(8))
        var name = String(String.UnicodeScalarView((original ?? "").precomposedStringWithCanonicalMapping.unicodeScalars.map { c in
            c == "/" || c == "\\" || c.value < 0x20 || c.value == 0x7F ? "_" : c
        })).trimmingCharacters(in: .whitespaces)
        if name.isEmpty || name == "." || name == ".." { name = (type == .photo ? "IMG_" : "VID_") + id }
        var ext = (name as NSString).pathExtension
        var base = ext.isEmpty ? name : (name as NSString).deletingPathExtension
        if base.isEmpty { base = name; ext = "" }
        // The server takes names up to 255 bytes.
        while base.utf8.count + ext.utf8.count + id.utf8.count + 2 > 255, base.count > 1 { base.removeLast() }
        let dot = ext.isEmpty ? "" : "." + ext
        return (base + dot, base + "_" + id + dot)
    }

    /// What to note for a file the photo should have but has not (`type` is not among its resources). A Live Photo
    /// without its video: nothing to upload. The picture or the video itself: never "nothing to upload" (the photo
    /// would count as backed up) — nil for a photo that was only just made (looked at again the next time), else a
    /// failure that is tried again.
    static func missing(_ type: PHAssetResourceType, of asset: PHAsset, was state: BackupLedger.State?, now: Int) -> BackupLedger.State? {
        var made = asset.creationDate ?? .distantPast
        if #available(iOS 26, *) { made = max(made, asset.addedDate ?? .distantPast) }
        if Date().timeIntervalSince(made) < settlesWithin { return state }
        if type == .pairedVideo { return .absent }
        var count = 1
        if case .failed(let earlier, _, _)? = state { count = earlier + 1 }
        return .failed(count: count, at: now, reason: noOriginal)
    }

    /// The reason noted for a photo whose picture or video is missing (`missing`). Such a file is looked at again by
    /// whoever comes first; every other failure was found by the app and stays the app's to try again.
    static let noOriginal = "no original"

    /// Whether an upload job's request is one of this sign-in's: sent to this server with this device token. The
    /// system may still hold jobs made for an account that has since signed out (or for a sign-in that was replaced):
    /// what became of those says nothing about this account's backup.
    /// nil: sent to this server, but the system gave the request back without its sign-in header, so the request
    /// alone does not tell (the caller then goes by the job's id in its own ledger).
    static func ours(_ request: URLRequest, server: String, token: String) -> Bool? {
        guard !token.isEmpty, let url = request.url?.absoluteString else { return false }
        let base = server.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard url.hasPrefix(base + "/api/nodes/") else { return false }
        guard let sent = request.value(forHTTPHeaderField: "Authorization") else { return nil }
        return sent == "Bearer \(token)"
    }

    /// The upload of one file as one request: `PUT /api/nodes/<folder>/files/<name>?alt=<alt>` with the file as its
    /// body (servers that announce `uploadFile`). Safe to send twice: the same bytes under that name are not stored
    /// again. The app sends it itself; the extension gives it to the system as an upload job's destination.
    /// `wifiOnly`: never over mobile data, a hotspot or in Low Data Mode.
    static func destination(server: String, token: String, folder: Int64, name: String, alt: String, wifiOnly: Bool) -> URLRequest? {
        func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? s }
        let base = server.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/nodes/\(folder)/files/\(enc(name))?alt=\(enc(alt))"), url.scheme != nil, url.host != nil else {
            return nil
        }
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-Cloudy-Request")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        if wifiOnly {
            request.allowsCellularAccess = false
            request.allowsExpensiveNetworkAccess = false
            request.allowsConstrainedNetworkAccess = false
        }
        return request
    }
}
