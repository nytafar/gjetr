// fixtures/protocol3 read by the Swift framing, as Protocol3FixturesTest.kt reads them in Kotlin: every
// valid message's bytes decode (parts put back together) to its header and body, encode back to bytes that
// decode the same, and every broken message is refused.
import XCTest
@testable import GjetrCore

final class Wire3Tests: XCTestCase {
    private func binary() throws -> [String: Any] { try Fixtures.json("protocol3/binary.json") as! [String: Any] }

    func testEveryValidMessageDecodesToItsFixture() throws {
        let messages = try binary()["messages"] as! [[String: Any]]
        XCTAssertGreaterThan(messages.count, 40)
        for m in messages {
            let name = m["name"] as! String
            let parts = (m["parts"] as! [String]).map(Fixtures.hex)
            let assembler = Parts3()
            var whole: Control3?
            for (i, p) in parts.enumerated() {
                guard case .control(let c) = try Wire3.decode(p) else { return XCTFail("\(name): not a control message") }
                let got = try assembler.add(c)
                if i < parts.count - 1 { XCTAssertNil(got, "\(name): whole before its last part") } else { whole = got }
            }
            let w = try XCTUnwrap(whole, name)
            let fixture = try Fixtures.json("protocol3/valid/\(name).json") as! [String: Any]
            XCTAssertTrue(JSON.equal(w.header, fixture["header"]), "\(name): header \(w.header)")
            if let body = fixture["body"] {
                XCTAssertTrue(JSON.equal(JSON.parse(w.body), body), "\(name): body")
            } else if let text = fixture["bodyText"] as? String {
                XCTAssertEqual(w.bodyText, text, name)
            } else {
                XCTAssertTrue(w.body.isEmpty, "\(name): a body where none is")
            }
            // Encoded again (in parts when long), it reads the same.
            let again = try Wire3.controlParts(w.header, body: w.body, flags: w.flags)
            XCTAssertEqual(again.count, parts.count, name)
            let back = Parts3()
            var round: Control3?
            for p in again {
                guard case .control(let c) = try Wire3.decode(p) else { return XCTFail(name) }
                round = try back.add(c)
            }
            XCTAssertEqual(round?.body, w.body, name)
            XCTAssertTrue(JSON.equal(round?.header, w.header), name)
        }
    }

    func testTerminalAndPipeFrames() throws {
        for f in try binary()["frames"] as! [[String: Any]] {
            let bytes = Fixtures.hex(f["hex"] as! String)
            let payload = Fixtures.hex(f["payloadHex"] as! String)
            switch try Wire3.decode(bytes) {
            case .term(let id, let kind, let p):
                XCTAssertEqual(Int(id), JSON.int(f["streamId"]))
                XCTAssertEqual(Int(kind), JSON.int(f["kind"]))
                XCTAssertEqual(p, payload)
                XCTAssertEqual(Wire3.term(streamId: id, kind: kind, payload: p), bytes)
            case .pipe(let n, let d):
                XCTAssertEqual(n, JSON.int(f["pipe"]))
                XCTAssertEqual(d, payload)
            case .control:
                XCTFail("\(f["name"]!): a control message")
            }
        }
    }

    func testBrokenMessagesAreRefused() throws {
        for f in try binary()["invalid"] as! [[String: Any]] {
            XCTAssertThrowsError(try Wire3.decode(Fixtures.hex(f["hex"] as! String)), f["name"] as! String)
        }
    }

    func testPartsOutOfOrderAreRefused() throws {
        let body = Data(repeating: 0x61, count: Wire3.maxBodyPart * 2 + 10)
        let parts = try Wire3.controlParts(["t": "sub.snap", "sub": 16], body: body)
        XCTAssertEqual(parts.count, 3)
        let p = Parts3()
        guard case .control(let first) = try Wire3.decode(parts[0]), case .control(let third) = try Wire3.decode(parts[2]) else { return XCTFail() }
        XCTAssertNil(try p.add(first))
        XCTAssertThrowsError(try p.add(third))
    }

    func testInterleavedPartsOfTwoBodies() throws {
        let a = try Wire3.controlParts(["t": "sub.snap", "sub": 16], body: Data(repeating: 0x61, count: Wire3.maxBodyPart + 5))
        let b = try Wire3.controlParts(["t": "sub.snap", "sub": 17], body: Data(repeating: 0x62, count: Wire3.maxBodyPart + 7))
        let p = Parts3()
        var done: [Control3] = []
        for bytes in [a[0], b[0], a[1], b[1]] {
            guard case .control(let c) = try Wire3.decode(bytes) else { return XCTFail() }
            if let w = try p.add(c) { done.append(w) }
        }
        XCTAssertEqual(done.map(\.sub), [16, 17])
        XCTAssertEqual(done.map(\.body.count), [Wire3.maxBodyPart + 5, Wire3.maxBodyPart + 7])
        XCTAssertFalse(done[0].more)
        XCTAssertNil(done[0].part)
    }

    func testEndpoint() throws {
        let e = try Endpoint.parse(" ws://100.79.124.57:7421/v1#abc%2Bd+e ")
        XCTAssertEqual(e.scheme, "ws")
        XCTAssertEqual(e.url, "ws://100.79.124.57:7421/v1")
        XCTAssertEqual(e.token, "abc+d+e")
        XCTAssertEqual(e.address, "100.79.124.57:7421")
        XCTAssertThrowsError(try Endpoint.parse("ws://host:1/v1"))
        XCTAssertThrowsError(try Endpoint.parse("ws://host:1/v1#"))
        XCTAssertThrowsError(try Endpoint.parse("host:1/v1#tok"))
        XCTAssertNil(Endpoint.parseOrNil("ws://h/v1#%zz"))
    }
}
