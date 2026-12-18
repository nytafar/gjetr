// An endpoint is one string, `ws://100.x.y.z:7421/v1#<token>` (token URL-encoded in the fragment).
// Mirrors packages/transport/src/endpoint.ts and android/core Endpoint.kt.
import Foundation

public struct Endpoint: Equatable {
    public let scheme: String
    public let url: String
    public let token: String

    /** `host:port` for display. */
    public var address: String {
        let rest = url.components(separatedBy: "://").dropFirst().joined(separator: "://")
        return rest.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? rest
    }

    public static func parse(_ endpoint: String) throws -> Endpoint {
        let text = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let hash = text.firstIndex(of: "#") else { throw WireError("endpoint has no token (#...)") }
        let url = String(text[..<hash])
        guard let token = decodeComponent(String(text[text.index(after: hash)...])), !token.isEmpty else {
            throw WireError("bad endpoint \(url)")
        }
        guard let m = url.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*://", options: .regularExpression) else {
            throw WireError("bad endpoint \(url)")
        }
        let scheme = String(url[m].dropLast(3)).lowercased()
        return Endpoint(scheme: scheme, url: url, token: token)
    }

    public static func parseOrNil(_ endpoint: String) -> Endpoint? { try? parse(endpoint) }

    /** Like JS decodeURIComponent: `%XX` sequences as UTF-8; `+` stays `+`. Nil on a bad escape. */
    public static func decodeComponent(_ s: String) -> String? {
        if !s.contains("%") { return s }
        var out = [UInt8]()
        let u = Array(s.utf8)
        var i = 0
        while i < u.count {
            if u[i] == UInt8(ascii: "%") {
                guard i + 3 <= u.count, let v = UInt8(String(decoding: u[(i + 1)..<(i + 3)], as: UTF8.self), radix: 16) else { return nil }
                out.append(v)
                i += 3
            } else {
                out.append(u[i])
                i += 1
            }
        }
        return String(bytes: out, encoding: .utf8)
    }
}
