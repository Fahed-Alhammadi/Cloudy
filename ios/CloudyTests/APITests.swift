import CryptoKit
import FileProvider
import LinkPresentation
import Network
import QuickLook
import XCTest
@testable import Cloudy

/// A small web server on this iPhone that answers what a test wants and notes what it was asked.
private final class TinyServer: @unchecked Sendable {
    struct Request { var method = "", path = "", headers: [String: String] = [:], body = Data() }
    typealias Answer = (Request) -> (status: Int, headers: [String: String], body: String)

    private let listener: NWListener
    private let queue = DispatchQueue(label: "TinyServer")
    private let lock = NSLock()
    private var seen: [Request] = []
    private var answer: Answer = { _ in (500, [:], "") }
    var requests: [Request] { lock.withLock { seen } }
    var port: UInt16 { listener.port!.rawValue }
    var address: String { "http://127.0.0.1:\(port)" }

    init() throws {
        listener = try NWListener(using: .tcp, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [weak self] c in
            guard let self else { return }
            c.start(queue: queue)
            read(c, Data())
        }
        listener.start(queue: queue)
        guard ready.wait(timeout: .now() + 10) == .success else { throw URLError(.cannotConnectToHost) }
    }

    func stop() { listener.cancel() }
    func answers(_ a: @escaping Answer) { lock.withLock { answer = a; seen = [] } }

    private func read(_ c: NWConnection, _ sofar: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, end, error in
            guard let self else { return }
            var all = sofar
            all.append(data ?? Data())
            if let r = Self.parse(all) {
                let a = lock.withLock { self.seen.append(r); return self.answer }(r)
                var head = "HTTP/1.1 \(a.status) X\r\nContent-Length: \(a.body.utf8.count)\r\nConnection: close\r\n"
                for (k, v) in a.headers { head += "\(k): \(v)\r\n" }
                c.send(content: Data((head + "\r\n" + a.body).utf8), isComplete: true, completion: .contentProcessed { _ in c.cancel() })
            } else if end || error != nil { c.cancel() } else { read(c, all) }
        }
    }

    private static func parse(_ d: Data) -> Request? {
        guard let split = d.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let lines = String(decoding: d[..<split.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        var r = Request(method: String(first[0]), path: String(first[1]))
        for l in lines.dropFirst() {
            let p = l.split(separator: ":", maxSplits: 1)
            r.headers[p[0].lowercased()] = p[1].trimmingCharacters(in: .whitespaces)
        }
        r.body = Data(d[split.upperBound...])
        return r.body.count >= Int(r.headers["content-length"] ?? "0")! ? r : nil
    }
}

final class APITests: XCTestCase {
    private var server: TinyServer!
    private var api: API!

    override func setUpWithError() throws {
        server = try TinyServer()
        api = API()
        api.server = server.address
        api.token = "token"
    }
    override func tearDown() { server.stop() }

    private func refused(_ work: () async throws -> Void, _ why: String = "", line: UInt = #line) async -> APIError? {
        do { try await work() } catch let e as APIError { return e } catch { XCTFail("\(error) \(why)", line: line); return nil }
        XCTFail("not refused \(why)", line: line)
        return nil
    }

    private func file(_ size: Int) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data(count: size).write(to: url)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    // MARK: 401 and 404

    func testSignedOutOnlyOnTheServersWord() async throws {
        var signedOut = 0
        api.onUnauthorized = { signedOut += 1 }
        server.answers { _ in (401, [:], "<html>Welcome to the hotel</html>") }
        var e = await refused { _ = try await self.api.me() }
        XCTAssertEqual(e?.said, false)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(signedOut, 0)
        server.answers { _ in (401, [:], #"{"error":"Not logged in"}"#) }
        e = await refused { _ = try await self.api.me() }
        XCTAssertEqual(e?.said, true)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(signedOut, 1)
    }

    /// A 401 that comes late belongs to the sign-in the request was sent with, not to the one of now.
    func testALateRefusalOfAnOldSignInDoesNotEndTheNewOne() async throws {
        var signedOut = 0
        api.onUnauthorized = { signedOut += 1 }
        let f = try file(10)
        let works: [() async throws -> Void] = [
            { _ = try await self.api.me() },
            { _ = try await self.api.uploadBatch([.init(parentId: 1, name: "a", file: f)]) { _, _ in } },
            { _ = try await self.api.sendFile(try XCTUnwrap(BackupPlan.destination(server: self.server.address, token: "old", folder: 1, name: "a", alt: nil, wifiOnly: false)), file: f) },
        ]
        for (i, work) in works.enumerated() {
            for next in ["new", nil] {
                api.token = "old"
                // Signed out (and in again) while the server was thinking.
                server.answers { _ in self.api.token = next; return (401, [:], #"{"error":"Not logged in"}"#) }
                let e = await refused(work, "\(i)")
                XCTAssertEqual(e?.said, true)
            }
        }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(signedOut, 0)
        // The sign-in of now refused: signed out, whichever way the request went.
        server.answers { _ in (401, [:], #"{"error":"Not logged in"}"#) }
        for (i, work) in works.enumerated() {
            api.token = "old"
            _ = await refused(work, "\(i)")
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(signedOut, i + 1)
        }
    }

    // MARK: the share sheet and the Files app

    private func answer(_ status: Int, said: Bool) -> APIError { APIError(status: status, message: "x", said: said) }

    /// Only Cloudy's own refusal gives one file up, or ends the upload as a whole.
    func testTheShareSheetGivesNothingUpOnAStrangersWord() {
        for status in [400, 409, 415, 422] {
            XCTAssertTrue(answer(status, said: true).refusesOneFile, "\(status)")
            XCTAssertFalse(answer(status, said: false).refusesOneFile, "\(status)")
        }
        // Too large is also said by a proxy in front of the server, and it means just that.
        XCTAssertTrue(answer(413, said: false).refusesOneFile)
        for status in [401, 403, 404, 500, 507] { XCTAssertFalse(answer(status, said: true).refusesOneFile, "\(status)") }
        for status in [401, 403, 507] {
            XCTAssertTrue(answer(status, said: true).refusesAll, "\(status)")
            XCTAssertFalse(answer(status, said: false).refusesAll, "\(status)")
        }
        XCTAssertFalse(answer(400, said: true).refusesAll)
    }

    /// A folder is made anew, or taken for the one made before, only when Cloudy says that the name is taken.
    func testAStrangers409MakesNoSecondFolder() async throws {
        server.answers { _ in (409, [:], "<html>nginx</html>") }
        var asked: [String?] = []
        let task = Task { try await self.api.makeShared("Trip", in: 1, inside: false, asked: nil) { asked.append($0) } }
        let end = Task { try await Task.sleep(for: .seconds(5)); task.cancel() }
        let e = await refused { _ = try await task.value }
        end.cancel()
        XCTAssertEqual(e?.said, false)
        XCTAssertEqual(server.requests.count, 1)
        XCTAssertEqual(asked, ["Trip"]) // still open whether it was made
    }

    /// What the Files app is told: "not allowed", "name taken" and "full" only in Cloudy's own words, else "try later".
    func testTheFilesAppHearsOnlyCloudy() {
        func code(_ status: Int, _ said: Bool) -> String {
            let e = providerError(answer(status, said: said)) as NSError
            return "\(e.domain == NSFileProviderErrorDomain ? "" : e.domain + " ")\(e.code)"
        }
        let later = "\(NSFileProviderError.Code.serverUnreachable.rawValue)"
        for status in [401, 403, 404, 409, 507] {
            XCTAssertEqual(code(status, false), later, "\(status)")
            XCTAssertNotEqual(code(status, true), later, "\(status)")
        }
        XCTAssertNotEqual(code(413, false), later) // a proxy's "too large" counts
        XCTAssertTrue(answer(403, said: true).isReadOnly)
        XCTAssertFalse(answer(403, said: false).isReadOnly)
    }

    func testTheLiveStreamTellsWhoRefusedIt() async {
        server.answers { _ in (404, [:], "<html>nginx</html>") }
        var e = await refused { try await self.api.streamEvents { _ in } }
        XCTAssertEqual(e?.said, false)
        server.answers { _ in (404, [:], #"{"error":"Not found"}"#) }
        e = await refused { try await self.api.streamEvents { _ in } }
        XCTAssertEqual(e?.said, true)
    }

    /// The answer to the last piece is lost and something else answers from then on: its 404 does not mean "stored".
    func testAStrangers404IsNotAStoredFile() async throws {
        for body in ["<html>nginx</html>", #"{"error":"Not found"}"#] {
            let ours = body.hasPrefix("{")
            server.answers { r in
                switch r.method {
                case "POST": (200, [:], #"{"id":"u","chunkSize":1000}"#)
                case "PUT": (502, [:], "")
                case "GET": (404, [:], body)
                default: (200, [:], "{}")
                }
            }
            let f = try file(10)
            // Tried again for as long as it is not known: a look after two tries is enough here.
            let task = Task { try await self.api.uploadNode(1, name: "a", file: f) { _, _ in } }
            let end = Task { try await Task.sleep(for: .seconds(9)); task.cancel() }
            let result = await task.result
            end.cancel()
            if ours { XCTAssertNoThrow(try result.get()) } else { XCTAssertThrowsError(try result.get()) }
        }
    }

    // MARK: redirects

    func testNothingIsSentToAnotherAddress() async throws {
        let other = try TinyServer()
        defer { other.stop() }
        let f = try file(10)
        for host in ["localhost", "127.0.0.1"] {
            for status in [301, 302, 303, 307, 308] {
                let why = "\(status) \(host)"
                let to = "http://\(host):\(other.port)"
                other.answers { _ in (200, [:], "{}") }
                server.answers { _ in (status, ["Location": to + "/x?y=1"], "") }
                let e = await refused({ _ = try await self.api.login(server: self.server.address, user: "sarah", password: "secret", code: nil) }, why)
                XCTAssertEqual(e?.status, status)
                XCTAssertEqual(e?.said, false)
                XCTAssertTrue(e?.message.contains("redirects to \(to). ") == true, e?.message ?? "")
                _ = await refused({ _ = try await self.api.signInWithCode(server: self.server.address, code: "c", verifier: "v") }, why)
                _ = await refused({ _ = try await self.api.me() }, why)
                // The other ways a request goes out: streamed, from a file, to a file, many files at once.
                _ = await refused({ try await self.api.streamEvents { _ in } }, why)
                _ = await refused({ try await self.api.download(1, to: f.appendingPathExtension("down")) { _ in } }, why)
                _ = await refused({ _ = try await self.api.uploadBatch([.init(parentId: 1, name: "a", file: f)]) { _, _ in } }, why)
                let put = try XCTUnwrap(BackupPlan.destination(server: self.server.address, token: "t", folder: 1, name: "a", alt: nil, wifiOnly: false))
                _ = await refused({ _ = try await self.api.sendFile(put, file: f) }, why)
                XCTAssertEqual(other.requests.map { "\($0.method) \($0.path) \(String(decoding: $0.body, as: UTF8.self))" }, [], why)
            }
        }
    }

    // MARK: pieces

    /// `received`: what the server says it has after a piece of so many bytes at an offset.
    private func uploads(chunkSize: Int, size: Int, received: @escaping (Int, Int) -> Int = { $0 + $1 }) {
        server.answers { r in
            switch r.method {
            case "POST": return (200, [:], #"{"id":"u","chunkSize":\#(chunkSize)}"#)
            case "PUT":
                let now = received(Int(r.headers["upload-offset"]!)!, r.body.count)
                return (200, [:], now >= size ? #"{"received":\#(now),"done":true,"node":{"id":9,"name":"a"}}"# : #"{"received":\#(now),"done":false}"#)
            default: return (200, [:], "{}")
            }
        }
    }
    private var pieces: [Int] { server.requests.filter { $0.method == "PUT" }.map(\.body.count) }

    func testThePieceSizeHasALimit() async throws {
        for fromFile in [false, true] {
            api.chunksFromFile = fromFile
            uploads(chunkSize: 1000, size: 2500)
            let small = try await api.upload(1, name: "a", file: file(2500)) { _, _ in }
            XCTAssertEqual(small, 9)
            XCTAssertEqual(pieces, [1000, 1000, 500])
            uploads(chunkSize: .max, size: 65 << 20)
            _ = try await api.upload(1, name: "a", file: file(65 << 20)) { _, _ in }
            XCTAssertEqual(pieces, [64 << 20, 1 << 20])
        }
    }

    func testAPieceSizeOfNothingIsRefused() async throws {
        for size in [0, -1] {
            uploads(chunkSize: size, size: 10)
            let f = try file(10)
            let e = await refused { _ = try await self.api.upload(1, name: "a", file: f) { _, _ in } }
            XCTAssertEqual(e?.said, true)
            XCTAssertEqual(pieces, [])
        }
    }

    func testAnUploadThatDoesNotAdvanceFails() async throws {
        let f = try file(5000)
        for received in [{ at, _ in at }, { _, _ in -1 }] as [(Int, Int) -> Int] {
            uploads(chunkSize: 1000, size: 5000, received: received)
            let task = Task { try await self.api.upload(1, name: "a", file: f) { _, _ in } }
            let end = Task { try await Task.sleep(for: .seconds(5)); task.cancel() } // it went on for ever
            let e = await refused { _ = try await task.value }
            end.cancel()
            XCTAssertEqual(e?.said, true)
            XCTAssertEqual(pieces.count, 1)
        }
    }

    // MARK: going on with an upload of before

    /// `has`: what the server still has of the upload (nil: it does not know it); `folder`: the files in the folder.
    private func goOn(has: Int?, folder: String = "[]", size: Int = 2500) async throws -> (id: Int64?, began: [String]) {
        server.answers { r in
            switch (r.method, r.path) {
            case ("GET", "/api/uploads/old"): return has.map { (200, [:], #"{"received":\#($0),"size":\#(size)}"#) } ?? (404, [:], #"{"error":"Not found"}"#)
            case ("GET", _): return (200, [:], #"{"node":{"id":1,"name":"d","isDir":true},"perm":"owner","children":\#(folder)}"#)
            case ("POST", _): return (200, [:], #"{"id":"new","chunkSize":1000}"#)
            case ("PUT", _):
                let now = Int(r.headers["upload-offset"]!)! + r.body.count
                return (200, [:], now >= size ? #"{"received":\#(now),"done":true,"node":{"id":9,"name":"a"}}"# : #"{"received":\#(now),"done":false}"#)
            default: return (200, [:], "{}")
            }
        }
        var began: [String] = []
        let node = try await api.uploadNode(1, name: "a", file: file(size), keepBoth: true, started: .init(id: "old", chunkSize: 1000),
                                            began: { began.append($0.id) }) { _, _ in }
        return (node?.id, began)
    }

    func testAnUploadGoesOnWhereTheServerHasIt() async throws {
        let r = try await goOn(has: 2000)
        XCTAssertEqual(r.id, 9)
        XCTAssertEqual(pieces, [500])
        XCTAssertEqual(r.began, []) // the same one
        // All of it had arrived, only the end was missing.
        let end = try await goOn(has: 2500)
        XCTAssertEqual(end.id, 9)
        XCTAssertEqual(pieces, [0])
    }

    func testAForgottenUploadBeginsAnew() async throws {
        let r = try await goOn(has: nil, folder: #"[{"id":4,"name":"a","isDir":false,"size":2500,"sha256":"other"}]"#)
        XCTAssertEqual(r.id, 9)
        XCTAssertEqual(pieces, [1000, 1000, 500])
        XCTAssertEqual(r.began, ["new"])
    }

    func testAFileThatHadArrivedIsNotStoredTwice() async throws {
        let hash = SHA256.hash(data: Data(count: 2500)).map { String(format: "%02x", $0) }.joined()
        let r = try await goOn(has: nil, folder: #"[{"id":5,"name":"a (2)","isDir":false,"size":2500,"sha256":"\#(hash)"}]"#)
        XCTAssertEqual(r.id, 5)
        XCTAssertFalse(server.requests.contains { $0.method == "POST" || $0.method == "PUT" })
    }

    func testAnEmptyFileArrives() async throws {
        uploads(chunkSize: 1000, size: 0)
        let id = try await api.upload(1, name: "a", file: file(0)) { _, _ in }
        XCTAssertEqual(id, 9)
    }

    // MARK: what is not Cloudy

    private let page = "<html>Welcome to the hotel</html>"

    func testOnlyCloudysOwnAnswersCount() async throws {
        for status in [200, 302, 401, 403, 404, 500] {
            server.answers { _ in (status, ["Content-Type": "text/html"], self.page) }
            for (what, call) in [("list", { _ = try await self.api.home() }), ("delete", { try await self.api.delete(1) }),
                                 ("events", { try await self.api.streamEvents(onOpen: { XCTFail("open at \(status)") }) { _ in } }),
                                 ("download", { try await self.api.download(1, to: FileManager.default.temporaryDirectory.appendingPathComponent("x-\(status)")) })] as [(String, () async throws -> Void)] {
                let e = await refused(call, "\(what) \(status)")
                XCTAssertEqual(e?.said, false, "\(what) \(status)")
                XCTAssertTrue(e.map(serverUnreachable) ?? false, "\(what) \(status)")
            }
        }
    }

    func testOnlyAnEventStreamIsOpen() async throws {
        var open = 0
        server.answers { _ in (200, ["Content-Type": "application/json"], "{}") }
        _ = await refused { try await self.api.streamEvents(onOpen: { open += 1 }) { _ in } }
        XCTAssertEqual(open, 0)
        server.answers { _ in (200, ["Content-Type": "text/event-stream; charset=utf-8"], "retry: 5000\n\n") }
        try await api.streamEvents(onOpen: { open += 1 }) { _ in }
        XCTAssertEqual(open, 1)
    }

    func testATextFileMayBeAnything() async throws {
        server.answers { _ in (200, ["Content-Type": "text/plain; charset=utf-8"], self.page) }
        let text = try await api.downloadText(1).text
        XCTAssertEqual(text, page)
        // A web page of the user's, as servers before 2.0 send it.
        server.answers { _ in (200, ["Content-Type": "text/html", "Content-Disposition": "attachment; filename=\"a.html\""], self.page) }
        let to = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: to) }
        try await api.download(1, to: to)
        XCTAssertEqual(try String(contentsOf: to, encoding: .utf8), page)
        let again = try await api.downloadText(1).text
        XCTAssertEqual(again, page)
        server.answers { _ in (204, [:], "") }
        try await api.delete(1)
    }
}

final class ShownNameTests: XCTestCase {
    func testAccountWithoutAProfileIsNotKnownYet() {
        XCTAssertNil(User(id: "").knownId)
        XCTAssertEqual(User(id: "sarah").knownId, "sarah")
    }

    func testANameCannotDisguiseItselfWhereItIsShown() {
        XCTAssertEqual(shownName("photo\u{202E}gpj.exe"), "photo\u{FFFD}gpj.exe")
        for c in Array(0x202A...0x202E) + Array(0x2066...0x2069) {
            XCTAssertEqual(shownName("a\(Character(UnicodeScalar(UInt32(c))!))b"), "a\u{FFFD}b")
        }
        // Everything else stays as it is: Arabic, emoji (with their joiners) and accents.
        for name in ["صورة.jpg", "👩\u{200D}👧.png", "L'été.txt", ""] { XCTAssertEqual(shownName(name), name) }
        // Inside a sentence the app's own marks around the name stay.
        XCTAssertEqual(isolated("a\u{2069}b"), "\u{2068}a\u{FFFD}b\u{2069}")
    }

    /// Quick Look writes the name on its own page for a file it can't show.
    func testQuickLookIsGivenTheShownName() {
        let url = URL(fileURLWithPath: "/tmp/photo\u{202E}gpj.exe")
        let item = QuickLookView(url: url).makeCoordinator().previewController(QLPreviewController(), previewItemAt: 0)
        XCTAssertEqual(item.previewItemTitle, "photo\u{FFFD}gpj.exe")
        XCTAssertEqual(item.previewItemURL, url)
    }

    /// "Send a Copy": the head of iOS's share sheet has the shown name, the file that goes out its own.
    func testTheShareSheetIsGivenTheShownName() throws {
        let url = URL(fileURLWithPath: "/tmp/photo\u{202E}gpj.exe"), plain = URL(fileURLWithPath: "/tmp/photo.jpg")
        let sheet = UIActivityViewController(activityItems: [], applicationActivities: nil)
        let item = try XCTUnwrap(ActivityView.item(url) as? UIActivityItemSource)
        XCTAssertEqual(item.activityViewControllerLinkMetadata?(sheet)?.title, "photo\u{FFFD}gpj.exe")
        XCTAssertEqual(item.activityViewController(sheet, itemForActivityType: nil) as? URL, url)
        XCTAssertEqual(item.activityViewControllerPlaceholderItem(sheet) as? URL, url)
        XCTAssertEqual(ActivityView.item(plain) as? URL, plain)
    }
}
