// The app's ends of the page bridges against fixtures/bridge, the files the pages' tests (apps/ui) and the
// Android app's (SessionBridge3Test, ShellBridgeTest) read.
import XCTest
@testable import GjetrCore

final class BridgeTests: XCTestCase {
    private func fixture(_ name: String) throws -> Any { try Fixtures.json("bridge/\(name).json") }
    private func shell(_ name: String) throws -> Any { try Fixtures.json("bridge/shell/\(name).json") }
    private func parsed(_ s: String) -> Any? { JSON.parse(s) }

    func testSubscriptionMessagesGoToThePageAsTheHostSentThem() throws {
        let snap = try fixture("app.sub.snap") as! [String: Any]
        let m = snap["m"] as! [String: Any]
        let msg = Subs3.Message(t: "sub.snap", epoch: m["epoch"] as? String, rev: JSON.int64(m["rev"]), code: nil, body: JSON.text(m["body"]))
        XCTAssertTrue(JSON.equal(parsed(SessionCodec.sub(msg)), snap))

        let end = try fixture("app.sub.end") as! [String: Any]
        let e = Subs3.Message(t: "sub.end", epoch: nil, rev: nil, code: "exited", body: "{}")
        XCTAssertTrue(JSON.equal(parsed(SessionCodec.sub(e)), end))
        // An empty body is null, so the page still reads one message.
        let empty = Subs3.Message(t: "sub.end", epoch: nil, rev: nil, code: "host", body: "")
        XCTAssertEqual((parsed(SessionCodec.sub(empty)) as? [String: Any])?["m"].map { ($0 as! [String: Any])["body"] is NSNull }, true)
    }

    func testStateTermAndReplies() throws {
        XCTAssertTrue(JSON.equal(parsed(SessionCodec.term(attention: "working", link: true, name: "t7")), try fixture("app.term")))
        var state = try fixture("app.state.failed") as! [String: Any]
        state.removeValue(forKey: "loadingEarlier")
        XCTAssertTrue(JSON.equal(parsed(SessionCodec.state("failed", code: "no-session", message: "The session hook is not installed.")), state))
        XCTAssertTrue(JSON.equal(parsed(SessionCodec.reply(id: "w9", Subs3.Rep(code: nil, body: #"{"ok":true,"outcome":"sent"}"#))), try fixture("app.reply.body")))
        XCTAssertTrue(JSON.equal(parsed(SessionCodec.reply(id: "w5", Subs3.Rep(code: "busy", body: #"{"message":"The agent is working."}"#))), try fixture("app.reply.error")))
        // The phase from a subscription's end.
        let ended = SessionCodec.phase(Subs3.Message(t: "sub.end", epoch: nil, rev: nil, code: "unknown-terminal", body: "{}"))
        XCTAssertEqual((parsed(ended!) as? [String: Any])?["phase"] as? String, "failed")
        XCTAssertNil(SessionCodec.phase(Subs3.Message(t: "rep", epoch: nil, rev: nil, code: nil, body: "")))
    }

    func testTerminalKeysAreOfferedWhereThereIsAKeyBar() {
        let p = ShellPrefs(store: UserDefaults(suiteName: "termKeys-\(UUID().uuidString)")!)
        func keys(_ on: Bool) -> Any? {
            let theme = ResolvedTheme.resolve(p, systemDark: true, tablet: false, tables: .fallback)
            let text = p.message(theme: theme, version: "v", canNotify: true, requireTap: nil, parkAfter: nil, hostVersion: nil, termKeys: on)
            return (JSON.parse(text) as? [String: Any])?["termKeys"]
        }
        XCTAssertEqual(keys(true) as? String, "text")
        XCTAssertNil(keys(false))
    }

    func testACodexMovesToItsOwnTerminal() {
        let gone: [String: Any] = ["addr": "t5", "live": false, "movedTo": "t6"]
        XCTAssertEqual(ShellCodec.movedTo(from: "t5", gone), "t6")
        XCTAssertNil(ShellCodec.movedTo(from: "t9", gone))
        XCTAssertNil(ShellCodec.movedTo(from: "t5", ["addr": "t5", "live": true, "movedTo": "t6"]))
        XCTAssertNil(ShellCodec.movedTo(from: "t5", ["addr": "t5", "live": false]))
    }

    func testThePagesMessagesRead() throws {
        for name in try Fixtures.files("bridge").filter({ $0.hasPrefix("page.") }) {
            let text = try Fixtures.text("bridge/\(name)")
            XCTAssertNotNil(SessionCodec.decode(text), name)
        }
        XCTAssertEqual(ShellCodec.decode(try Fixtures.text("bridge/shell/page.ready.json")), .ready)
        XCTAssertEqual(ShellCodec.decode(try Fixtures.text("bridge/shell/page.open.json")), .open(key: "term:t7"))
        XCTAssertEqual(ShellCodec.decode(try Fixtures.text("bridge/shell/page.call.json")), .call(lineId: "cos"))
        XCTAssertEqual(ShellCodec.decode(try Fixtures.text("bridge/shell/page.pin.json")), .pin)
        XCTAssertEqual(ShellCodec.decode(try Fixtures.text("bridge/shell/page.go.json")).map { if case .go = $0 { true } else { false } }, true)
        guard case .req(let id, let body, let t)? = ShellCodec.decode(try Fixtures.text("bridge/shell/page.req.term-mark.json")) else { return XCTFail("req") }
        XCTAssertFalse(id.isEmpty)
        XCTAssertEqual(t, "term.mark")
        XCTAssertEqual((parsed(body) as? [String: Any])?["t"] as? String, "term.mark")
        for name in try Fixtures.files("bridge/shell").filter({ $0.hasPrefix("page.") }) {
            XCTAssertNotNil(ShellCodec.decode(try Fixtures.text("bridge/shell/\(name)")), name)
        }
    }

    func testTheWorldIsTheAppsPart() throws {
        let lines = (try Fixtures.json("protocol/valid/host.lines.rich.json") as! [String: Any])["lines"] as! [[String: Any]]
        let now: Int64 = 1_797_080_520_000 // 2026-12-12T13:02:00Z
        let world = ShellCodec.world(link: .up, host: "desktop", current: "term:t7", lines: lines, now: now)
        let want = try shell("app.world.base")
        XCTAssertTrue(JSON.equal(parsed(world), want), "\(world)")
    }

    func testPrefsCarryEveryNameThePagesRead() throws {
        let store = UserDefaults(suiteName: "test.prefs.\(UUID().uuidString)")!
        let p = ShellPrefs(store: store)
        XCTAssertTrue(p.set("scale", "115"))
        XCTAssertTrue(p.set("appearance", "light"))
        XCTAssertFalse(p.set("appearance", "neon"))
        XCTAssertFalse(p.set("theme", "dag"), "the old setting is gone")
        XCTAssertFalse(p.set("notify", "1"))
        XCTAssertTrue(p.set("machine", "desktop"))
        let msg = parsed(p.message(theme: ResolvedTheme.resolve(p, systemDark: true, tablet: false, tables: .fallback), version: "v", canNotify: true, requireTap: true, parkAfter: nil, hostVersion: "0.1.0")) as! [String: Any]
        let want = try shell("app.prefs") as! [String: Any]
        // keepAwake is optional in bridge.ts, sent only by an app that can keep the screen on (this one).
        XCTAssertEqual(Set(msg.keys).subtracting(["keepAwake", "filters", "termKeys"]), Set(want.keys), "names differ")
        XCTAssertEqual(msg["keepAwake"] as? String, "charging")
        func kind(_ x: Any?) -> String {
            switch x {
            case is NSNull: "null"
            case let n as NSNumber: JSON.isBool(n) ? "bool" : "number"
            case is String: "string"
            case is [Any]: "array"
            case is [String: Any]: "object"
            default: "?"
            }
        }
        for (k, v) in want where !(v is NSNull) && !(msg[k] is NSNull) {
            XCTAssertEqual(kind(msg[k]), kind(v), "same JSON type for \(k)")
        }
        XCTAssertEqual(msg["scale"] as? Int, 115)
        XCTAssertEqual(msg["resolved"] as? String, "dag")
        XCTAssertEqual(msg["mode"] as? String, "light")
        XCTAssertEqual(msg["dens"] as? String, "standard")
        XCTAssertEqual(msg["machine"] as? String, "desktop")
    }

    func testPanelAndBack() throws {
        XCTAssertTrue(JSON.equal(parsed(ShellCodec.back()), try shell("app.back")))
        XCTAssertTrue(JSON.equal(parsed(ShellCodec.focus("find")), try shell("app.focus")))
        XCTAssertTrue(JSON.equal(parsed(ShellCodec.step(by: -1, waiting: true)), try shell("app.step")))
        let panel = try shell("app.panel") as! [String: Any]
        if panel["voice"] is NSNull {
            XCTAssertTrue(JSON.equal(parsed(ShellCodec.panel(pin: panel["pin"] as? String)), panel))
        }
    }

    func testThemeResolvesAsAndroid() {
        let store = UserDefaults(suiteName: "test.theme.\(UUID().uuidString)")!
        store.set("natt", forKey: "prefs.theme")
        let p = ShellPrefs(store: store, tables: .fallback)
        XCTAssertEqual(p.string("appearance"), "dark", "the old natt becomes dark")
        XCTAssertFalse(p.set("darkTheme", "nope"), "a theme the tables lack")
        p.set("oledBlack", "true")
        var r = ResolvedTheme.resolve(p, systemDark: false, tablet: true, tables: .fallback)
        XCTAssertEqual([r.theme, r.mode, r.density, r.shape, r.legacy], ["default", "dark", "airy", "round", "natt"])
        XCTAssertTrue(r.oled)
        p.set("appearance", "auto")
        r = ResolvedTheme.resolve(p, systemDark: false, tablet: false, tables: .fallback)
        XCTAssertEqual([r.mode, r.density, r.shape], ["light", "standard", "soft"])
        XCTAssertFalse(r.oled, "OLED black is a dark mode's only")
    }

    func testTheTerminalTakesTheThemesColours() {
        func pal(_ mode: String, _ bg: String) -> String {
            let colors = ["surface": bg, "term-bg": bg, "term-fg": "#AABBCC", "term-cursor": "#ffffff", "term-selection": "#ffffff80"]
            let o: [String: Any] = ["theme": "default", "mode": mode, "oled": false, "colors": colors, "ansi": (0..<16).map { String(format: "#%06x", $0) }]
            return String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!
        }
        let head = #"{"default":"default","host":"omarchy","themes":[{"id":"default","light":true,"dark":true}],"axis":{},"fonts":{},"palettes":["#
        let json = head + pal("dark", "#000000") + "," + pal("light", "#fafafa") + "]}"
        let tables = ThemeTables(json: Data(json.utf8))!
        let p = ShellPrefs(store: UserDefaults(suiteName: "test.term.\(UUID().uuidString)")!, tables: tables)
        p.set("appearance", "dark")
        let shown = ResolvedTheme.resolve(p, systemDark: false, tablet: false, tables: tables)
        var t = TerminalPalette.of(p, shown: shown, tables: tables)!
        XCTAssertEqual([t.background, t.foreground, t.selection], ["#000000", "#aabbcc", "#808080"], "dark, the selection flattened")
        XCTAssertEqual(t.ansi.count, 16)
        p.set("termColors", "light")
        t = TerminalPalette.of(p, shown: shown, tables: tables)!
        XCTAssertEqual(t.background, "#fafafa", "always the light theme")
    }

    func testADraggedWidthSnaps() {
        XCTAssertEqual(DragWidth.of(330), DragWidth(width: 340, snapped: true))
        XCTAssertEqual(DragWidth.of(300), DragWidth(width: 300, snapped: false))
        XCTAssertEqual(DragWidth.of(100), DragWidth(width: 240, snapped: false), "never under the least")
        XCTAssertEqual(DragWidth.of(270, extra: [266]), DragWidth(width: 266, snapped: true), "the nearer snap: a keyboard half")
        XCTAssertEqual(DragWidth.of(420, max: 400), DragWidth(width: 400, snapped: false), "never over what the window leaves")
        let l = FrameLayout.of(windowWidth: 1080, prefs: FramePrefs())
        XCTAssertEqual(l.maxDockWidth(windowWidth: 1080, .workspace), 1080 - 320 - 340)
    }
}
