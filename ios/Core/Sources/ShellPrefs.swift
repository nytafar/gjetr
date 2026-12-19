// The settings the pages draw by (shell bridge `prefs`), kept on the device. Defaults follow android
// UiPrefs.kt and NotifyPrefs.kt; a page's `set` is taken only for a name it knows, with a value of the
// default's type (a string pick only among the values the TS type names).
import Foundation

/** Where the settings are kept: the app's defaults (iPad, iPhone), or a file the reader edits too (the Mac). */
public protocol PrefsStore: AnyObject {
    func value(_ name: String) -> Any?
    func set(_ name: String, _ value: Any?)
}

/** The app's defaults, each name under `prefs.`. */
final class DefaultsStore: PrefsStore {
    private let store: UserDefaults
    init(_ store: UserDefaults) { self.store = store }
    func value(_ name: String) -> Any? { store.object(forKey: "prefs." + name) }
    func set(_ name: String, _ value: Any?) { store.set(value, forKey: "prefs." + name) }
}

extension SettingsFile: PrefsStore {
    public func value(_ name: String) -> Any? { values[name] }
    public func set(_ name: String, _ value: Any?) { put(name, value) }
}

public final class ShellPrefs {
    /** Each setting a page may set, and its default. */
    public static let defaults: [String: Any] = [
        // The theme's axes (ADR-0016); `appearance` follows the device by default (Android's is dark).
        "appearance": "auto", "lightTheme": "default", "darkTheme": "default", "oledBlack": false,
        "densityAxis": "auto", "shapeAxis": "auto", "displayAxis": "auto", "readingSize": "follow", "termColors": "theme",
        "fontUi": "geist", "fontRead": "ui", "fontMono": "adwaita",
        "scale": 100, "lines": "two", "ind": "ring", "density": "roomy", "preset": "needs",
        "viewClaude": "native", "viewCodex": "native", "termFont": 13, "railKeys": 11,
        "usageSide": "workspace", "usageDock": "line", "usageNote": "always", "usageDockLayout": "stacked",
        "meter": "bar", "usageDensity": "roomy", "usageDetail": "auto", "usageWhich": "use",
        "notify": true,
        "permission": true, "question": true, "error": true, "done": true, "machineDown": true, "workers": false,
        "onScreen": false, "inCall": true, "quiet": false, "quietNeeds": true, "actions": true, "lock": "all",
        "background": false,
        "holdMusic": false, "holdMusicWorking": false, "holdStream": "",
        "assist": "openApp", "terminalEngine": "ghostty", "keepAwake": "charging", "filters": "auto", "termKeys": "text",
    ]

    /** The values a string setting may take (bridge.ts `PrefsMessage`); a name not here takes any string. */
    public static let choices: [String: Set<String>] = [
        "appearance": ["auto", "light", "dark"], "densityAxis": ["auto", "compact", "standard", "airy"],
        "shapeAxis": ["auto", "square", "soft", "round"], "displayAxis": ["auto", "screen", "ink"], "readingSize": ["follow", "s", "m", "l"],
        "termColors": ["theme", "dark", "light"], "lines": ["two", "one"], "ind": ["ring", "dot", "edge", "tag"],
        "density": ["roomy", "tight"], "preset": ["needs", "space", "machine", "recent"],
        "viewClaude": ["native", "terminal"], "viewCodex": ["native", "terminal"],
        "usageSide": ["workspace", "agents"], "usageDock": ["off", "line", "lines", "open"],
        "usageNote": ["off", "always", "near"], "usageDockLayout": ["side", "stacked", "tightest", "columns"],
        "meter": ["bar", "pips", "ring"], "usageDensity": ["roomy", "tight"], "usageDetail": ["auto", "sparse", "full"],
        "usageWhich": ["use", "all"], "lock": ["all", "hide"], "assist": ["callCos", "openApp"],
        "terminalEngine": ["ghostty", "termlib"], "keepAwake": ["off", "charging", "on"], "filters": ["auto", "menus", "chips"], "termKeys": ["text", "mac"],
    ]

    /** The notification rules this app's gate does not act on yet: workers, during a call, quiet hours. */
    public static let gateLater: Set<String> = ["workers", "inCall", "quiet", "quietNeeds"]

    /** What a number setting may be. */
    static let ranges: [String: ClosedRange<Int>] = ["scale": 50...200, "termFont": 6...36, "railKeys": 1...20]

    private let store: PrefsStore
    /** The file is written by hand too: each value is checked as it is read, and a wrong one is the default. */
    private let checked: Bool
    /** The machine chips' selection; nil is All. */
    public var machine: String? { store.value("machine") as? String }

    /** The theme tables, for what a theme or font setting may take; nil takes any id. */
    public var tables: ThemeTables?

    public init(store: UserDefaults = .standard, tables: ThemeTables? = nil) {
        self.store = DefaultsStore(store)
        self.tables = tables
        checked = false
        // The one setting before the axes (natt, dag, system) becomes the appearance.
        if let old = store.string(forKey: "prefs.theme") {
            if store.object(forKey: "prefs.appearance") == nil {
                store.set(["natt": "dark", "dag": "light"][old] ?? "auto", forKey: "prefs.appearance")
            }
            store.removeObject(forKey: "prefs.theme")
        }
    }

    public init(file: SettingsFile, tables: ThemeTables? = nil) {
        store = file
        self.tables = tables
        checked = true
    }

    public func value(_ name: String) -> Any? {
        guard let v = store.value(name), !checked || allows(name, v) else { return Self.defaults[name] }
        return v
    }

    /** The names held with a value that does not hold (from a file), for the log. */
    public var refused: [String] {
        Self.defaults.keys.filter { k in store.value(k).map { !allows(k, $0) } ?? false }.sorted()
    }

    public func string(_ name: String) -> String { value(name) as? String ?? "" }
    public func int(_ name: String) -> Int { (value(name) as? NSNumber)?.intValue ?? 0 }
    public func bool(_ name: String) -> Bool { (value(name) as? NSNumber)?.boolValue ?? false }

    /** Whether [v] is a value [name] may have: the default's type, and among its choices. */
    private func allows(_ name: String, _ v: Any) -> Bool {
        guard let def = Self.defaults[name] else { return false }
        if let n = def as? NSNumber, JSON.isBool(n) { return JSON.bool(v) != nil }
        if def is NSNumber {
            // A whole number: 12.5 would come back as another value than the file has.
            guard let i = JSON.int(v), Double(i) == JSON.double(v) else { return false }
            return Self.ranges[name]?.contains(i) ?? true
        }
        guard let text = v as? String else { return false }
        if let tables {
            switch name {
            case "lightTheme", "darkTheme": return tables.has(text, dark: name == "darkTheme")
            case "fontUi", "fontRead", "fontMono":
                let role = ["fontUi": "ui", "fontRead": "read", "fontMono": "mono"][name]!
                return tables.fontChoices[role]?.contains(text) == true
            default: break
            }
        }
        return Self.choices[name]?.contains(text) ?? true
    }

    /** A page's `set`: [text] is the value as the page sent it (a string, or a number or boolean as JSON). True when taken. */
    @discardableResult
    public func set(_ name: String, _ text: String?) -> Bool {
        if name == "machine" {
            store.set(name, text)
            return true
        }
        guard let def = Self.defaults[name], let text else { return false }
        let v: Any
        if let n = def as? NSNumber, JSON.isBool(n) {
            guard text == "true" || text == "false" else { return false }
            v = text == "true"
        } else if def is NSNumber {
            guard let i = Int(text) else { return false }
            v = i
        } else {
            v = text
        }
        guard allows(name, v) else { return false }
        store.set(name, v)
        return true
    }

    /** The `prefs` message as it stands. */
    public func message(theme: ResolvedTheme, version: String, canNotify: Bool, requireTap: Bool?, parkAfter: Int?, hostVersion: String?, termKeys: Bool = true) -> String {
        var o: [String: Any] = ["v": bridgeVersion, "t": "prefs"]
        for (k, _) in Self.defaults { o[k] = value(k) }
        // The gate here does not act on these yet (no calls, no notification service): left out, the settings page
        // does not offer them. They stay stored, so a choice made before comes back with the rule.
        for k in Self.gateLater { o[k] = nil }
        // Left out, the settings page does not offer it: a Mac has no key bar.
        if !termKeys { o["termKeys"] = nil }
        // What applies, resolved (the pages set these on <html>, theme-attrs.js); `resolved` is the older natt/dag.
        o["theme"] = theme.theme
        o["mode"] = theme.mode
        o["oled"] = theme.oled
        o["dens"] = theme.density
        o["shape"] = theme.shape
        o["read"] = theme.reading
        // The display (ADR-0020): iOS has no e-ink device, so auto is a screen; ink only when it is chosen.
        o["display"] = (value("displayAxis") as? String) == "ink" ? "ink" : "screen"
        o["resolved"] = theme.legacy
        o["fontUi"] = theme.fontUi
        o["fontRead"] = theme.fontRead
        o["fontMono"] = theme.fontMono
        // The host's own theme (host.theme) is not taken on iOS yet.
        o["hostTheme"] = NSNull()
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
