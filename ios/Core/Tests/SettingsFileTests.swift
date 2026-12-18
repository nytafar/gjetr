// The Mac's settings files: what the app writes, what it leaves alone, and what it takes from another's hand.
import XCTest
@testable import GjetrCore

final class SettingsFileTests: XCTestCase {
    private var url: URL!

    override func setUp() {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("gjetr-\(UUID().uuidString)/settings.json")
    }

    override func tearDown() { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

    private func disk() -> [String: Any] { JSON.parse((try? Data(contentsOf: url)) ?? Data()) as? [String: Any] ?? [:] }
    private func put(_ text: String, atomically: Bool = true) throws { try text.write(to: url, atomically: atomically, encoding: .utf8) }

    func testASetIsInTheFileAndAnUnknownKeyStays() throws {
        _ = SettingsFile(url: url, seed: ["scale": 100])
        try put(#"{"scale": 90, "mine": {"a": [1, true]}}"#)
        let file = SettingsFile(url: url)
        let p = ShellPrefs(file: file)
        XCTAssertEqual(p.int("scale"), 90)
        XCTAssertTrue(p.set("oledBlack", "true"))
        XCTAssertTrue(JSON.equal(disk(), ["scale": 90, "oledBlack": true, "mine": ["a": [1, true] as [Any]]] as [String: Any]))
    }

    func testAWrongValueIsTheDefaultAndStaysInTheFile() throws {
        _ = SettingsFile(url: url)
        try put(#"{"scale": 9000, "appearance": "pink", "notify": "yes", "termFont": 12.5, "lines": "one"}"#)
        let p = ShellPrefs(file: SettingsFile(url: url))
        XCTAssertEqual(p.int("scale"), 100)
        XCTAssertEqual(p.string("appearance"), "auto")
        XCTAssertTrue(p.bool("notify"))
        XCTAssertEqual(p.string("lines"), "one")
        XCTAssertEqual(p.refused, ["appearance", "notify", "scale", "termFont"])
        p.set("lines", "two")
        XCTAssertEqual(disk()["appearance"] as? String, "pink")
    }

    func testAChangeOnDiskIsTold() throws {
        let file = SettingsFile(url: url, seed: ["lines": "two"])
        file.watch()
        for (text, atomically) in [(#"{"lines": "one"}"#, true), (#"{"lines": "two", "x": 1}"#, false), (#"{"lines": "one"}"#, true)] {
            let told = expectation(description: text)
            file.onChange = { told.fulfill() }
            try put(text, atomically: atomically)
            wait(for: [told], timeout: 3)
            XCTAssertTrue(JSON.equal(file.values, JSON.parse(text)))
        }
    }

    func testABrokenFileIsLeftAlone() throws {
        let file = SettingsFile(url: url, seed: ["lines": "one"])
        try put(#"{"lines": "two", "#)
        file.put("scale", 120)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), #"{"lines": "two", "#)
        XCTAssertEqual(ShellPrefs(file: file).int("scale"), 120, "the pick still applies while the app runs")
    }

    func testTheTargetOfALinkIsWritten() throws {
        let real = url.deletingLastPathComponent().appendingPathComponent("real.json")
        try FileManager.default.createDirectory(at: real.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "{}".write(to: real, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: url, withDestinationURL: real)
        SettingsFile(url: url).put("scale", 110)
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: url.path), real.path)
        XCTAssertEqual(disk()["scale"] as? Int, 110)
    }

    func testKeysGoOnTopOfTheDefaults() {
        let d = KeyMap()
        XCTAssertEqual(Set(d.chords.keys), Set(KeyAction.allCases), "every action has a default")
        XCTAssertEqual(KeyMap(file: KeyMap.seed), d)
        let m = KeyMap(file: ["global": ["cmd-p": "agent.find", "cmd-j": NSNull(), "cmd-1": "focus.agents",
                                         "alt-x": "view.toggle", "cmd-q": "app.settings", "cmd-y": "no.such"] as [String: Any]])
        XCTAssertEqual(m.chords[.agentFind]?.map(\.text), ["cmd-p"], "moved, not added")
        XCTAssertNil(m.chords[.viewToggle])
        XCTAssertEqual(m.chords[.focusAgents]?.map(\.text), ["cmd-1"])
        XCTAssertNil(m.chords[.focusWorkspace], "its chord went to another")
        XCTAssertEqual(m.chords[.settings]?.map(\.text), ["cmd-,"])
        XCTAssertEqual(m.problems.count, 3)
        XCTAssertEqual(Chord("cmd--")?.key, "-")
        XCTAssertEqual(Chord("shift-cmd-up")?.text, "cmd-shift-up")
        XCTAssertNil(Chord("ctrl-a"))
    }
}
