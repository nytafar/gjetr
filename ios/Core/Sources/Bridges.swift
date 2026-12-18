// The app's ends of the two page bridges, as text: what goes to a page and how a page's message is read.
// Ported from android SessionBridge3.kt (the native view's bridge) and ShellBridge.kt (the agents panel, the
// workspace panel and the settings page); both are checked against fixtures/bridge, as the Kotlin and TS
// sides are. The pages are apps/ui/src/native/bridge.ts and apps/ui/src/shell/bridge.ts.
import Foundation

public let bridgeVersion = 1

public enum SessionCodec {
    /** The canonical `sub` body for one terminal's session. */
    public static func what(addr: String) -> String { #"{"kind":"session","addr":\#(JSON.quote(addr))}"# }

    public static let whatWorkspace = #"{"kind":"workspace"}"#
    public static let whatAlerts = #"{"kind":"alerts"}"#

    public static func state(_ phase: String, code: String? = nil, message: String? = nil) -> String {
        var o: [String: Any] = ["v": bridgeVersion, "t": "state", "phase": phase]
        if let code { o["code"] = code }
        if let message { o["message"] = message }
        return JSON.text(o)
    }

    /** The page's phase from a subscription message: nil when it does not change it. */
    public static func phase(_ m: Subs3.Message) -> String? {
        switch m.t {
        case "sub.snap", "sub.patch": return state("live")
        case "sub.end":
            let code = m.code ?? "host"
            switch code {
            case "no-session": return state("closed", code: code, message: "the agent has no session the host can read")
            case "exited": return state("closed", code: code, message: "the agent exited")
            case "switched": return state("closed", code: code, message: "another agent took over the terminal")
            case "host": return state("closed", code: code, message: "the host closed it")
            case "unknown-terminal": return state("failed", code: code, message: "the host does not know this terminal")
            case "too-many": return state("failed", code: code, message: "too many sessions are open on this device")
            case "unsupported": return state("failed", code: code, message: "this terminal has no session the app can show")
            default: return state("failed", code: code, message: code)
            }
        default: return nil
        }
    }

    /** A subscription message for a page; the body goes in as the host sent it (the page parses it). */
    public static func sub(_ m: Subs3.Message) -> String {
        var head = #"{"t":\#(JSON.quote(m.t))"#
        if let e = m.epoch { head += #","epoch":\#(JSON.quote(e))"# }
        if let r = m.rev { head += #","rev":\#(r)"# }
        if let c = m.code { head += #","code":\#(JSON.quote(c))"# }
        let body = m.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "null" : m.body
        return #"{"v":\#(bridgeVersion),"t":"sub","m":\#(head),"body":\#(body)}}"#
    }

    public static func reply(id: String, _ rep: Subs3.Rep) -> String {
        guard let code = rep.code else {
            let body = rep.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "null" : rep.body
            return #"{"v":\#(bridgeVersion),"t":"reply","id":\#(JSON.quote(id)),"ok":true,"body":\#(body)}"#
        }
        let message = (JSON.parse(rep.body) as? [String: Any])?["message"] as? String
        return error(id: id, code: code, message: message ?? code)
    }

    public static func ok(id: String) -> String { #"{"v":\#(bridgeVersion),"t":"reply","id":\#(JSON.quote(id)),"ok":true}"# }

    public static func error(id: String, code: String, message: String) -> String {
        JSON.text(["v": bridgeVersion, "t": "reply", "id": id, "ok": false, "code": code, "message": message] as [String: Any])
    }

    /** The terminal's facts the session does not hold (`term`). */
    public static func term(attention: String?, link: Bool, name: String?) -> String {
        var o: [String: Any] = ["v": bridgeVersion, "t": "term", "attention": attention as Any? ?? NSNull(), "link": link]
        if let name { o["name"] = name }
        return JSON.text(o)
    }

    public static func finished(addr: String, name: String) -> String {
        JSON.text(["v": bridgeVersion, "t": "finished", "addr": addr, "name": name])
    }

    /** A page message: its `t` and the parsed object; nil for one that is not a v1 bridge message. */
    public static func decode(_ text: String) -> (t: String, o: [String: Any])? {
        guard let o = JSON.parse(text) as? [String: Any], JSON.int(o["v"]) == bridgeVersion, let t = o["t"] as? String else { return nil }
        return (t, o)
    }
}

/** What a shell page asks of the app (bridge.ts `ShellPageMessage`). */
public enum ShellMessage: Equatable {
    case ready
    case resync
    case open(key: String)
    case call(lineId: String)
    /** [value] as the page's JSON text; nil clears. */
    case set(name: String, value: String?)
    case go(to: String)
    case pin
    case voice(act: String)
    case depth(Int)
    case zones
    case req(id: String, body: String, t: String)
}

public enum ShellCodec {
    /** What a shell page may ask the host (#34). */
    public static let requests: Set<String> = ["term.start", "term.stop", "term.mark"]
    /** What the settings page asks that the app makes itself as shell messages. */
    public static let appRequests: Set<String> = ["host.setting", "claude.hook"]
    /** Where the middle goes when its terminal ended but its line lives on in another (`term.info`'s movedTo): a
     *  Codex Gjetr started opens on its server's terminal, and gets its own with the first turn. Nil: stay. */
    public static func movedTo(from addr: String, _ info: [String: Any]) -> String? {
        guard info["addr"] as? String == addr, info["live"] as? Bool == false, let next = info["movedTo"] as? String, !next.isEmpty, next != addr else { return nil }
        return next
    }

    public static let goTargets: Set<String> = ["settings", "back", "androidNotifications", "battery", "usage", "pair", "watch", "assistant"]

    public static func decode(_ text: String) -> ShellMessage? {
        guard let o = JSON.parse(text) as? [String: Any], JSON.int(o["v"]) == bridgeVersion, let t = o["t"] as? String else { return nil }
        switch t {
        case "ready": return .ready
        case "resync": return .resync
        case "open": return (o["key"] as? String).map { .open(key: $0) }
        case "call": return (o["lineId"] as? String).map { .call(lineId: $0) }
        case "set":
            guard let name = o["name"] as? String, o.keys.contains("value") else { return nil }
            let v = o["value"]
            if v is NSNull { return .set(name: name, value: nil) }
            if let s = v as? String { return .set(name: name, value: s) }
            if let n = v as? NSNumber { return .set(name: name, value: JSON.text(n)) }
            return nil
        case "go":
            guard let to = o["to"] as? String, goTargets.contains(to) else { return nil }
            return .go(to: to)
        case "pin": return .pin
        case "voice": return (o["act"] as? String).map { .voice(act: $0) }
        case "depth": return JSON.int(o["depth"]).map { .depth(max(0, $0)) }
        case "zones": return o["rects"] is [Any] ? .zones : nil
        case "req":
            guard let id = o["id"] as? String, let body = o["body"] as? [String: Any] else { return nil }
            return .req(id: id, body: JSON.text(body), t: body["t"] as? String ?? "")
        default: return nil
        }
    }

    public static func back() -> String { #"{"v":1,"t":"back"}"# }

    /** The keyboard's focus goes into a panel: its `list`, or the agents' search (`find`). */
    public static func focus(_ what: String) -> String { JSON.text(["v": bridgeVersion, "t": "focus", "what": what] as [String: Any]) }

    /** The agent before (-1) or after (1) the one in the middle, in the agents panel's order. */
    public static func step(by: Int, waiting: Bool) -> String { JSON.text(["v": bridgeVersion, "t": "step", "by": by, "waiting": waiting] as [String: Any]) }

    public static func panel(pin: String?, voice: [String: Any]? = nil) -> String {
        JSON.text(["v": bridgeVersion, "t": "panel", "pin": pin as Any? ?? NSNull(), "voice": voice as Any? ?? NSNull()] as [String: Any])
    }

    /**
     * The `world`: what the panels list. The machines, spaces, agents and shells are the page's own (it follows
     * the workspace itself); the host's lines stand in for the agents until it has it, and the Chief of Staff.
     */
    public static func world(link: LinkState, host: String?, current: String?, lines: [[String: Any]], now: Int64, usage: [String: Any]? = nil) -> String {
        let rows = lines.map { line($0, host: host) }
        var o: [String: Any] = [
            "v": bridgeVersion, "t": "world", "now": now, "link": link.rawValue,
            "current": current as Any? ?? NSNull(),
            "machines": [Any](), "spaces": [Any](), "shells": [Any](),
            "cos": rows.filter { ($0["agent"] as? String) == "cos" }.sorted { ($0["pinned"] as? Bool ?? false) && !($1["pinned"] as? Bool ?? false) },
            "agents": rows.filter { ($0["agent"] as? String) != "cos" },
        ]
        if let host { o["host"] = host }
        if let usage { o["usage"] = usage }
        return JSON.text(o)
    }

    /** A line as a row (ShellBridge.kt `line`). */
    public static func line(_ l: [String: Any], host: String?) -> [String: Any] {
        let id = l["id"] as? String ?? ""
        let cos = (l["kind"] as? String) == "cos"
        var o: [String: Any] = [
            "key": "line:" + id, "lineId": id,
            "machine": (l["machine"] as? String) ?? host ?? "",
            "name": l["title"] as? String ?? id,
        ]
        if cos { o["agent"] = "cos" } else if let a = l["agent"] as? String { o["agent"] = a }
        let activity = Lines.effectiveActivity(l)
        o["state"] = switch activity {
        case "waiting": "blocked"
        case "working": "working"
        case "done": "done"
        default: "idle"
        }
        if let at = Lines.changedAtMs(l) { o["at"] = at }
        o["pinned"] = Lines.isPinned(l)
        if activity == nil { o["offline"] = true }
        if cos {
            let sub = (l["subtitle"] as? String)?.trimmingCharacters(in: .whitespaces)
            o["note"] = ["CoS", sub].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " · ")
        } else {
            if let cwd = l["cwd"] as? String { o["cwd"] = cwd }
            if let w = (l["where"] as? String) ?? (l["subtitle"] as? String), !w.trimmingCharacters(in: .whitespaces).isEmpty { o["where"] = w }
        }
        return o
    }
}

/** How lines read (android core LineOrder.kt). */
public enum Lines {
    public static func isPinned(_ l: [String: Any]) -> Bool { JSON.bool(l["pinned"]) ?? ((l["kind"] as? String) == "cos") }

    /** waiting, working, done, idle; nil when offline. */
    public static func effectiveActivity(_ l: [String: Any]) -> String? {
        if (l["state"] as? String) == "offline" { return nil }
        if let a = l["activity"] as? String { return a }
        return (l["state"] as? String) == "working" ? "working" : "idle"
    }

    public static func changedAtMs(_ l: [String: Any]) -> Int64? {
        guard let s = l["changedAt"] as? String else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return Int64((d.timeIntervalSince1970 * 1000).rounded()) }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s).map { Int64(($0.timeIntervalSince1970 * 1000).rounded()) }
    }
}
