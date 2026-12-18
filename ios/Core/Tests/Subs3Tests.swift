// The store's rules (Subs3Test.kt): replay to a page that comes, one subscription per what, the whole again
// on a gap, resume by epoch and rev in hello, requests by rid.
import XCTest
@testable import GjetrCore

final class Subs3Tests: XCTestCase {
    private final class Wire {
        var sent: [([String: Any], String?)] = []
        var up = true
        lazy var port: Subs3.Port = { [unowned self] h, b in
            guard self.up else { return false }
            self.sent.append((h, b))
            return true
        }
        var ts: [String] { sent.map { $0.0["t"] as! String } }
    }

    private func control(_ t: String, sub: Int? = nil, epoch: String? = nil, rev: Int64? = nil, rid: String? = nil, code: String? = nil, body: String = "{}") -> Control3 {
        var h: [String: Any] = ["t": t]
        if let sub { h["sub"] = sub }
        if let epoch { h["epoch"] = epoch }
        if let rev { h["rev"] = rev }
        if let rid { h["rid"] = rid }
        if let code { h["code"] = code }
        return Control3(flags: 0, header: h, body: Data(body.utf8))
    }

    func testReplayToALatePageAndGapAsksForTheWhole() {
        let s = Subs3(releaseSeconds: 0.05)
        let w = Wire()
        let token = s.attach(w.port) { _ in true }
        var first: [String] = []
        let what = SessionCodec.what(addr: "t7")
        let release = s.subscribe(what) { first.append($0.t) }
        XCTAssertEqual(w.ts, ["sub"])
        let sub = w.sent[0].0["sub"] as! Int
        XCTAssertEqual(w.sent[0].1, #"{"kind":"session","addr":"t7"}"#)
        s.onControl(control("sub.snap", sub: sub, epoch: "e1", rev: 1, body: #"{"a":1}"#), from: token)
        s.onControl(control("sub.patch", sub: sub, epoch: "e1", rev: 2, body: #"{"b":1}"#), from: token)
        XCTAssertEqual(first, ["sub.snap", "sub.patch"])

        var second: [String] = []
        let r2 = s.subscribe(what) { second.append($0.t) }
        XCTAssertEqual(second, ["sub.snap", "sub.patch"], "a second page gets what the store holds")
        XCTAssertEqual(w.ts, ["sub"], "and shares the subscription")

        // A patch that does not follow: the whole again, and nothing passed on.
        s.onControl(control("sub.patch", sub: sub, epoch: "e1", rev: 9), from: token)
        XCTAssertEqual(w.ts, ["sub", "sub"])
        XCTAssertEqual(first.count, 2)

        release()
        r2()
        let gone = expectation(description: "unsub after the release time")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            XCTAssertEqual(w.ts.last, "unsub")
            gone.fulfill()
        }
        wait(for: [gone], timeout: 2)
    }

    func testHelloNamesWhatIsHeldWithEpochAndRev() {
        let s = Subs3()
        let w = Wire()
        let t1 = s.attach(w.port) { _ in true }
        let release = s.subscribe(SessionCodec.whatWorkspace) { _ in }
        let sub = w.sent[0].0["sub"] as! Int
        s.onControl(control("sub.snap", sub: sub, epoch: "w1", rev: 5), from: t1)
        s.detach(t1)
        var held: [[String: Any]] = []
        _ = s.attach(w.port) { h in
            held = h
            return true
        }
        XCTAssertEqual(held.count, 1)
        XCTAssertEqual(held[0]["epoch"] as? String, "w1")
        XCTAssertEqual(JSON.int(held[0]["rev"]), 5)
        XCTAssertEqual(held[0]["sub"] as? Int, sub)
        release()
    }

    func testMessagesFromAnEndedLinkAreDropped() {
        let s = Subs3()
        let w = Wire()
        let old = s.attach(w.port) { _ in true }
        var got = 0
        let r = s.subscribe(SessionCodec.whatAlerts) { _ in got += 1 }
        let sub = w.sent[0].0["sub"] as! Int
        _ = s.attach(w.port) { _ in true }
        s.onControl(control("sub.snap", sub: sub, epoch: "a", rev: 1), from: old)
        XCTAssertEqual(got, 0)
        r()
    }

    func testRequestsAreAnsweredByRid() async {
        let s = Subs3()
        let w = Wire()
        let token = s.attach(w.port) { _ in true }
        async let rep = s.request(#"{"t":"term.mark","addr":"t7","pinned":true}"#, timeout: 2)
        // Wait for the req to go out.
        while w.sent.isEmpty { await Task.yield() }
        let rid = w.sent[0].0["rid"] as! String
        XCTAssertEqual(w.sent[0].0["t"] as? String, "req")
        s.onControl(control("rep", rid: rid, body: "{}"), from: token)
        let answer = await rep
        XCTAssertEqual(answer, Subs3.Rep(code: nil, body: "{}"))

        let none = Subs3()
        let lost = await none.request("{}", timeout: 1)
        XCTAssertEqual(lost.code, "link-lost")

        let slow = await s.request("{}", timeout: 0.1)
        XCTAssertEqual(slow.code, "timeout")
    }

    func testTermInfoGoesToWatchers() {
        let s = Subs3()
        let w = Wire()
        let token = s.attach(w.port) { _ in true }
        var infos: [String] = []
        let stop = s.watchTerm("t7") { infos.append($0["name"] as? String ?? "") }
        XCTAssertEqual(w.ts, ["term.watch"])
        s.onControl(control("term.info", body: #"{"addr":"t7","live":true,"name":"parser fix"}"#), from: token)
        XCTAssertEqual(infos, ["parser fix"])
        var late: [String] = []
        let stop2 = s.watchTerm("t7") { late.append($0["name"] as? String ?? "") }
        XCTAssertEqual(late, ["parser fix"])
        stop()
        stop2()
        XCTAssertEqual(w.ts, ["term.watch", "term.watch"])
    }
}
