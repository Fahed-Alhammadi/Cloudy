import XCTest
@testable import Cloudy

/// The list of what Camera Backup has uploaded: losing a line sends a photo again, a wrong one loses a photo.
final class BackupLedgerTests: XCTestCase {
    func testKeepsEveryStateWhenWrittenAndRead() {
        var ledger = BackupLedger()
        ledger.set("a|1", .done)
        ledger.set("b|1", .absent)
        ledger.set("c|1", .failed(count: 2, at: 100, reason: "too\tlong\nname"))
        ledger.set("d|1", .waiting)
        ledger.set("e|1", .claimed(at: 200))
        let read = BackupLedger(ledger.data)
        XCTAssertEqual(read["a|1"], .done)
        XCTAssertEqual(read["b|1"], .absent)
        XCTAssertEqual(read["c|1"], .failed(count: 2, at: 100, reason: "too long name"))
        XCTAssertEqual(read["d|1"], .waiting)
        XCTAssertEqual(read["e|1"], .claimed(at: 200))
    }

    func testUploadedStaysUploaded() {
        var ledger = BackupLedger(Data("a|1\td\n".utf8))
        ledger.set("a|1", .claimed(at: 5))
        ledger.set("a|1", nil)
        XCTAssertEqual(ledger["a|1"], .done)
        XCTAssertFalse(ledger.changed)
    }

    func testLaterLinesCountAndBrokenOnesAreSkipped() {
        let ledger = BackupLedger(Data("a|1\tc\t9\na|1\td\nb|1\td\nb|1\t-\nc|1\nd|1\tj\ne|1\t?\n".utf8))
        XCTAssertEqual(ledger["a|1"], .done)
        XCTAssertNil(ledger["b|1"])
        XCTAssertNil(ledger["c|1"])
        XCTAssertEqual(ledger["d|1"], .waiting) // handed to iOS by an old version
        XCTAssertNil(ledger["e|1"])
    }

    func testCheckAgainOnlyTouchesWhatIsMissing() {
        var ledger = BackupLedger(Data("there|1\td\ngone|1\td\nnone|9\tx\nbad|1\tf\t1\t5\tno\n".utf8))
        ledger.recheck { $0 == "there|1" }
        XCTAssertEqual(ledger["there|1"], .done)
        XCTAssertEqual(ledger["gone|1"], .waiting)
        XCTAssertEqual(ledger["none|9"], .absent)
        XCTAssertEqual(ledger["bad|1"], .failed(count: 1, at: 5, reason: "no"))
        XCTAssertEqual(ledger.touched, ["gone|1"])
        XCTAssertEqual(BackupLedger(ledger.data)["gone|1"], .waiting)
    }
}

final class BackupPlanTests: XCTestCase {
    func testRetriesWaitLongerEachTime() {
        XCTAssertFalse(BackupPlan.due(1, 1000, now: 1000 + 599))
        XCTAssertTrue(BackupPlan.due(1, 1000, now: 1000 + 600))
        XCTAssertFalse(BackupPlan.due(2, 1000, now: 1000 + 3599))
        XCTAssertFalse(BackupPlan.due(9, 1000, now: 1000 + 86_399))
        XCTAssertTrue(BackupPlan.due(9, 1000, now: 1000 + 86_400))
        XCTAssertTrue(BackupPlan.due(9, 5000, now: 1000), "the clock was set back")
    }

    func testNames() {
        let id = "AB12-CD34-EF56/L0/001"
        XCTAssertTrue(BackupPlan.names(original: "IMG_0001.HEIC", type: .photo, asset: id) == ("IMG_0001.HEIC", "IMG_0001_AB12CD34.HEIC"))
        XCTAssertTrue(BackupPlan.names(original: nil, type: .video, asset: id) == ("VID_AB12CD34", "VID_AB12CD34_AB12CD34"))
        XCTAssertEqual(BackupPlan.names(original: "a/b\\c.jpg", type: .photo, asset: id).name, "a_b_c.jpg")
        let long = BackupPlan.names(original: String(repeating: "é", count: 300) + ".jpg", type: .photo, asset: id)
        XCTAssertLessThanOrEqual(long.alt.utf8.count, 255)
        XCTAssertTrue(long.name.hasSuffix(".jpg"))
    }

    func testRequest() throws {
        let r = try XCTUnwrap(BackupPlan.destination(server: "https://cloud.example.com/", token: "t", folder: 7, name: "a b+é.jpg",
                                                     alt: "x&y.jpg", wifiOnly: true))
        XCTAssertEqual(r.url?.absoluteString, "https://cloud.example.com/api/nodes/7/files/a%20b%2B%C3%A9%2Ejpg?alt=x%26y%2Ejpg")
        XCTAssertEqual(r.httpMethod, "PUT")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Cloudy-Request"), "1")
        XCTAssertFalse(r.allowsCellularAccess)
        let plain = try XCTUnwrap(BackupPlan.destination(server: "https://cloud.example.com", token: "t", folder: 7, name: "a.txt",
                                                         alt: nil, wifiOnly: false))
        XCTAssertNil(plain.url?.query)
        XCTAssertTrue(plain.allowsCellularAccess)
    }
}
