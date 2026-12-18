// Protocol 3 (design 11) on the wire: the shell's Swift port of android/core Protocol3.kt (Wire3, Parts3) and
// packages/protocol/src/v3/framing.ts. Tested against fixtures/protocol3/binary.json, as the Kotlin port is.
//
//   0x00 control:        [0x00][flags u8][hlen u16 LE][header JSON][body]
//   0x01 terminal frame: [0x01][streamId u32 LE][kind u8][payload]
//   0x11..0x1f hc pipe:  [0x10 + n][bytes]
//
// The header is always parsed (it is short); the body stays bytes unless the shell owns it.
import Foundation

public struct WireError: Error, CustomStringConvertible, Equatable {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

/** One control message: the parsed header, the body as bytes. */
public struct Control3 {
    public let flags: Int
    public let header: [String: Any]
    public let body: Data

    public init(flags: Int, header: [String: Any], body: Data) {
        self.flags = flags
        self.header = header
        self.body = body
    }

    public var t: String { header["t"] as? String ?? "" }
    public var sub: Int? { JSON.int(header["sub"]) }
    public var epoch: String? { header["epoch"] as? String }
    public var rev: Int64? { JSON.int64(header["rev"]) }
    public var rid: String? { header["rid"] as? String }
    public var code: String? { header["code"] as? String }
    public var part: Int? { JSON.int(header["part"]) }
    public var more: Bool { flags & Wire3.flagMore != 0 }
    public var bodyText: String { String(decoding: body, as: UTF8.self) }
    /** The body as a JSON object, or empty when there is none or it is not one. */
    public var bodyObject: [String: Any] { (JSON.parse(body) as? [String: Any]) ?? [:] }
}

public enum Transport3 {
    case control(Control3)
    case term(streamId: UInt32, kind: UInt8, payload: Data)
    case pipe(pipe: Int, data: Data)
}

public enum Wire3 {
    /// A wire constant: it keeps the name from before the rename, as in packages/protocol (SUBPROTOCOL_3).
    public static let subprotocol = "gjetr-live.3"
    public static let typeControl: UInt8 = 0x00
    public static let typeTerm: UInt8 = 0x01
    public static let typePipeBase: UInt8 = 0x10
    public static let pipeMax = 15
    public static let flagDeflate = 0x01
    public static let flagMore = 0x02
    public static let maxMessage = 65_519
    public static let maxHeader = 1024
    public static let maxBodyPart = 60 * 1024

    public static func decode(_ data: Data) throws -> Transport3 {
        let b = [UInt8](data)
        if b.isEmpty { throw WireError("an empty message") }
        if b.count > maxMessage { throw WireError("a message of \(b.count) bytes") }
        let type = b[0]
        if type == typeTerm {
            if b.count < 6 { throw WireError("a terminal frame cut short") }
            let id = UInt32(b[1]) | UInt32(b[2]) << 8 | UInt32(b[3]) << 16 | UInt32(b[4]) << 24
            return .term(streamId: id, kind: b[5], payload: Data(b[6...]))
        }
        if type > typePipeBase && Int(type) <= Int(typePipeBase) + pipeMax {
            if b.count == 1 { throw WireError("a pipe message without data") }
            return .pipe(pipe: Int(type - typePipeBase), data: Data(b[1...]))
        }
        if type != typeControl { throw WireError("an unknown message type \(type)") }
        if b.count < 4 { throw WireError("a control message cut short") }
        let hlen = Int(b[2]) | Int(b[3]) << 8
        if hlen > maxHeader || 4 + hlen > b.count { throw WireError("a header longer than its message") }
        guard let text = String(bytes: b[4..<(4 + hlen)], encoding: .utf8),
              let header = JSON.parse(text) as? [String: Any]
        else { throw WireError("a header that is not a JSON object") }
        guard let t = header["t"] as? String, !t.isEmpty else { throw WireError("a control message without a name") }
        return .control(Control3(flags: Int(b[1]), header: header, body: Data(b[(4 + hlen)...])))
    }

    public static func control(_ header: [String: Any], body: Data = Data(), flags: Int = 0) throws -> Data {
        let head = Data(JSON.text(header).utf8)
        if head.count > maxHeader || 4 + head.count + body.count > maxMessage {
            throw WireError("a \(header["t"] ?? "?") message too long")
        }
        var out = Data(capacity: 4 + head.count + body.count)
        out.append(typeControl)
        out.append(UInt8(flags & 0xff))
        out.append(UInt8(head.count & 0xff))
        out.append(UInt8(head.count >> 8))
        out.append(head)
        out.append(body)
        return out
    }

    /** [control] for a body that may need parts: each part has the whole header and `part`, all but the last `more`. */
    public static func controlParts(_ header: [String: Any], body: Data, flags: Int = 0) throws -> [Data] {
        if body.count <= maxBodyPart { return [try control(header, body: body, flags: flags)] }
        var out: [Data] = []
        var at = 0
        var part = 0
        while at < body.count {
            let end = min(at + maxBodyPart, body.count)
            let last = end == body.count
            var h = header
            h["part"] = part
            out.append(try control(h, body: body.subdata(in: at..<end), flags: last ? flags : flags | flagMore))
            at = end
            part += 1
        }
        return out
    }

    public static func term(streamId: UInt32, kind: UInt8, payload: Data) -> Data {
        var out = Data(capacity: 6 + payload.count)
        out.append(typeTerm)
        withUnsafeBytes(of: streamId.littleEndian) { out.append(contentsOf: $0) }
        out.append(kind)
        out.append(payload)
        return out
    }
}

/** Puts parts back together; parts of different bodies may be interleaved. Not thread-safe. */
public final class Parts3 {
    private struct Open {
        var next: Int
        var bytes: Data
    }

    private var open: [String: Open] = [:]
    private let maxBody: Int

    public init(maxBody: Int = 48 * 1024 * 1024) { self.maxBody = maxBody }

    /** The whole message once its last part is in; nil while it waits for more. */
    public func add(_ m: Control3) throws -> Control3? {
        let part = m.part
        if part == nil && !m.more { return m }
        var header = m.header
        header.removeValue(forKey: "part")
        let key = JSON.text(header, sorted: true)
        let n = part ?? 0
        if n == 0 { open[key] = Open(next: 0, bytes: Data()) }
        guard var o = open[key], o.next == n else {
            open.removeValue(forKey: key)
            throw WireError("part \(n) of \(m.t) out of order")
        }
        o.next += 1
        o.bytes.append(m.body)
        if o.bytes.count > maxBody {
            open.removeValue(forKey: key)
            throw WireError("a \(m.t) body too long")
        }
        if m.more {
            open[key] = o
            return nil
        }
        open.removeValue(forKey: key)
        return Control3(flags: m.flags & ~Wire3.flagMore, header: header, body: o.bytes)
    }
}

/** Close codes the link reads (design 11). */
public enum Close3 {
    public static let notPaired = 4001
    public static let hostStopping = 4020
    public static let tooMany = 4029
    public static let replaced = 4030
    public static let protocolError = 4400
    public static let authTimeout = 4401
}
