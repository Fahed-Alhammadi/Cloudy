import Foundation

// JSON models of the Cloudy API (keep in sync with the server and Android's data/Models.kt).
// Fields the server may leave out are optional; the computed properties give their defaults.

struct User: Codable, Hashable {
    var id: String
    /// Nil while only the sign-in is known and the profile is still being fetched (`Session.loadAccount`). A screen that
    /// asked in that time must not take the profile's arrival for another account: Home stayed on its spinner.
    var knownId: String? { id.isEmpty ? nil : id }
    var displayName: String?
    var email: String?
    var quotaBytes: Int64?
    var used: Int64?
    var rootId: Int64?
    /// Days the server keeps deleted files in the trash.
    var trashDays: Int?
    /// The server makes small previews of pictures and PDFs (`/api/nodes/{id}/thumb`, server 1.19+, `/api/me` only).
    var thumbnails: Bool?
    /// The profile picture's version (`GET /api/users/{id}/avatar?v=<it>`, server 1.20+), nil when there is none.
    var avatar: String?
    /// Many small files in one request (`POST /api/uploads/batch`, server 2.3+, `/api/me` only); nil: one upload per file.
    var uploadBatch: UploadBatch?
    /// A file in one request that is safe to send twice (`PUT /api/nodes/{folder}/files/{name}`, `/api/me` only): used by
    /// Camera Backup. Nil: a server without it.
    var uploadFile: Bool?
    /// The administrator's rules for public links (`/api/me` only, server 2.6+); nil: a server without them.
    var sharing: SharingRules?
    /// "Remove from Recent" and "Clear Recent" (`DELETE /api/recent[/{id}]`, server 2.13+, `/api/me` only).
    var recentRemove: Bool?

    var name: String { (displayName ?? "").isEmpty ? id : displayName! }
}

/// Administration → Sharing (server 2.6+): links may be turned off, need a password or an expiry date at most
/// `maxExpiryDays` ahead (0 = no limit), or take no uploads. The server checks them anyway; the sheet asks up front.
struct SharingRules: Codable, Hashable {
    var publicLinks: Bool?
    var uploadLinks: Bool?
    var requirePassword: Bool?
    var maxExpiryDays: Int?
}

/// Limits of one `POST /api/uploads/batch`: at most `files` files and `bytes` bytes of file data together.
struct UploadBatch: Codable, Hashable {
    var files: Int
    var bytes: Int64
}

/// A device token (Settings → Security on the web, More → Account → Signed-in Devices here).
struct AppPassword: Codable, Identifiable, Hashable {
    var id: Int64
    var name: String
    var createdAt: String?
    var lastUsedAt: String?
    /// The token this phone is signed in with.
    var current: Bool?
}

struct TokenResponse: Codable {
    var token: String
    var user: User
}

/// `GET /api/auth/options`.
struct AuthOptions: Codable {
    var passwordReset: Bool?
    /// Passkey sign-in through the server's `/app-signin` page (server 2.7+).
    var appPasskeys: Bool?
}

struct FileNode: Codable, Identifiable, Hashable {
    var id: Int64
    var name: String
    var isDir: Bool
    var size: Int64?
    var mime: String?
    var etag: String?
    var mtime: String?
    var owner: String?
    var parentId: Int64?
    var favorite: Bool?
    var shared: Bool?
    // Present on "shared with you" and search results.
    var canEdit: Bool?
    var ownerName: String?
    /// The owner's profile picture version ("shared with you", server 1.20+).
    var ownerAvatar: String?
    var shareId: Int64?
    var shareType: String?
    var path: String?
    /// Content hash (server 1.16+; may be missing until the server has computed it).
    var sha256: String?
    /// `GET /api/home` (server 2.6+): how many items a folder holds, and where the item is ("Travel/Tickets"; "" = the
    /// user's own top folder).
    var items: Int?
    var location: String?

    var bytes: Int64 { size ?? 0 }
    var isFavorite: Bool { favorite ?? false }
    var modified: Date? { parseDate(mtime) }
    var ext: String { (name as NSString).pathExtension.lowercased() }
}

/// `GET /api/home` (server 2.6+): the files changed lately (8) and the favorites (6).
struct HomeData: Codable {
    var recent: [FileNode]
    var favorites: [FileNode]
}

/// One picture or video of `GET /api/photos` (server 2.6+): the file, the moment it was taken (else the file's date)
/// and a video's length in seconds when the server could read it.
struct PhotoItem: Decodable, Identifiable, Hashable {
    var node: FileNode
    var at: String?
    var duration: Double?

    var id: Int64 { node.id }
    var date: Date? { parseDate(at) ?? node.modified }

    private enum Keys: String, CodingKey { case at, duration }

    init(from decoder: Decoder) throws {
        node = try FileNode(from: decoder)
        let c = try decoder.container(keyedBy: Keys.self)
        at = try c.decodeIfPresent(String.self, forKey: .at)
        duration = try c.decodeIfPresent(Double.self, forKey: .duration)
    }
}

/// A page of `GET /api/photos`: newest first, `next` = the cursor for the following page (nil: that was all). The
/// first page also counts every month's items (`months`).
struct PhotosPage: Decodable {
    struct Month: Decodable, Hashable {
        var month: String
        var count: Int
    }

    var items: [PhotoItem]
    var next: String?
    var months: [Month]?
}

struct Crumb: Hashable {
    var id: Int64
    var name: String
}

struct NodeListing: Codable {
    var node: FileNode
    var perm: String
    var children: [FileNode]?

    var canEdit: Bool { perm == "edit" || perm == "owner" }
}

struct TrashItem: Codable, Identifiable, Hashable {
    var id: Int64
    var name: String
    var isDir: Bool
    var size: Int64?
    var mime: String?
    var deletedAt: String?
    var originalPath: String?
}

struct Share: Codable, Identifiable, Hashable {
    var id: Int64
    var type: String
    var shareWith: String?
    /// The person's display name and profile picture version (user shares, server 1.20+).
    var shareWithName: String?
    var shareWithAvatar: String?
    var canEdit: Bool?
    var token: String?
    var url: String?
    var hasPassword: Bool?
    var expiresAt: String?
    var createdAt: String?
    var node: FileNode?

    var isLink: Bool { type == "link" }
    var expiry: Date? { parseDate(expiresAt) }
    /// The person's name (else the user name) or the group's name.
    var who: String { (shareWithName ?? "").isEmpty ? (shareWith ?? "") : shareWithName! }
}

struct UploadSession: Codable, Equatable {
    var id: String
    var chunkSize: Int
}

/// `GET /api/uploads/{id}`: how much of an unfinished upload the server has.
struct UploadStatus: Codable {
    var received: Int64
}

struct UploadedNode: Codable {
    var id: Int64
    var name: String
}

struct ChunkResult: Codable {
    var received: Int64
    var done: Bool
    var node: UploadedNode?
}

struct Sharees: Codable {
    var users: [Sharee]?
    var groups: [ShareeGroup]?
}

struct Sharee: Codable, Hashable {
    var id: String
    var displayName: String?
    var avatar: String?
}

struct ShareeGroup: Codable, Hashable {
    var id: String
}

/// Live update from `GET /api/events`: folders whose listing changed; `shares` = shared-with-me changed.
struct ChangeEvent: Codable {
    var folders: [Int64]?
    var shares: Bool?
    /// Not sent by the server: set for its `recent` event (2.12+), when the person opened a file on one of their
    /// devices, so their Recent changed.
    var recent: Bool?

    /// Only Recent changed: no folder listing, share or file did.
    var onlyRecent: Bool { recent == true && (folders ?? []).isEmpty && shares != true }
}

// MARK: - Local file names

/// A file name from the server (or another app) as exactly one path component, so it can't point outside the folder
/// it is put in: a malicious server, or anyone in the middle of a local-network http:// connection, could otherwise send
/// "../../Library/Preferences/x.plist". Same rules as the desktop client's `checkName`: `/`, `\`, NUL (and other control
/// characters) become "_", and "", "." and ".." become `fallback`. Long names are cut to the 255-byte file-system limit,
/// keeping the extension.
func safeFileName(_ name: String, fallback: String = "file") -> String {
    var s = String(String.UnicodeScalarView(name.unicodeScalars.map { c in
        c == "/" || c == "\\" || c.value < 0x20 || c.value == 0x7F ? "_" : c
    }))
    if s.isEmpty || s == "." || s == ".." { s = fallback }
    if s.utf8.count > 255 {
        let ext = (s as NSString).pathExtension
        let tail = ext.isEmpty || ext.utf8.count > 16 ? "" : "." + ext
        var base = String(s.dropLast(tail.count))
        while base.utf8.count + tail.utf8.count > 255 { base.removeLast() }
        s = base + tail
    }
    return s
}

/// `name` as it is shown: a character that turns the writing direction becomes a visible sign, or "photo\u{202E}gpj.exe"
/// reads as "photoexe.jpg". Only for drawing, reading aloud and sentences: what is stored, sent or saved keeps the name.
func shownName(_ name: String) -> String {
    String(String.UnicodeScalarView(name.unicodeScalars.map { c in
        (0x202A...0x202E).contains(c.value) || (0x2066...0x2069).contains(c.value) ? "\u{FFFD}" : c
    }))
}

/// Ids and etags used in local paths and cache keys: ASCII letters, digits, "_" and "-" only.
func safeToken(_ s: String) -> String {
    String(String.UnicodeScalarView(s.unicodeScalars.filter { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-") }))
}

// MARK: - Dates

private let isoFrac: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()
private let isoPlain = ISO8601DateFormatter()

/// Server timestamps: ISO 8601 with or without milliseconds.
func parseDate(_ s: String?) -> Date? {
    guard let s, !s.isEmpty else { return nil }
    return isoFrac.date(from: s) ?? isoPlain.date(from: s)
}
