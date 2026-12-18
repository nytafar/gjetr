// Usage (design 10) as the pages draw it: the host's `usage` message with the rules applied, as android
// UsageShelf.kt `usageView` makes it and fixtures/bridge/shell/app.world.usage.json pins it. Plain data per
// account, clock times as strings ("17:30" today, "Fri 09:00" another day), and every field there, nulls
// included. Made anew each time it is drawn, so a window that has reset since claims no figure.
import Foundation

public enum UsageView {
    private static let stale: Double = 15 * 60, old: Double = 2 * 60 * 60
    private static let ranks = ["unknown", "ok", "warn", "critical", "full"]

    static func level(_ percent: Int?) -> String {
        guard let percent else { return "unknown" }
        return percent >= 100 ? "full" : percent >= 90 ? "critical" : percent >= 75 ? "warn" : "ok"
    }

    /** "17:30" today, "Fri 09:00" ([short]: "Fri") another day; English, as the pages' words are. */
    private struct Clocks {
        private let today: Date
        private let calendar: Calendar
        private let time = DateFormatter(), day = DateFormatter()

        init(now: Date, zone: TimeZone) {
            today = now
            var c = Calendar(identifier: .gregorian)
            c.timeZone = zone
            calendar = c
            for (f, format) in [(time, "HH:mm"), (day, "EEE")] {
                f.locale = Locale(identifier: "en_US_POSIX")
                f.timeZone = zone
                f.dateFormat = format
            }
        }

        func long(_ d: Date) -> String { calendar.isDate(d, inSameDayAs: today) ? time.string(from: d) : "\(day.string(from: d)) \(time.string(from: d))" }
        func short(_ d: Date) -> String { calendar.isDate(d, inSameDayAs: today) ? time.string(from: d) : day.string(from: d) }
    }

    private static func date(_ v: Any?) -> Date? {
        guard let s = v as? String else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    private static func floored(_ v: Any?) -> Int? { JSON.double(v).map { Int($0.rounded(.down)) } }
    private static func orNull(_ v: Any?) -> Any { v ?? NSNull() }

    /**
     * The picture of [body], which came at [received], at [now]. A time of the host's (`asOf`, `retryAt`) is moved
     * by how far its clock was from this one when the body came; resets and `usableAt` are the provider's own.
     */
    public static func of(_ body: [String: Any], host: String?, received: Date, now: Date = Date(), zone: TimeZone = .current) -> [String: Any] {
        let skew = date(body["at"]).map { received.timeIntervalSince($0) } ?? 0
        let hosts: (Any?) -> Date? = { date($0)?.addingTimeInterval(skew) }
        let clocks = Clocks(now: now, zone: zone)
        let accounts = body["accounts"] as? [[String: Any]] ?? []
        let newest = accounts.flatMap { ($0["windows"] as? [[String: Any]] ?? []).compactMap { hosts($0["asOf"]) } }.max()
        let passed = newest.map { now.timeIntervalSince($0) }
        return [
            "readAt": orNull(newest.map(clocks.long)),
            "age": passed.map { $0 > old ? "old" : $0 > stale ? "aging" : "fresh" } ?? "none",
            "host": orNull(host),
            "total": accounts.count,
            "accounts": accounts.map { account($0, now, clocks, hosts, host ?? "the host") },
            "problems": body["problems"] as? [Any] ?? [],
        ]
    }

    private static func window(_ w: [String: Any], _ now: Date, _ clocks: Clocks, _ hosts: (Any?) -> Date?) -> [String: Any] {
        let id = w["id"] as? String ?? ""
        let main = id == "5h" || id == "7d"
        let resets = date(w["resetsAt"])
        let rolled = resets.map { $0 <= now } ?? false
        let percent = rolled ? nil : floored(w["usedPercent"])
        var pace: [String: Any]?
        if let percent, let resets, let mins = JSON.int(w["windowMins"]), mins >= 24 * 60 {
            let at = (min(max(1 - resets.timeIntervalSince(now) / (Double(mins) * 60), 0), 1) * 100).rounded() / 100
            pace = ["at": at, "ahead": Double(percent) > at * 100 + 10]
        }
        return [
            "id": id, "code": main ? id : w["label"] as? String ?? id, "scoped": !main,
            "percent": orNull(percent), "level": level(percent),
            "reset": orNull(rolled ? nil : resets.map(clocks.long)), "resetShort": orNull(rolled ? nil : resets.map(clocks.short)),
            "rolled": orNull(rolled ? resets.map(clocks.long) : nil),
            "stale": hosts(w["asOf"]).map { now.timeIntervalSince($0) > stale } ?? true,
            "pace": orNull(pace),
        ]
    }

    private static func account(_ a: [String: Any], _ now: Date, _ clocks: Clocks, _ hosts: (Any?) -> Date?, _ host: String) -> [String: Any] {
        let windows = (a["windows"] as? [[String: Any]] ?? []).map { window($0, now, clocks, hosts) }
        let usableAt = date(a["usableAt"]), usable = usableAt.map(clocks.long)
        var state = a["state"] as? String ?? "unknown"
        if state == "blocked", let usableAt, usableAt <= now { state = "blockEnded" }
        if !["ok", "blocked", "blockEnded", "relogin"].contains(state) { state = "unknown" }
        let blocked = state == "blocked"
        let by = (a["blockedBy"] as? String).flatMap { ["credits", "workspace", "limit"].contains($0) ? $0 : nil }

        var notes: [[String: Any]] = []
        func note(_ kind: String, _ level: String, _ detail: Int, _ text: String) { notes.append(["kind": kind, "level": level, "detail": detail, "text": text]) }
        switch state {
        case "blocked":
            let what = ["credits": "Out of credits", "workspace": "Blocked by the workspace", "limit": "At the limit"][by ?? ""] ?? "Blocked"
            note("state", "full", 1, usable.map { "\(what) · usable \($0)" } ?? what)
        case "blockEnded": note("state", "ok", 1, "Usable again from \(usable ?? "") · not read since")
        case "relogin": note("state", "warn", 1, "Needs login on \(host)")
        case "unknown": note("state", "unknown", 1, "Not read yet")
        default: break
        }
        for w in windows {
            let level = w["level"] as? String ?? "", code = w["code"] as? String ?? ""
            if ["warn", "critical", "full"].contains(level), let reset = w["reset"] as? String, !(blocked && level == "full") {
                note(w["scoped"] as? Bool == true ? "reset-scoped" : "reset", level, 1, "\(code) resets \(reset)")
                notes[notes.count - 1]["only"] = 1
            }
            if (w["pace"] as? [String: Any])?["ahead"] as? Bool == true { note("pace", "ok", 3, "\(code) ahead of pace") }
        }
        let credits = a["credits"] as? [String: Any]
        if let credits {
            if JSON.bool(credits["unlimited"]) == true { note("credits", "ok", 3, "Unlimited credits") }
            else if let balance = credits["balance"] as? String { note("credits", "ok", 3, "\(balance) credits") }
        }

        var tight = windows.first
        var most = -1
        for w in windows { if let p = w["percent"] as? Int, p > most { (tight, most) = (w, p) } }
        let worst = windows.compactMap { ranks.firstIndex(of: $0["level"] as? String ?? "") }.reduce(1, max)
        let running = JSON.int(a["running"]) ?? 0, isDefault = JSON.bool(a["isDefault"]) == true
        return [
            "id": a["id"] as? String ?? "", "provider": a["provider"] as? String ?? "", "label": a["label"] as? String ?? "",
            "plan": a["plan"] as? String ?? "", "running": running, "isDefault": isDefault, "inUse": running > 0 || isDefault,
            "state": state, "usableAt": orNull(usable), "blockedBy": orNull(by),
            "level": blocked ? "full" : ranks[worst], "tight": orNull(tight), "windows": windows,
            "credits": orNull(credits.map { c -> [String: Any] in
                ["unlimited": orNull(JSON.bool(c["unlimited"])), "balance": orNull(c["balance"] as? String),
                 "usedPercent": orNull(floored(c["usedPercent"])), "resetsAt": orNull(date(c["resetsAt"]).map(clocks.long))]
            }),
            "failing": orNull((a["failing"] as? [String: Any]).map { f -> [String: Any] in
                ["kind": f["kind"] as? String ?? "", "retryAt": orNull(hosts(f["retryAt"]).map(clocks.long))]
            }),
            "notes": notes,
        ]
    }
}
