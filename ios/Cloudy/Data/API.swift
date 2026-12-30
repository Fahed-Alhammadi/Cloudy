import Foundation
import CryptoKit
import UIKit

/// [twoFactor] is true when the server asks for (or rejected) a two-factor code.
struct APIError: LocalizedError {
    var status: Int
    var message: String
    var twoFactor = false
    /// The answer carried the Cloudy server's own `{error}`. Without it something else answered at that address: a
    /// reverse proxy while the server restarts, the sign-in page of a Wi-Fi, another device on another network. What
    /// such an answer says about the account or its files (signed out, not found) is not acted on.
    var said = false
    var errorDescription: String? { message }
}

/// Client for the Cloudy JSON API (bearer device token; same contract as Android's data/Api.kt).
final class API: @unchecked Sendable {
    static let shared = API()

    /// Set by `Session` (and the extensions); read and written from any thread, so behind a lock (the Files
    /// extension sets them from concurrent tasks).
    var server: String {
        get { lock.withLock { _server } }
        set { lock.withLock { _server = newValue } }
    }
    var token: String? {
        get { lock.withLock { _token } }
        set { lock.withLock { _token = newValue } }
    }
    private let lock = NSLock()
    private var _server = ""
    private var _token: String?
    var onUnauthorized: () -> Void = {}
    /// Upload chunks are copied to a file and streamed from it instead of being held in memory (the Files extension:
    /// iOS gives it little memory). The app keeps the in-memory path. Set once, before any upload.
    var chunksFromFile = false

    let http: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 60
        c.timeoutIntervalForResource = 60 * 60 * 6
        c.waitsForConnectivity = false
        c.httpCookieStorage = nil // bearer only: never pick up a web session cookie
        c.urlCache = nil
        return URLSession(configuration: c, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// Cloudy itself never redirects. Followed, a 307 or 308 sent the password on to whatever address it named.
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    /// The largest piece of an upload sent at once, whatever the server asks for: the app holds each in memory.
    private static let maxChunk = 64 << 20
    /// The server's own answer (`said`), so not one that passes by itself.
    private static var nonsense: APIError {
        APIError(status: 500, message: String(localized: "The server's answer to this upload makes no sense"), said: true)
    }

    private let decoder = JSONDecoder()

    func url(_ path: String, server: String? = nil) throws -> URL {
        let base = (server ?? self.server).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let u = URL(string: base + path), u.scheme != nil, u.host != nil else {
            throw APIError(status: 0, message: String(localized: "Invalid server address"))
        }
        return u
    }

    private func request(_ method: String, _ path: String, server: String? = nil) throws -> URLRequest {
        var req = URLRequest(url: try url(path, server: server))
        req.httpMethod = method
        req.setValue("1", forHTTPHeaderField: "X-Cloudy-Request")
        if server == nil, let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return req
    }

    /// Checks the status and turns `{error}` bodies into `APIError`.
    private func check(_ data: Data, _ res: URLResponse, of request: URLRequest) throws {
        guard let http = res as? HTTPURLResponse else { return }
        guard (200..<300).contains(http.statusCode) else {
            let e = Self.refusal(http, data)
            // Signed out only on the server's own word: a 401 from whatever else answers at this address (the app
            // opened on another network) used to sign the user out, with no way back in until the server was reachable.
            // And only the sign-in that was refused: a late answer to a request sent before signing out and in again
            // must not end the new one.
            if e.status == 401 && e.said && request.url?.path.hasPrefix("/api/auth/") != true,
               let sent = request.value(forHTTPHeaderField: "Authorization") {
                DispatchQueue.main.async { [self] in if let token, sent == "Bearer \(token)" { onUnauthorized() } }
            }
            throw e
        }
        if Self.isStrange(http, data, request) { throw Self.stranger(http) }
    }

    /// A success that is not Cloudy's (a Wi-Fi sign-in page): it answers in JSON, or with nothing (204). Only a file, a
    /// picture or a preview can be anything.
    private static func isStrange(_ http: HTTPURLResponse, _ data: Data, _ request: URLRequest) -> Bool {
        if http.statusCode == 204 { return false }
        if isPage(http) { return true }
        let path = request.url?.path ?? ""
        if request.httpMethod == "GET", ["/download", "/thumb", "/avatar"].contains(where: path.hasSuffix) { return false }
        return ![UInt8(ascii: "{"), UInt8(ascii: "[")].contains(data.first { $0 > 0x20 && $0 < 0x80 } ?? 0)
    }
    /// A web page that is not a file of the user's: Cloudy names the file it sends (servers before 2.0 with its own type).
    private static func isPage(_ http: HTTPURLResponse) -> Bool {
        http.mimeType == "text/html" && http.value(forHTTPHeaderField: "Content-Disposition") == nil
    }
    private static func stranger(_ http: HTTPURLResponse) -> APIError {
        APIError(status: http.statusCode, message: String(localized: "The answer did not come from a Cloudy server"))
    }

    /// An answer that is not a success: the server's own refusal, or something else's (`APIError.said`).
    private static func refusal(_ http: HTTPURLResponse, _ data: Data) -> APIError {
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let said = body?["error"] as? String
        var message = said ?? "HTTP \(http.statusCode)"
        if said == nil, (300..<400).contains(http.statusCode), let there = http.value(forHTTPHeaderField: "Location"),
           let to = URL(string: there, relativeTo: http.url)?.absoluteURL, let scheme = to.scheme, let host = to.host {
            let address = "\(scheme)://\(host.contains(":") ? "[\(host)]" : host)" + (to.port.map { ":\($0)" } ?? "")
            message = String(localized: "This address redirects to \(address). If that is your Cloudy server, sign in with that address.")
        }
        return APIError(status: http.statusCode, message: message, twoFactor: body?["twoFactor"] as? Bool ?? false, said: said != nil)
    }

    #if DEBUG
    /// Screenshots of the offline state (`CLOUDY_SCRIPT` step `offline`): every request fails as without a connection.
    nonisolated(unsafe) static var debugOffline = false
    #endif

    @discardableResult
    func send(_ method: String, _ path: String, body: Data? = nil, contentType: String? = nil,
              headers: [String: String] = [:], server: String? = nil) async throws -> Data {
        var req = try request(method, path, server: server)
        if let body {
            req.httpBody = body
            req.setValue(contentType ?? "application/octet-stream", forHTTPHeaderField: "Content-Type")
        } else if ["POST", "PUT", "PATCH"].contains(method) {
            req.httpBody = Data()
        }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        #if DEBUG
        if Self.debugOffline { throw URLError(.notConnectedToInternet) }
        #endif
        let (data, res) = try await http.data(for: req)
        try check(data, res, of: req)
        return data
    }

    @discardableResult
    func sendJSON(_ method: String, _ path: String, _ body: [String: Any?] = [:]) async throws -> Data {
        let clean = body.mapValues { $0 ?? NSNull() }
        return try await send(method, path, body: try JSONSerialization.data(withJSONObject: clean), contentType: "application/json")
    }

    func get<T: Decodable>(_ path: String) async throws -> T { try decode(await send("GET", path)) }
    func decode<T: Decodable>(_ data: Data) throws -> T { try decoder.decode(T.self, from: data) }
    private func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? s }

    // MARK: auth

    static var deviceName: String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        return "\(UIDevice.current.model) (\(machine))"
    }

    func login(server: String, user: String, password: String, code: String?) async throws -> TokenResponse {
        var body: [String: Any?] = ["user": user, "password": password, "deviceName": API.deviceName]
        if let code, !code.isEmpty { body["code"] = code.trimmingCharacters(in: .whitespaces) }
        let data = try await send("POST", "/api/auth/token",
                                  body: try JSONSerialization.data(withJSONObject: body.mapValues { $0 ?? NSNull() }),
                                  contentType: "application/json", server: server)
        return try decode(data)
    }

    /// What the sign-in screen may offer (`appPasskeys`: server 2.7+; older servers leave it out).
    func authOptions(server: String) async throws -> AuthOptions {
        try decode(await send("GET", "/api/auth/options", server: server))
    }

    /// Passkey sign-in: swaps the one-time code from the server's `/app-signin` page (+ the PKCE verifier) for a device
    /// token. The same answer as `login`.
    func signInWithCode(server: String, code: String, verifier: String) async throws -> TokenResponse {
        let body = ["code": code, "verifier": verifier, "deviceName": API.deviceName]
        return try decode(await send("POST", "/api/auth/code", body: try JSONSerialization.data(withJSONObject: body),
                                     contentType: "application/json", server: server))
    }

    /// Revokes `token` on the server. It is passed in because sign-out clears `self.token` right away.
    func logout(token: String) async {
        _ = try? await send("POST", "/api/auth/revoke", headers: ["Authorization": "Bearer \(token)"])
    }
    func me() async throws -> User { try await get("/api/me") }
    /// Changes the account password. This device's token stays valid; the server signs out the account's browsers.
    func changePassword(current: String, password: String) async throws {
        try await sendJSON("POST", "/api/me/password", ["current": current, "password": password])
    }
    /// Deletes the account and all its data on the server for good (needs the account password).
    func deleteAccount(password: String) async throws { try await sendJSON("POST", "/api/me/delete", ["password": password]) }
    func appPasswords() async throws -> [AppPassword] { try await get("/api/me/app-passwords") }
    func revokeAppPassword(_ id: Int64) async throws { try await send("DELETE", "/api/me/app-passwords/\(id)") }

    // MARK: files

    func node(_ id: Int64) async throws -> NodeListing { try await get("/api/nodes/\(id)") }
    func mkdir(_ parentId: Int64, _ name: String) async throws -> FileNode {
        try decode(await sendJSON("POST", "/api/nodes/\(parentId)/folders", ["name": name]))
    }
    func rename(_ id: Int64, _ name: String) async throws { try await sendJSON("PATCH", "/api/nodes/\(id)", ["name": name]) }
    func move(_ id: Int64, to parentId: Int64) async throws { try await sendJSON("PATCH", "/api/nodes/\(id)", ["parentId": parentId]) }
    func copy(_ id: Int64, to parentId: Int64) async throws { try await sendJSON("POST", "/api/nodes/\(id)/copy", ["parentId": parentId]) }
    func delete(_ id: Int64) async throws { try await send("DELETE", "/api/nodes/\(id)") }
    func setFavorite(_ id: Int64, _ fav: Bool) async throws { try await send(fav ? "POST" : "DELETE", "/api/nodes/\(id)/favorite") }
    func favorites() async throws -> [FileNode] { try await get("/api/favorites") }
    func recent() async throws -> [FileNode] { try await get("/api/recent") }
    /// Takes a file out of the person's Recent only; the file stays where it is (server 2.13+).
    func removeRecent(_ id: Int64) async throws { try await send("DELETE", "/api/recent/\(id)") }
    /// Empties the person's Recent; no file is touched (server 2.13+).
    func clearRecent() async throws { try await send("DELETE", "/api/recent") }
    /// The person opened this file in Cloudy's viewer: it goes to the top of Recent (server 2.8+; older servers answer
    /// 404). Best effort, never shown: sync, offline copies and backups don't call it.
    func noteOpened(_ id: Int64) { Task { try? await send("POST", "/api/nodes/\(id)/opened") } }
    /// Home: top folders, recent files, favorites (server 2.6+; older servers answer 404).
    func home() async throws -> HomeData { try await get("/api/home") }
    /// Every picture and video of the account, newest first by the date taken (server 2.6+). `after` = the previous
    /// page's `next`.
    func photos(after: String? = nil, limit: Int = 200) async throws -> PhotosPage {
        var path = "/api/photos?limit=\(limit)&tz=\(enc(TimeZone.current.identifier))"
        if let after { path += "&after=\(enc(after))" }
        return try await get(path)
    }
    /// The server's version, asked without signing in (`GET /status`).
    func serverStatus() async throws -> String? {
        struct Status: Decodable { var version: String? }
        let s: Status = try await get("/status")
        return s.version
    }
    func search(_ q: String) async throws -> [FileNode] { try await get("/api/search?q=\(enc(q))") }
    func sharedWithMe() async throws -> [FileNode] { try await get("/api/shares/incoming") }
    func sharedByMe() async throws -> [Share] { try await get("/api/shares/outgoing") }

    func trash() async throws -> [TrashItem] { try await get("/api/trash") }
    func restore(_ id: Int64) async throws { try await send("POST", "/api/trash/\(id)/restore") }
    func purge(_ id: Int64) async throws { try await send("DELETE", "/api/trash/\(id)") }
    func emptyTrash() async throws { try await send("DELETE", "/api/trash") }

    func createTextFile(_ parentId: Int64, _ name: String) async throws -> FileNode {
        try decode(await sendJSON("POST", "/api/nodes/\(parentId)/files", ["name": name, "content": ""]))
    }
    /// The file's text. `utf8` false: not valid UTF-8, a lossy decoding to read only (saving it would corrupt the file).
    func downloadText(_ id: Int64) async throws -> (text: String, utf8: Bool) {
        let data = try await send("GET", "/api/nodes/\(id)/download?inline")
        if let s = String(data: data, encoding: .utf8) { return (s, true) }
        return (String(data: data, encoding: .windowsCP1252) ?? String(decoding: data, as: UTF8.self), false)
    }
    /// `etag`: the version the editor opened. The server then answers 412 when someone saved a newer one meanwhile
    /// (or renamed, moved or deleted the file) instead of replacing it; nil saves over whatever is there.
    @discardableResult
    func saveText(_ id: Int64, _ text: String, etag: String? = nil) async throws -> FileNode {
        try decode(await send("PUT", "/api/nodes/\(id)/content", body: Data(text.utf8), contentType: "text/plain; charset=utf-8",
                              headers: (etag ?? "").isEmpty ? [:] : ["If-Match": "\"\(etag!)\""]))
    }

    // MARK: shares

    func shares(_ nodeId: Int64) async throws -> [Share] { try await get("/api/nodes/\(nodeId)/shares") }
    /// `expires`: last day the link works, until the end of that day where this iPhone is: sent with the phone's offset
    /// (a time without one was read in the server's zone, UTC in the container); `canEdit`: visitors may upload (folders only).
    func createLink(_ nodeId: Int64, password: String?, expires: Date?, canEdit: Bool) async throws -> Share {
        var b: [String: Any?] = ["type": "link"]
        if let password, !password.isEmpty { b["password"] = password }
        if let expires { b["expiresAt"] = Self.endOfDay(expires) }
        if canEdit { b["canEdit"] = true }
        return try decode(await sendJSON("POST", "/api/nodes/\(nodeId)/shares", b))
    }
    func shareWith(_ nodeId: Int64, target: String, group: Bool, canEdit: Bool) async throws {
        try await sendJSON("POST", "/api/nodes/\(nodeId)/shares", ["type": group ? "group" : "user", "shareWith": target, "canEdit": canEdit])
    }
    func deleteShare(_ id: Int64) async throws { try await send("DELETE", "/api/shares/\(id)") }
    /// `PATCH /api/shares/<id>` (the same call the web's sharing dialog makes): only the fields given change.
    /// `password`: "" removes it; `expires`: `.some(nil)` removes the date; `canEdit`: Can edit / Can view (people),
    /// uploads allowed (folder links).
    @discardableResult
    func updateShare(_ id: Int64, canEdit: Bool? = nil, password: String? = nil, expires: Date?? = nil) async throws -> Share {
        var b: [String: Any?] = [:]
        if let canEdit { b["canEdit"] = canEdit }
        if let password { b["password"] = password }
        // updateValue keeps a nil (sent as null = no date); assigning nil would drop the key.
        if let expires { b.updateValue(expires.map(Self.endOfDay) as Any?, forKey: "expiresAt") }
        return try decode(await sendJSON("PATCH", "/api/shares/\(id)", b))
    }
    /// The end of `day` where this iPhone is, with the phone's offset ("2026-12-31T23:59:59+04:00"): a time without
    /// one was read in the server's zone (UTC in the container).
    static func endOfDay(_ day: Date) -> String {
        let end = Calendar.current.date(bySettingHour: 23, minute: 59, second: 59, of: day) ?? day
        let iso = ISO8601DateFormatter()
        iso.timeZone = .current
        return iso.string(from: end)
    }
    func sharees(_ q: String) async throws -> Sharees { try await get("/api/sharees?q=\(enc(q))") }

    // MARK: profile pictures (server 1.20+)

    /// The version in the address makes it immutable: a new picture has a new address.
    func avatar(userId: String, version: String) async throws -> Data {
        try await send("GET", "/api/users/\(enc(userId))/avatar?v=\(enc(version))")
    }
    /// Stores `jpeg` as the signed-in user's picture; returns its new version.
    func setAvatar(_ jpeg: Data) async throws -> String {
        struct Answer: Decodable { var avatar: String }
        let answer: Answer = try decode(await send("PUT", "/api/me/avatar", body: jpeg, contentType: "image/jpeg"))
        return answer.avatar
    }
    func removeAvatar() async throws { _ = try await send("DELETE", "/api/me/avatar") }
    func publicURL(_ share: Share) -> URL? { share.url.flatMap { try? url($0) } }

    // MARK: transfer

    /// Downloads a file (folders come as ZIP) to `dest`, replacing it. `began`: handed the request's task as soon as it
    /// exists (any thread), so Transfers can show how far it got and cancel it.
    func download(_ id: Int64, to dest: URL, began: (@Sendable (URLSessionTask) -> Void)? = nil) async throws {
        let req = try request("GET", "/api/nodes/\(id)/download")
        let (tmp, res) = try await http.download(for: req, delegate: began.map(TaskBegan.init))
        if let h = res as? HTTPURLResponse, !(200..<300).contains(h.statusCode) {
            // (What was downloaded is the error's body: small when it is the server's.)
            let size = (try? tmp.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
            let body = size > 4096 ? nil : (try? Data(contentsOf: tmp)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            try? FileManager.default.removeItem(at: tmp)
            throw APIError(status: h.statusCode, message: String(localized: "Download failed (HTTP \(h.statusCode))"), said: body?["error"] is String)
        }
        if let h = res as? HTTPURLResponse, Self.isPage(h) {
            try? FileManager.default.removeItem(at: tmp)
            throw Self.stranger(h)
        }
        let fm = FileManager.default
        try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? fm.removeItem(at: dest)
        try fm.moveItem(at: tmp, to: dest)
    }

    /// Sends a file as the body of a request made elsewhere (photo backup: `PUT /api/nodes/<folder>/files/<name>`,
    /// safe to send twice), streamed from disk. The answer comes with its
    /// status: 200 says the server already had the file, 201 that it stored it.
    func sendFile(_ request: URLRequest, file: URL) async throws -> (data: Data, status: Int) {
        let (data, res) = try await http.upload(for: request, fromFile: file)
        try check(data, res, of: request)
        return (data, (res as? HTTPURLResponse)?.statusCode ?? 0)
    }

    /// Resumable chunked upload of a local file; returns the new node id (nil: the file arrived, but the response that
    /// would have named it was lost). A chunk whose response got lost (network drop, proxy 5xx, server restart) is
    /// retried from the offset the server reports, so a chunk it already stored is neither sent twice nor turned into an
    /// "Offset mismatch" failure.
    @discardableResult
    /// `keepBoth`: a file that appeared under that name meanwhile stays, the upload is stored as "name (2)" (server
    /// `onConflict: "rename"`; older servers ignore it and replace the file, keeping the old content as a version).
    func upload(_ parentId: Int64, name: String, file: URL, keepBoth: Bool = false,
                progress: @escaping (Int64, Int64) -> Void) async throws -> Int64? {
        try await uploadNode(parentId, name: name, file: file, keepBoth: keepBoth, progress: progress)?.id
    }

    /// `upload`, answering the stored file's id and the name it got ("name (2).ext" when `keepBoth` found the name
    /// taken); nil when the answer to the last chunk was lost but the file is stored.
    /// `started`: an upload of this file that the server may still know (from before the app ended or the sign-in was
    /// lost): it goes on where it was. `maybeThere`: the file may have arrived already, so its folder is looked through
    /// first and it is not stored twice. `began`: told the server's upload as soon as there is one.
    func uploadNode(_ parentId: Int64, name: String, file: URL, keepBoth: Bool = false, started: UploadSession? = nil,
                    maybeThere: Bool = false, began: ((UploadSession) -> Void)? = nil,
                    progress: @escaping (Int64, Int64) -> Void) async throws -> UploadedNode? {
        let size = (try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value ?? 0
        var going: (session: UploadSession, received: Int64)?
        if let started {
            do {
                let st: UploadStatus = try await get("/api/uploads/\(started.id)")
                if (0...size).contains(st.received) { going = (started, st.received) }
            } catch let e as APIError where e.status == 404 && e.said {
                // Stored, or forgotten: the folder tells.
            }
        }
        if going == nil, started != nil || maybeThere, let there = try await stored(parentId, name: name, file: file, size: size) {
            progress(size, size)
            return there
        }
        let s: UploadSession
        if let going { s = going.session } else {
            var body: [String: Any?] = ["parentId": parentId, "name": name, "size": size]
            if keepBoth { body["onConflict"] = "rename" }
            s = try decode(await sendJSON("POST", "/api/uploads", body))
            began?(s)
        }
        do {
            guard s.chunkSize > 0 else { throw Self.nonsense }
            let chunkSize = min(s.chunkSize, Self.maxChunk)
            let fh = try FileHandle(forReadingFrom: file)
            defer { try? fh.close() }
            var offset: Int64 = going?.received ?? 0
            var failures = 0
            while true {
                try Task.checkCancellation()
                try fh.seek(toOffset: UInt64(offset))
                let chunk: Chunk = chunksFromFile ? try Chunk(copying: fh, max: chunkSize) : .memory(try fh.read(upToCount: chunkSize) ?? Data())
                defer { chunk.discard() }
                let result: ChunkResult
                do {
                    result = try decode(await sendChunk(chunk, path: "/api/uploads/\(s.id)", offset: offset))
                    failures = 0
                } catch where API.isTransient(error) {
                    failures += 1
                    if failures > 5 { throw error }
                    try await Task.sleep(nanoseconds: UInt64(1 << failures) * 1_000_000_000)
                    // Continue from what the server actually has (the lost response may have been a success).
                    do {
                        let st: UploadStatus = try await get("/api/uploads/\(s.id)")
                        if (0...size).contains(st.received) { offset = st.received }
                    } catch let e as APIError where e.status == 404 && e.said && offset + chunk.count == size {
                        // The last chunk went through: the server finished the file and removed the upload. (Not on a 404
                        // of whatever else answers at this address: the file would count as stored, and its copy go.)
                        progress(size, size)
                        return nil
                    } catch {
                        // Status unknown (still offline): try the same chunk again.
                    }
                    continue
                }
                // It took the piece but has no more than before: the same would go out for ever.
                guard result.done || chunk.isEmpty || result.received > offset else { throw Self.nonsense }
                offset = result.received
                progress(offset, size)
                if result.done, let node = result.node { return node }
                if chunk.isEmpty { throw APIError(status: 0, message: String(localized: "File ended before the declared size")) }
            }
        } catch {
            // Cancelled or failed for good: let the server drop the partial upload now instead of a day later.
            let id = s.id
            Task.detached { try? await API.shared.send("DELETE", "/api/uploads/\(id)") }
            throw error
        }
    }

    /// This very file (name and content) when its folder has it already.
    private func stored(_ parentId: Int64, name: String, file: URL, size: Int64) async throws -> UploadedNode? {
        let children = try await node(parentId).children ?? []
        guard children.contains(where: { !$0.isDir && $0.size == size }) else { return nil }
        let hash = try await Task.detached(priority: .utility) { try Self.sha256(file) }.value
        // The server may still be working out the checksum of a file that has just arrived: looked again for a moment.
        for _ in 0..<3 {
            guard let found = await batchArrived([BatchFile(parentId: parentId, name: name, file: file)], sizes: [size], hashes: [hash]) else {
                throw URLError(.networkConnectionLost)
            }
            if let id = found[0] { return UploadedNode(id: id, name: name) }
        }
        return nil
    }

    private static func sha256(_ file: URL) throws -> String {
        let fh = try FileHandle(forReadingFrom: file)
        defer { try? fh.close() }
        var hash = SHA256()
        while let piece = try autoreleasepool(invoking: { try fh.read(upToCount: 1 << 20) }), !piece.isEmpty { hash.update(data: piece) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// Lets the server drop an upload that goes another way now.
    func dropUpload(_ id: String) { Task.detached { try? await API.shared.send("DELETE", "/api/uploads/\(id)") } }

    // MARK: many small files in one request (server 2.3+)

    /// One file of a batch: `file` is read, never changed or deleted here.
    struct BatchFile {
        let parentId: Int64
        let name: String
        let file: URL
    }

    /// The server's answer for one file of a batch: stored (its id), refused on its own (as its single upload would
    /// be), or unknown (the answer was lost and the file isn't in its folder): send it on its own.
    enum BatchResult {
        case stored(UploadedNode)
        case failed(APIError)
        case resend
    }

    /// The server answered 404 to a batch (older server, or a proxy that only lets the old routes through): from now on
    /// every file goes on its own. Kept until the extension or app ends.
    var batchUnavailable: Bool {
        get { lock.withLock { _batchUnavailable } }
        set { lock.withLock { _batchUnavailable = newValue } }
    }
    private var _batchUnavailable = false

    /// Tells whether a batch's body has gone out in full (by any of its tries), read at the moment it is asked: from then
    /// on the server may store it, so the batch must not be cancelled (its files arrive, like a single upload's last chunk).
    final class BatchControl: @unchecked Sendable {
        private let lock = NSLock()
        private var task: URLSessionTask?
        private var sent = false

        var everythingSent: Bool {
            lock.withLock {
                if !sent, let task, task.countOfBytesExpectedToSend > 0, task.countOfBytesSent >= task.countOfBytesExpectedToSend {
                    sent = true
                }
                return sent
            }
        }
        fileprivate func began(_ task: URLSessionTask) { lock.withLock { self.task = task } }
        fileprivate func markSent() { lock.withLock { sent = true } }
    }

    /// The batch limits to use, or nil when files must go one by one (`limits` from `/api/me`, absent on servers before 2.3).
    func batchLimits(_ limits: UploadBatch?) -> UploadBatch? {
        guard let limits, limits.files > 1, limits.bytes > 0, !batchUnavailable else { return nil }
        return limits
    }

    /// Sends `files` in one `POST /api/uploads/batch`: a JSON manifest, a newline, then the files' bytes back to back,
    /// written to a temporary file first and streamed from it (no copy of the files in memory; the extensions have
    /// little). Returns one result per file, in order. Throws when the request as a whole failed (none of it was stored):
    /// the caller then sends the files on their own. A 404 also sets `batchUnavailable`.
    /// A file of the same name stays: the new one becomes "name (2)" (`keepBoth`, as in `upload`).
    func uploadBatch(_ files: [BatchFile], control: BatchControl? = nil,
                     progress: @escaping (Int64, Int64) -> Void) async throws -> [BatchResult] {
        let fm = FileManager.default
        let body = fm.temporaryDirectory.appendingPathComponent("batch-" + UUID().uuidString)
        defer { try? fm.removeItem(at: body) }
        let sizes = try files.map { f in (try fm.attributesOfItem(atPath: f.file.path)[.size] as? NSNumber)?.int64Value ?? 0 }
        let manifest: [[String: Any]] = zip(files, sizes).map { f, size in
            ["parentId": f.parentId, "name": f.name, "size": size, "keepBoth": true]
        }
        // The batch's id: the same body sent again with it (its answer got lost) gets the first answer back from the
        // server instead of storing the files twice (server 2.3+; 32 characters of [A-Za-z0-9]).
        let batchId = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        let head = try JSONSerialization.data(withJSONObject: ["batch": batchId, "files": manifest])
        guard head.count <= 512 * 1024 else { throw APIError(status: 413, message: "Batch manifest too large") }
        fm.createFile(atPath: body.path, contents: nil)
        var hashes: [String] = []
        do {
            let out = try FileHandle(forWritingTo: body)
            defer { try? out.close() }
            try out.write(contentsOf: head)
            try out.write(contentsOf: Data([10]))
            for (f, size) in zip(files, sizes) {
                try Task.checkCancellation()
                let fh = try FileHandle(forReadingFrom: f.file)
                defer { try? fh.close() }
                var left = size
                var hash = SHA256()
                while left > 0 {
                    let piece = try autoreleasepool { try fh.read(upToCount: Int(min(1 << 20, left))) } ?? Data()
                    if piece.isEmpty { throw APIError(status: 0, message: String(localized: "File ended before the declared size")) }
                    try out.write(contentsOf: piece)
                    hash.update(data: piece)
                    left -= Int64(piece.count)
                }
                hashes.append(hash.finalize().map { String(format: "%02x", $0) }.joined())
            }
        }
        var req = try request("POST", "/api/uploads/batch")
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let data: Data
        var tries = 0
        while true {
            do {
                let (d, res) = try await http.upload(for: req, fromFile: body, delegate: SendProgress(progress, control))
                try check(d, res, of: req)
                data = d
                break
            } catch let e as APIError where e.status == 404 {
                batchUnavailable = true
                throw e
            } catch where API.batchRetry(error) && tries < 2 {
                // No answer, or the server was busy or failed: the same body with the same id, 1 s and then 2 s later.
                tries += 1
                try await Task.sleep(nanoseconds: UInt64(tries) * 1_000_000_000)
            } catch where API.answerMayBeLost(error) {
                // Still no answer after the tries: the server may have stored the files all the same (a proxy gave up
                // while it was still storing them). Last look in their folders before the caller sends them again.
                if let found = await batchArrived(files, sizes: sizes, hashes: hashes), found.contains(where: { $0 != nil }) {
                    return found.enumerated().map { i, id in id.map { .stored(UploadedNode(id: $0, name: files[i].name)) } ?? .resend }
                }
                throw error
            }
        }
        struct Answer: Decodable {
            struct Item: Decodable {
                var node: UploadedNode?
                var status: Int?
                var error: String?
            }
            var results: [Item]
        }
        let answer: Answer = try decode(data)
        return files.indices.map { i in
            guard i < answer.results.count else {
                return .failed(APIError(status: 0, message: String(localized: "Upload failed")))
            }
            let r = answer.results[i]
            if let node = r.node { return .stored(node) }
            return .failed(APIError(status: r.status ?? 0, message: r.error ?? String(localized: "Upload failed"), said: r.error != nil))
        }
    }

    /// Worth sending a batch again with the same id: no answer (connection broke, timed out), the server was busy
    /// (429, 503) or failed (5xx; not 507 "no space", which another try won't change).
    private static func batchRetry(_ error: Error) -> Bool {
        if let e = error as? URLError { return e.code != .cancelled }
        if let e = error as? APIError { return e.status == 429 || (e.status >= 500 && e.status != 507) }
        return false
    }

    /// A batch request failed in a way that can hide a success: the connection broke, or a proxy gave up waiting
    /// (502/504). Not a cancel, and not the server's own errors (a 500 or 503 from it stores none of the batch).
    private static func answerMayBeLost(_ error: Error) -> Bool {
        if let e = error as? URLError { return e.code != .cancelled }
        if let e = error as? APIError { return e.status == 502 || e.status == 504 }
        return false
    }

    /// After a lost answer: the id of each file found in its folder (the same content, under its name or the "name (n)"
    /// the server gives a second file of that name), nil for one not found; nil when the folders can't be read.
    /// A file that was already there with the same name and content counts as found: its content is on the server.
    private func batchArrived(_ files: [BatchFile], sizes: [Int64], hashes: [String]) async -> [Int64?]? {
        try? await Task.sleep(nanoseconds: 1_000_000_000) // let the server finish what it got
        var listings: [Int64: [FileNode]] = [:]
        for parent in Set(files.map(\.parentId)) {
            guard let listing = try? await node(parent) else { return nil }
            listings[parent] = listing.children ?? []
        }
        func key(_ s: String) -> String { s.precomposedStringWithCanonicalMapping.lowercased() }
        var taken = Set<Int64>()
        return files.indices.map { i in
            let name = key(files[i].name)
            let ext = (name as NSString).pathExtension
            let base = ext.isEmpty || (name as NSString).deletingPathExtension.isEmpty ? name : (name as NSString).deletingPathExtension
            let dotExt = base == name ? "" : "." + ext
            let match = listings[files[i].parentId]?.first { n in
                guard !n.isDir, !taken.contains(n.id), n.size == sizes[i], n.sha256 == hashes[i] else { return false }
                let k = key(n.name)
                if k == name { return true }
                // "base (n).ext"
                guard k.hasPrefix(base + " ("), k.hasSuffix(")" + dotExt) else { return false }
                let number = k.dropFirst(base.count + 2).dropLast(dotExt.count + 1)
                return !number.isEmpty && number.allSatisfy(\.isNumber)
            }
            if let match { taken.insert(match.id) }
            return match?.id
        }
    }

    /// Hands a request's task to `began` when it is created (a download's progress and cancel button in Transfers).
    private final class TaskBegan: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let began: @Sendable (URLSessionTask) -> Void
        init(_ began: @escaping @Sendable (URLSessionTask) -> Void) { self.began = began }
        func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) { began(task) }
    }

    /// Reports how much of a request body went out (the batch upload's progress).
    private final class SendProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let report: (Int64, Int64) -> Void
        let control: BatchControl?
        init(_ report: @escaping (Int64, Int64) -> Void, _ control: BatchControl?) {
            self.report = report
            self.control = control
        }
        func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) { control?.began(task) }
        func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                        totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
            if totalBytesExpectedToSend > 0, totalBytesSent >= totalBytesExpectedToSend { control?.markSent() }
            report(totalBytesSent, totalBytesExpectedToSend)
        }
    }

    /// One upload chunk: in memory, or (`chunksFromFile`) in a temporary file.
    private enum Chunk {
        case memory(Data)
        case file(URL, Int64)

        /// Copies up to `max` bytes from the handle's position to a temporary file, 1 MiB at a time.
        init(copying fh: FileHandle, max: Int) throws {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("chunk-" + UUID().uuidString)
            FileManager.default.createFile(atPath: url.path, contents: nil)
            var copied = 0
            do {
                let out = try FileHandle(forWritingTo: url)
                defer { try? out.close() }
                while copied < max {
                    let piece = try autoreleasepool { try fh.read(upToCount: min(1 << 20, max - copied)) } ?? Data()
                    if piece.isEmpty { break }
                    try out.write(contentsOf: piece)
                    copied += piece.count
                }
            } catch {
                try? FileManager.default.removeItem(at: url) // disk full or the source vanished: no leftover
                throw error
            }
            self = .file(url, Int64(copied))
        }

        var count: Int64 {
            switch self {
            case .memory(let d): Int64(d.count)
            case .file(_, let n): n
            }
        }
        var isEmpty: Bool { count == 0 }

        func discard() { if case .file(let url, _) = self { try? FileManager.default.removeItem(at: url) } }
    }

    private func sendChunk(_ chunk: Chunk, path: String, offset: Int64) async throws -> Data {
        switch chunk {
        case .memory(let data):
            return try await send("PUT", path, body: data, headers: ["Upload-Offset": String(offset)])
        case .file(let url, _):
            var req = try request("PUT", path)
            req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            req.setValue(String(offset), forHTTPHeaderField: "Upload-Offset")
            let (data, res) = try await http.upload(for: req, fromFile: url)
            try check(data, res, of: req)
            return data
        }
    }

    /// Worth retrying a chunk: the connection failed, the server/proxy was briefly unavailable, or the server is still
    /// busy with the previous attempt or stored more than we know (these two 409s, word for word from
    /// server/src/api/files.ts). Other 409s ("Target folder no longer exists") are final and keep the server's message.
    static func isTransient(_ error: Error) -> Bool {
        if let e = error as? URLError { return e.code != .cancelled }
        if let e = error as? APIError {
            if e.status == 409 { return e.message == "Offset mismatch" || e.message == "Chunk already in progress" }
            return e.status == 502 || e.status == 503 || e.status == 504
        }
        return false
    }

    // MARK: live updates (Server-Sent Events); returns when the stream ends

    /// `onOpen` runs once the server accepted the stream.
    func streamEvents(onOpen: () -> Void = {}, _ onEvent: (ChangeEvent) -> Void) async throws {
        var req = try request("GET", "/api/events")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 70 // the server pings every 25 s
        let (bytes, res) = try await http.bytes(for: req)
        if let h = res as? HTTPURLResponse, h.statusCode != 200 {
            var body = Data()
            for try await byte in bytes {
                body.append(byte)
                if body.count >= 4096 { break } // the server's own is small
            }
            throw Self.refusal(h, body)
        }
        if let h = res as? HTTPURLResponse, h.mimeType != "text/event-stream" { throw Self.stranger(h) }
        onOpen()
        var event = ""
        // `lines` skips blank lines, so each `data:` line (one JSON object) is dispatched on its own.
        for try await line in bytes.lines {
            if line.hasPrefix("event:") {
                event = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                if event == "change", let ev = try? decoder.decode(ChangeEvent.self, from: Data(line.dropFirst(5).utf8)) { onEvent(ev) }
                // Server 2.12+: a file opened on one of the person's devices; only their Recent changed.
                if event == "recent" { onEvent(ChangeEvent(folders: [], shares: false, recent: true)) }
                event = ""
            }
        }
    }
}

/// User-facing text for any error (server message, network problem, ATS block).
func errorText(_ error: Error) -> String {
    if let e = error as? URLError {
        switch e.code {
        case .appTransportSecurityRequiresSecureConnection:
            return String(localized: "This server needs an https:// address. Plain http:// only works on your local network.")
        case .notConnectedToInternet: return String(localized: "You're offline")
        case .cannotFindHost, .cannotConnectToHost, .timedOut: return String(localized: "Can't reach the server")
        case .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot, .secureConnectionFailed:
            return String(localized: "The server's HTTPS certificate isn't trusted")
        default: break
        }
    }
    return error.localizedDescription
}
