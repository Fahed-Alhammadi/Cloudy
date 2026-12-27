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
