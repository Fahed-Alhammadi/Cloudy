import XCTest
@testable import Cloudy

/// What the answer to an upload means that iOS sent by itself: nobody looks at it, so it must not be misread.
final class BackgroundUploadsTests: XCTestCase {
    private func result(_ status: Int?, _ body: String = "") -> String {
        switch BackgroundUploads.result(status: status, body: Data(body.utf8)) {
        case .stored(let node, let new): "stored \(node?.id ?? 0) \(new)"
        case .refused(let e): "refused \(e.status)"
        case .tooLarge: "too large"
        case .again: "again"
        }
    }

    func testStored() {
        XCTAssertEqual(result(201, #"{"id":5,"name":"a.jpg","isDir":false,"size":3}"#), "stored 5 true")
        XCTAssertEqual(result(200, #"{"id":5,"name":"a.jpg"}"#), "stored 5 false")
    }

    func testASignInPageIsNotTheServer() {
        XCTAssertEqual(result(200, "<html>Welcome to the hotel</html>"), "again")
        XCTAssertEqual(result(404, "<html>nginx</html>"), "again")
        XCTAssertEqual(result(403, ""), "again")
    }

    func testRefusedOnlyOnTheServersWord() {
        XCTAssertEqual(result(403, #"{"error":"Read-only"}"#), "refused 403")
        XCTAssertEqual(result(409, #"{"error":"Target folder no longer exists"}"#), "refused 409")
        XCTAssertEqual(result(507, #"{"error":"No space"}"#), "refused 507")
    }

    func testTriedAgain() {
        XCTAssertEqual(result(nil), "again")
        XCTAssertEqual(result(401, #"{"error":"Not logged in"}"#), "again")
        XCTAssertEqual(result(429, #"{"error":"Too many"}"#), "again")
        XCTAssertEqual(result(503, #"{"error":"Busy"}"#), "again")
    }

    func testTooLargeForAProxy() { XCTAssertEqual(result(413, "<html>nginx</html>"), "too large") }

    func testSameServer() {
        XCTAssertEqual(sameServer("https://Cloud.Example.com/"), "https://cloud.example.com")
        XCTAssertNotEqual(sameServer("https://a.example.com"), sameServer("http://a.example.com"))
    }
}

/// A picked file is kept with its note from the start, so that an app that ends loses nothing.
final class KeptUploadsTests: XCTestCase {
    private func job() -> BackgroundUploads.Job { .init(parentId: 7, name: "a.txt", size: 3, photo: nil, server: "https://a.example.com", user: "u") }

    func testAPickedFileIsKeptWithItsNote() throws {
        let job = job()
        let picked = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("abc".utf8).write(to: picked)
        let kept = try XCTUnwrap(BackgroundUploads.keep(job, file: picked))
        defer { try? FileManager.default.removeItem(at: kept.deletingLastPathComponent()) }
        XCTAssertEqual(try Data(contentsOf: kept), Data("abc".utf8))
        XCTAssertFalse(FileManager.default.fileExists(atPath: picked.path))
        let note = try Data(contentsOf: kept.deletingLastPathComponent().appendingPathComponent("job.json"))
        XCTAssertEqual(try JSONDecoder().decode(BackgroundUploads.Job.self, from: note), job)
    }

    func testNothingStaysWhenTheFileIsGone() {
        let job = job()
        XCTAssertNil(BackgroundUploads.keep(job, file: URL(fileURLWithPath: "/nowhere/at/all")))
        XCTAssertFalse(FileManager.default.fileExists(atPath: BackgroundUploads.file(job.id).deletingLastPathComponent().path))
    }

    /// Notes written before there was `handed`.
    func testAnOlderNoteIsRead() throws {
        let old = #"{"id":"6F9619FF-8B86-D011-B42D-00C04FC964FF","parentId":7,"name":"a","size":3,"server":"s","user":"u","tries":0}"#
        XCTAssertNil(try JSONDecoder().decode(BackgroundUploads.Job.self, from: Data(old.utf8)).handed)
    }
}

/// What the share sheet leaves for the app when iOS ends it.
final class SharePlanTests: XCTestCase {
    func testAPlanIsReadBackAndTellsWhetherTheSheetLives() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("share-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        XCTAssertFalse(SharePlan.exists(dir)) // Upload was not tapped: nothing is sent
        let plan = SharePlan(server: "https://a.example.com", target: 5, folders: [.init(key: "k", name: "Trip", parent: nil, id: 9, asked: nil)],
                             files: [.init(path: "in-1/Trip/a.jpg", name: "a.jpg", size: 3, folder: "k")])
        plan.write(dir)
        XCTAssertEqual(SharePlan.read(dir), plan)
        XCTAssertLessThan(Date().timeIntervalSince(SharePlan.lastSign(dir)), 5)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -60)],
                                              ofItemAtPath: dir.appendingPathComponent(".cloudy-share-plan-7c1e.json").path)
        XCTAssertGreaterThan(Date().timeIntervalSince(SharePlan.lastSign(dir)), SharePlan.silence)
        SharePlan.alive(dir)
        XCTAssertLessThan(Date().timeIntervalSince(SharePlan.lastSign(dir)), 5)
    }
}

/// Uploads that wait when the server ends the sign-in: they go on for the same account, and are nobody else's.
@MainActor
final class WaitingUploadsTests: XCTestCase {
    private let here = "https://a.example.com"

    override func setUp() async throws { clear() }
    override func tearDown() async throws { clear() }
    private func clear() {
        BackgroundUploads.shared.signedOut()
        ShareLeftovers.signedOut()
    }

    @discardableResult
    private func kept(_ name: String = "a.txt", user: String = "sarah", server: String? = nil, photo: String? = nil) throws -> UUID {
        let job = BackgroundUploads.Job(parentId: 7, name: name, size: 3, photo: photo, server: server ?? here, user: user)
        let picked = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("abc".utf8).write(to: picked)
        XCTAssertNotNil(BackgroundUploads.keep(job, file: picked))
        return job.id
    }

    private func isThere(_ id: UUID) -> Bool { FileManager.default.fileExists(atPath: BackgroundUploads.file(id).path) }

    private func leftover(user: String?, server: String? = nil, planned: Bool = true) throws -> URL {
        let dir = SharePlan.directory.appendingPathComponent("share-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if planned {
            SharePlan(server: server ?? here, user: user, target: 1, folders: [],
                      files: [.init(path: "a", name: "a", size: 1), .init(path: "b", name: "b", size: 1)]).write(dir)
        }
        return dir
    }
    private func isThere(_ dir: URL) -> Bool { FileManager.default.fileExists(atPath: dir.path) }

    func testThePickedFilesStayWhenTheServerEndsTheSignIn() throws {
        let file = try kept(), photo = try kept(photo: "p|1")
        XCTAssertEqual(BackgroundUploads.count, 1)
        BackgroundUploads.shared.signedOut(keeping: true)
        XCTAssertTrue(isThere(file))
        XCTAssertFalse(isThere(photo)) // it is in the photo library still
        XCTAssertEqual(BackgroundUploads.count, 1)
    }

    func testNothingStaysWhenTheUserSignsOut() throws {
        let file = try kept(), dir = try leftover(user: "sarah")
        BackgroundUploads.shared.signedOut()
        ShareLeftovers.signedOut()
        XCTAssertFalse(isThere(file))
        XCTAssertFalse(isThere(dir))
        XCTAssertEqual(BackgroundUploads.count + ShareLeftovers.count, 0)
    }

    func testAnotherAccountFindsNothing() throws {
        for (user, server, stays) in [("sarah", here, true), ("sarah", "HTTPS://A.example.com:443/", true), ("sarah", "http://a.example.com", true),
                                      ("daniel", here, false), ("sarah", "https://b.example.com", false), ("sarah", here + ":8443", false)] {
            let file = try kept(), dir = try leftover(user: "sarah")
            BackgroundUploads.forget(exceptOf: user, at: server)
            ShareLeftovers.forget(exceptOf: user, at: server)
            XCTAssertEqual(isThere(file), stays, "\(user) \(server)")
            XCTAssertEqual(isThere(dir), stays, "\(user) \(server)")
            clear()
        }
    }

    func testWhatTheShareSheetLeftWaitsWithItsOwner() throws {
        // Written by an earlier version, which did not note whose it is: the account's that was signed in.
        let old = try leftover(user: nil), untapped = try leftover(user: nil, planned: false)
        let at = SharePlan.lastSign(old)
        ShareLeftovers.signedOut(keeping: true, user: "sarah")
        XCTAssertEqual(SharePlan.read(old)?.user, "sarah")
        XCTAssertEqual(SharePlan.lastSign(old).timeIntervalSince(at), 0, accuracy: 0.01)
        XCTAssertFalse(isThere(untapped)) // Upload was not tapped
        XCTAssertEqual(ShareLeftovers.count, 2)
        ShareLeftovers.forget(exceptOf: "daniel", at: here)
        XCTAssertFalse(isThere(old))
    }

    /// The server ended the sign-in and the saved profile could not be read.
    func testTheShareSheetsFilesStayWhenNobodyKnowsWhoWasSignedIn() throws {
        let hers = try leftover(user: "sarah"), nobodys = try leftover(user: nil), untapped = try leftover(user: nil, planned: false)
        ShareLeftovers.signedOut(keeping: true, user: nil)
        XCTAssertEqual(SharePlan.read(hers)?.user, "sarah")
        // Neither deleted nor given to whoever signs in next.
        for user in ["sarah", "daniel"] {
            ShareLeftovers.forget(exceptOf: user, at: here)
            XCTAssertEqual(SharePlan.read(nobodys)?.belongs(to: user, at: here), false)
        }
        ShareLeftovers.forget(exceptOf: "sarah", at: "https://b.example.com")
        XCTAssertFalse(isThere(nobodys))
        XCTAssertFalse(isThere(untapped))
    }

    /// The id noted for the share sheet tells whose they are when the saved profile can't.
    func testTheNotedIdTellsWhoWasSignedIn() throws {
        Session.shared.update(User(id: ""))
        Session.sharedDefaults.set("sarah", forKey: SharePlan.userKey)
        let old = try leftover(user: nil)
        Session.shared.signOut(.byServer)
        XCTAssertEqual(SharePlan.read(old)?.user, "sarah")
    }

    /// The account's id was not known when they were picked (the saved profile was missing).
    func testFilesPickedBeforeTheProfileWasKnownStayTheirs() throws {
        defer { Session.shared.signOut() }
        Session.shared.update(User(id: ""))
        let file = try kept(user: "", server: Session.shared.server)
        Session.shared.update(User(id: "sarah", rootId: 1))
        XCTAssertEqual(BackgroundUploads.owner(file), "sarah")
    }

    func testFilesOfAnUnknownOwnerAreNobodyElses() throws {
        let file = try kept(user: "")
        BackgroundUploads.shared.signedOut(keeping: true, user: nil)
        for user in ["daniel", "sarah"] {
            BackgroundUploads.forget(exceptOf: user, at: here)
            XCTAssertTrue(isThere(file))
            BackgroundUploads.claim(for: user, at: here) // only what was picked in the sign-in of now
            XCTAssertNotEqual(BackgroundUploads.owner(file), user)
        }
        let known = try kept(user: "")
        BackgroundUploads.shared.signedOut(keeping: true, user: "sarah")
        XCTAssertEqual(BackgroundUploads.owner(known), "sarah")
    }

    /// The marker of a sign-in may be missing: a file here is always of this installation.
    func testTheStartDeletesNoPickedFile() async throws {
        let marker = URL.applicationSupportDirectory.appendingPathComponent("signed-in-once")
        try? FileManager.default.removeItem(at: marker)
        let file = try kept()
        BackgroundUploads.shared.start()
        try await Task.sleep(for: .seconds(1))
        XCTAssertTrue(isThere(file))
    }

    /// A large file is still being copied, or a photo still comes from iCloud, when the sign-in ends.
    func testAFileThatIsReadyOnlyAfterTheSignInEnded() throws {
        for (end, stays) in [(Session.End.byUser, false), (.byServer, true)] {
            Session.shared.update(User(id: "sarah", rootId: 1))
            let owner = Uploads.shared.owner
            Session.shared.signOut(end)
            let picked = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try Data("abc".utf8).write(to: picked)
            Uploads.shared.start(picked, name: "late.txt", parentId: 7, owner: owner)
            XCTAssertEqual(Uploads.shared.jobs.count, 0) // on no screen of the next account
            XCTAssertEqual(BackgroundUploads.count, stays ? 1 : 0)
            XCTAssertFalse(FileManager.default.fileExists(atPath: picked.path))
        }
        BackgroundUploads.forget(exceptOf: "sarah", at: Session.shared.server)
        XCTAssertEqual(BackgroundUploads.count, 1)
        BackgroundUploads.forget(exceptOf: "daniel", at: Session.shared.server)
        XCTAssertEqual(BackgroundUploads.count, 0)
    }

    /// The answer to a sign-in has the top folder too, but not what the server can do.
    func testKeptUploadsWaitForTheAccountsDetails() {
        defer { Session.shared.signOut() }
        let user = User(id: "sarah", rootId: 1)
        Session.shared.update(user)
        XCTAssertTrue(Session.shared.uploadsWait)
        Session.shared.update(user, told: true) // also from a server that has no `uploadFile`
        XCTAssertFalse(Session.shared.uploadsWait)
    }

    func testAnOlderPlanIsReadAndIsTheAccountsOfNow() throws {
        let old = #"{"server":"https://a.example.com","target":5,"folders":[],"files":[]}"#
        let plan = try JSONDecoder().decode(SharePlan.self, from: Data(old.utf8))
        XCTAssertNil(plan.user)
        XCTAssertTrue(plan.belongs(to: "anyone", at: here))
    }

    /// Through `Uploads`, as the app does it: what waits, what is being sent and what failed.
    func testUploadsKeepOrDropWhatIsNotSent() async throws {
        for keeping in [true, false] {
            let job = BackgroundUploads.Job(id: try kept(), parentId: 7, name: "a.txt", size: 3, photo: nil, server: here, user: "sarah")
            Uploads.shared.resume(job)
            XCTAssertTrue(Uploads.shared.has(job.id))
            Uploads.shared.signedOut(keeping: keeping)
            XCTAssertFalse(Uploads.shared.has(job.id)) // no name of it on any screen
            try await Task.sleep(for: .milliseconds(400))
            XCTAssertEqual(isThere(job.id), keeping)
        }
    }

    func testTheServersUploadIsNoted() throws {
        let id = try kept()
        BackgroundUploads.began(id, .init(id: "u1", chunkSize: 1000))
        let note = try Data(contentsOf: BackgroundUploads.file(id).deletingLastPathComponent().appendingPathComponent("job.json"))
        XCTAssertEqual(try JSONDecoder().decode(BackgroundUploads.Job.self, from: note).upload?.id, "u1")
        BackgroundUploads.began(UUID(), .init(id: "u2", chunkSize: 1000)) // cancelled meanwhile: no note comes back
        XCTAssertEqual(BackgroundUploads.count, 1)
    }
}
