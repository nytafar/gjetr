// Small JSON helpers over Foundation's JSONSerialization. The shell opens few bodies and builds few
// messages, so it works on dictionaries rather than Codable types; what it passes on stays text.
import Foundation

public enum JSON {
    public static func parse(_ data: Data) -> Any? {
        if data.isEmpty { return nil }
        return try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }

    public static func parse(_ text: String) -> Any? { parse(Data(text.utf8)) }

    /** [value] as JSON text (`null` for nil or NSNull). Slashes are left alone. */
    public static func text(_ value: Any?, sorted: Bool = false) -> String {
        guard let value, !(value is NSNull) else { return "null" }
        var opts: JSONSerialization.WritingOptions = [.fragmentsAllowed, .withoutEscapingSlashes]
        if sorted { opts.insert(.sortedKeys) }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: opts) else { return "null" }
        return String(decoding: data, as: UTF8.self)
    }

    /** A string as a JSON string literal. */
    public static func quote(_ s: String) -> String { text(s) }

    /** A JSON number that is not a boolean, as an Int. */
    public static func int(_ v: Any?) -> Int? {
        guard let n = v as? NSNumber, !isBool(n) else { return nil }
        return n.intValue
    }

    public static func int64(_ v: Any?) -> Int64? {
        guard let n = v as? NSNumber, !isBool(n) else { return nil }
        return n.int64Value
    }

    public static func double(_ v: Any?) -> Double? {
        guard let n = v as? NSNumber, !isBool(n) else { return nil }
        return n.doubleValue
    }

    public static func bool(_ v: Any?) -> Bool? {
        guard let n = v as? NSNumber, isBool(n) else { return nil }
        return n.boolValue
    }

    public static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }

    /** Deep equality of two parsed JSON values, booleans apart from numbers. */
    public static func equal(_ a: Any?, _ b: Any?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case (is NSNull, is NSNull): return true
        case let (x as [String: Any], y as [String: Any]):
            guard x.count == y.count else { return false }
            return x.allSatisfy { k, v in y.keys.contains(k) && equal(v, y[k]) }
        case let (x as [Any], y as [Any]):
            return x.count == y.count && zip(x, y).allSatisfy { equal($0, $1) }
        case let (x as String, y as String): return x == y
        case let (x as NSNumber, y as NSNumber):
            return isBool(x) == isBool(y) && x == y
        default: return false
        }
    }
}
