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
