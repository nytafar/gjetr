@testable import GjetrCore
import XCTest

/** The same picture Android makes of the same message (UsageTest.kt), which the pages' tests read too. */
final class UsageViewTests: XCTestCase {
    private let utc = TimeZone(identifier: "UTC")!
    private func at(_ s: String) -> Date { ISO8601DateFormatter().date(from: s)! }
    private func body(_ name: String) throws -> [String: Any] { try XCTUnwrap(Fixtures.json("protocol/valid/\(name).json") as? [String: Any]) }

    func testTheViewIsTheOneThePagesDraw() throws {
        let view = UsageView.of(try body("host.usage"), host: "desktop", received: at("2026-12-12T13:01:30Z"), now: at("2026-12-12T13:02:00Z"), zone: utc)
        let want = try XCTUnwrap(Fixtures.json("bridge/shell/app.world.usage.json") as? [String: Any])["usage"]
        XCTAssertTrue(JSON.equal(JSON.parse(JSON.text(view)), want), JSON.text(view, sorted: true))
    }

    func testWhatHasPassedSinceIsNotClaimed() throws {
        let view = UsageView.of(try body("host.usage"), host: "desktop", received: at("2026-12-12T13:01:30Z"), now: at("2026-12-12T15:45:00Z"), zone: utc)
        XCTAssertEqual(view["age"] as? String, "old")
        let accounts = try XCTUnwrap(view["accounts"] as? [[String: Any]])
        XCTAssertEqual(accounts[2]["state"] as? String, "blockEnded")
        let first = try XCTUnwrap((accounts[1]["windows"] as? [[String: Any]])?.first)
        XCTAssertTrue(first["percent"] is NSNull)
        XCTAssertEqual(first["rolled"] as? String, "14:10")
    }

    func testAHostClockThatIsOffAndAnEmptyMessage() throws {
        // The host an hour behind: its figures are as fresh as they were there.
        let late = UsageView.of(try body("host.usage"), host: "desktop", received: at("2026-12-12T14:01:30Z"), now: at("2026-12-12T14:02:00Z"), zone: utc)
        XCTAssertEqual(late["age"] as? String, "fresh")
        XCTAssertEqual(late["readAt"] as? String, "14:01")
        let none = UsageView.of(try body("host.usage.empty"), host: nil, received: at("2026-12-12T13:01:30Z"), now: at("2026-12-12T13:02:00Z"), zone: utc)
        XCTAssertEqual(none["age"] as? String, "none")
        XCTAssertEqual((none["accounts"] as? [Any])?.count, 0)
    }
}
