// fixtures/frame/layout.json: the cases layout.ts and FrameLayout.kt test against.
import XCTest
@testable import GjetrCore

final class FrameLayoutTests: XCTestCase {
    private func prefs(_ p: [String: Any]) -> FramePrefs {
        let dock = p["dock"] as! [String: Bool]
        let width = p["width"] as! [String: Int]
        return FramePrefs(
            dockWorkspace: dock["workspace"]!, dockAgents: dock["agents"]!,
            widthWorkspace: width["workspace"]!, widthAgents: width["agents"]!,
            last: Side(rawValue: p["last"] as! String)!
        )
    }

    private func place(_ e: [String: Any]) -> PanelPlace {
        let w = e["width"] as! Int
        return e["mode"] as! String == "docked" ? .docked(width: w) : .overlay(width: w, why: e["why"] as! String)
    }

    func testEveryCase() throws {
        let file = try Fixtures.json("frame/layout.json") as! [String: Any]
        let cases = file["cases"] as! [[String: Any]]
        XCTAssertGreaterThan(cases.count, 5)
        for c in cases {
            let name = c["name"] as! String
            let width = (c["window"] as! [String: Int])["width"]!
            let l = FrameLayout.of(windowWidth: width, prefs: prefs(c["prefs"] as! [String: Any]))
            let e = c["expect"] as! [String: Any]
            XCTAssertEqual(l.workspace, place(e["workspace"] as! [String: Any]), name)
            XCTAssertEqual(l.agents, place(e["agents"] as! [String: Any]), name)
            XCTAssertEqual(l.middle, e["middle"] as! Int, name)
            XCTAssertEqual(l.canDock, e["canDock"] as! Bool, name)
            XCTAssertEqual(l.settings, e["settings"] as! String, name)
            if let call = c["call"] as? [String: String] {
                XCTAssertEqual(l.callPlace(chief: true), call["chief"], name)
                XCTAssertEqual(l.callPlace(chief: false), call["agent"], name)
            }
        }
        for p in file["pins"] as! [[String: Any]] {
            let name = p["name"] as! String
            let width = (p["window"] as! [String: Int])["width"]!
            let before = prefs(p["prefs"] as! [String: Any])
            let l = FrameLayout.of(windowWidth: width, prefs: before)
            let side = Side(rawValue: p["side"] as! String)!
            XCTAssertEqual(l.pinOffer(side), p["offer"] as? String, name)
            if let then = p["then"] as? [String: Any] {
                XCTAssertEqual(l.pin(before, side), prefs(then), name)
            }
        }
    }
}
