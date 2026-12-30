import Foundation

/// The owner of an upload whose sign-in ended before anybody knew the account's id (no user name can be this). It is
/// neither deleted nor sent for whoever signs in, except into that person's own folder: only they could have chosen it.
let noOwner = "?"

/// What "Share to Cloudy" still has to upload, beside its copies of the files in a folder that the app can read too
/// (App Group). iOS ends the share sheet when it likes once the user has left it; the app then goes on from here
/// (`ShareLeftovers`). Written when the user taps Upload, gone when the sheet is done or cancelled.
struct SharePlan: Codable, Equatable {
    struct Folder: Codable, Equatable {
        var key: String
        var name: String
        var parent: String?
        /// The folder made for it on the server.
        var id: Int64?
        /// The name last asked for, when no answer came (or the sheet ended before it).
        var asked: String?
    }
    struct File: Codable, Equatable {
        /// Inside the plan's folder.
        var path: String
        var name: String
        var size: Int64
        /// The key of the `Folder` it goes to; nil: the chosen folder.
        var folder: String?
    }

    var server: String
    /// Whose upload it is. Nil: written before this was noted, so the account's that is signed in now.
    var user: String?
    /// The chosen folder on the server.
    var target: Int64
    var folders: [Folder]
    /// Still to be sent.
    var files: [File]

    /// One folder per share sheet: "share-…" is the sheet's, "taken-…" was taken over by the app.
    static let directory: URL = {
        let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) ?? FileManager.default.temporaryDirectory
        var dir = base.appendingPathComponent("Shares", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }()

    /// The signed-in user's id, for the sheet (`Session`).
    static let userKey = "userId"

    private static func note(_ dir: URL) -> URL { dir.appendingPathComponent(".cloudy-share-plan-7c1e.json") }

    static func read(_ dir: URL) -> SharePlan? {
        (try? Data(contentsOf: note(dir))).flatMap { try? JSONDecoder().decode(SharePlan.self, from: $0) }
    }

    func write(_ dir: URL) { try? JSONEncoder().encode(self).write(to: Self.note(dir), options: .atomic) }

    static func exists(_ dir: URL) -> Bool { FileManager.default.fileExists(atPath: note(dir).path) }

    /// A sheet that is alive says so every few seconds; one that iOS stopped or ended does not.
    static let beat: TimeInterval = 3
    static let silence: TimeInterval = 15
    static func alive(_ dir: URL, at: Date = Date()) { try? FileManager.default.setAttributes([.modificationDate: at], ofItemAtPath: note(dir).path) }
    static func lastSign(_ dir: URL) -> Date {
        let fm = FileManager.default
        let at = { (path: String) in (try? fm.attributesOfItem(atPath: path))?[.modificationDate] as? Date }
        return at(note(dir).path) ?? at(dir.path) ?? .distantPast
    }
}

extension APIError {
    /// "Share to Cloudy": a refusal that concerns this one file only (its name, its type, its size), so the others still go. Only in the
    /// server's own words; "too large" also from a proxy in front of it, which means just that.
    var refusesOneFile: Bool { status == 413 || said && [400, 409, 415, 422].contains(status) }
    /// Sign-in, permission and a full server: the same for every file, so the whole upload stops.
    var refusesAll: Bool { said && [401, 403, 507].contains(status) }
}

extension API {
    /// Whether a folder is the user's own (not one shared with them).
    func owns(_ user: String, folder: Int64) async -> Bool { (try? await node(folder))?.node.owner == user }

    /// The folder on the server for a shared folder: at the top (`inside` false) under its own name, or "Name (2)",
    /// "(3)"… when that name is taken (nothing is mixed into a folder that already exists). Inside a folder made here a
    /// name can only be taken when an earlier try made it and its answer was lost: that folder is used. `asked`: the name
    /// sent on an earlier try without an answer; a folder of that name that is still empty is the one made then.
    func makeShared(_ name: String, in parent: Int64, inside: Bool, asked: String?, asking: (String?) -> Void) async throws -> Int64 {
        if inside {
            do {
                return try await mkdir(parent, name).id
            } catch let e as APIError where e.said && e.status == 409 {
                let listing = try await node(parent)
                if let same = listing.children?.first(where: { $0.isDir && $0.name.localizedCaseInsensitiveCompare(name) == .orderedSame }) {
                    return same.id
                }
                throw e
            }
        }
        var n = 1
        while true {
            let candidate = n == 1 ? name : "\(name) (\(n))"
            do {
                // Noted before it is asked for: the sheet may end before the answer comes.
                if asked != candidate { asking(candidate) }
                let id = try await mkdir(parent, candidate).id
                asking(nil)
                return id
            } catch let e as APIError where e.said && e.status == 409 && n < 1000 {
                if asked == candidate, let id = try await emptyFolder(named: candidate, in: parent) {
                    asking(nil)
                    return id
                }
                n += 1
            } catch let e as APIError where e.said && e.status < 500 {
                asking(nil)
                throw e
            }
        }
    }

    /// The folder of that name in `parent` when it is empty, else nil.
    private func emptyFolder(named name: String, in parent: Int64) async throws -> Int64? {
        guard let folder = try await node(parent).children?.first(where: { $0.isDir && $0.name == name }) else { return nil }
        return (try await node(folder.id).children ?? []).isEmpty ? folder.id : nil
    }
}
