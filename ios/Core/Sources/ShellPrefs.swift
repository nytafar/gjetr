// The settings the pages draw by (shell bridge `prefs`), kept on the device. Defaults follow android
// UiPrefs.kt and NotifyPrefs.kt; a page's `set` is taken only for a name it knows, with a value of the
// default's type (a string pick only among the values the TS type names).
import Foundation

public final class ShellPrefs {
    /** Each setting a page may set, and its default. */
    public static let defaults: [String: Any] = [
        "theme": "system", "scale": 100, "lines": "two", "ind": "ring", "density": "roomy", "preset": "needs",
        "viewClaude": "native", "viewCodex": "native", "termFont": 13, "railKeys": 11,
        "usageSide": "workspace", "usageDock": "line", "usageNote": "always", "usageDockLayout": "stacked",
        "meter": "bar", "usageDensity": "roomy", "usageDetail": "auto", "usageWhich": "use",
        "notify": true,
        "permission": true, "question": true, "error": true, "done": true, "machineDown": true, "workers": false,
        "onScreen": false, "inCall": true, "quiet": false, "quietNeeds": true, "actions": true, "lock": "all",
        "background": false,
        "holdMusic": false, "holdMusicWorking": false, "holdStream": "",
        "assist": "openApp", "terminalEngine": "ghostty",
    ]

    /** The values a string setting may take (bridge.ts `PrefsMessage`); a name not here takes any string. */
    public static let choices: [String: Set<String>] = [
        "theme": ["natt", "dag", "system"], "lines": ["two", "one"], "ind": ["ring", "dot", "edge", "tag"],
        "density": ["roomy", "tight"], "preset": ["needs", "space", "machine", "recent"],
        "viewClaude": ["native", "terminal"], "viewCodex": ["native", "terminal"],
        "usageSide": ["workspace", "agents"], "usageDock": ["off", "line", "lines", "open"],
        "usageNote": ["off", "always", "near"], "usageDockLayout": ["side", "stacked", "tightest", "columns"],
        "meter": ["bar", "pips", "ring"], "usageDensity": ["roomy", "tight"], "usageDetail": ["auto", "sparse", "full"],
        "usageWhich": ["use", "all"], "lock": ["all", "hide"], "assist": ["callCos", "openApp"],
        "terminalEngine": ["ghostty", "termlib"],
    ]

    private let store: UserDefaults
    private let prefix = "prefs."
    /** The machine chips' selection; nil is All. */
    public private(set) var machine: String?

    public init(store: UserDefaults = .standard) {
        self.store = store
        machine = store.string(forKey: prefix + "machine")
    }

    public func value(_ name: String) -> Any? { store.object(forKey: prefix + name) ?? Self.defaults[name] }

    public func string(_ name: String) -> String { value(name) as? String ?? "" }
    public func int(_ name: String) -> Int { (value(name) as? NSNumber)?.intValue ?? 0 }
    public func bool(_ name: String) -> Bool { (value(name) as? NSNumber)?.boolValue ?? false }

    /** A page's `set`: [text] is the value as the page sent it (a string, or a number or boolean as JSON). True when taken. */
    @discardableResult
    public func set(_ name: String, _ text: String?) -> Bool {
        if name == "machine" {
            machine = text
            store.set(text, forKey: prefix + name)
            return true
        }
        guard let def = Self.defaults[name], let text else { return false }
        if let n = def as? NSNumber, JSON.isBool(n) {
            guard text == "true" || text == "false" else { return false }
            store.set(text == "true", forKey: prefix + name)
        } else if def is NSNumber {
            guard let v = Int(text) else { return false }
            store.set(v, forKey: prefix + name)
        } else {
            if let allowed = Self.choices[name], !allowed.contains(text) { return false }
            store.set(text, forKey: prefix + name)
        }
        return true
    }

    /** The theme that applies now: night or day. */
    public func resolved(systemDark: Bool) -> String {
        switch string("theme") {
        case "natt": "natt"
        case "dag": "dag"
        default: systemDark ? "natt" : "dag"
        }
    }

    /** The `prefs` message as it stands. */
    public func message(systemDark: Bool, version: String, canNotify: Bool, requireTap: Bool?, parkAfter: Int?, hostVersion: String?) -> String {
        var o: [String: Any] = ["v": bridgeVersion, "t": "prefs"]
        for (k, _) in Self.defaults { o[k] = value(k) }
        o["resolved"] = resolved(systemDark: systemDark)
        o["machine"] = machine as Any? ?? NSNull()
        o["version"] = version
        o["muteUntil"] = NSNull()
        o["canNotify"] = canNotify
        // iOS has no battery optimisation to turn off, and no assistant role: the pages read these as facts.
        o["battery"] = "unrestricted"
        o["assistant"] = false
        o["holdStreams"] = [[String: Any]]()
        o["requireTap"] = requireTap as Any? ?? NSNull()
        o["parkAfter"] = parkAfter as Any? ?? NSNull()
        o["hostVersion"] = hostVersion as Any? ?? NSNull()
        return JSON.text(o, sorted: true)
    }
}
