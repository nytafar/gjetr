// The theme's choices resolved (ADR-0016), as android ThemeResolver.kt: the settings (appearance, a light and a
// dark theme, OLED black, density, shape, reading size, the fonts) against what only the device knows (its dark
// mode, whether it is a tablet). The tables come from packages/theme through scripts/gen-themes.mjs (the app's
// bundled themes.json): which themes exist with which modes, what `auto` means, the font choices, and the colours
// the shell draws itself.
import Foundation

public struct ThemeTables {
    public struct Theme { public let id: String; public let light: Bool; public let dark: Bool }

    public let defaultTheme: String
    public let hostTheme: String
    public let themes: [Theme]
    /** `auto`'s density and shape on a phone and on a tablet. */
    public let phone: (density: String, shape: String)
    public let tablet: (density: String, shape: String)
    /** By shape, in points: `pill` for what is pressed, `box` for what holds such (packages/theme ROUND_ENDS). */
    public let roundEnds: [String: [String: Int]]
    public let fontDefaults: [String: String]
    public let fontChoices: [String: [String]]
    /** Colours by "theme/mode/oled" (`default/dark/1`), each role a CSS hex. */
    public let palettes: [String: [String: String]]
    /** The terminal's 16 ANSI colours, keyed as [palettes]. */
    public let ansis: [String: [String]]

    /** The tables from themes.json; nil when it is not one. */
    public init?(json: Data) {
        guard let o = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
              let def = o["default"] as? String, let host = o["host"] as? String,
              let list = o["themes"] as? [[String: Any]], let axis = o["axis"] as? [String: [String: String]],
              let fonts = o["fonts"] as? [String: Any], let pals = o["palettes"] as? [[String: Any]] else { return nil }
        defaultTheme = def
        hostTheme = host
        themes = list.compactMap { t in
            (t["id"] as? String).map { Theme(id: $0, light: t["light"] as? Bool ?? false, dark: t["dark"] as? Bool ?? false) }
        }
        phone = (axis["phone"]?["density"] ?? "standard", axis["phone"]?["shape"] ?? "soft")
        tablet = (axis["tablet"]?["density"] ?? "standard", axis["tablet"]?["shape"] ?? "soft")
        roundEnds = o["roundEnds"] as? [String: [String: Int]] ?? [:]
        fontDefaults = fonts["defaults"] as? [String: String] ?? [:]
        fontChoices = fonts["choices"] as? [String: [String]] ?? [:]
        var p: [String: [String: String]] = [:]
        var a: [String: [String]] = [:]
        for x in pals {
            guard let t = x["theme"] as? String, let m = x["mode"] as? String, let c = x["colors"] as? [String: String] else { continue }
            let key = "\(t)/\(m)/\((x["oled"] as? Bool ?? false) ? 1 : 0)"
            p[key] = c
            if let ansi = x["ansi"] as? [String], ansi.count == 16 { a[key] = ansi }
        }
        palettes = p
        ansis = a
    }

    /** Only the default theme in both modes, for when the bundle has no themes.json (unit tests). */
    public static let fallback = ThemeTables(json: Data(#"{"default":"default","host":"omarchy","themes":[{"id":"default","light":true,"dark":true}],"axis":{"phone":{"density":"standard","shape":"soft"},"tablet":{"density":"airy","shape":"round"}},"fonts":{"defaults":{"ui":"geist","read":"ui","mono":"adwaita"},"choices":{"ui":["geist"],"read":["ui"],"mono":["adwaita"]}},"palettes":[]}"#.utf8))!

    /** Whether [id] has that mode here (the host's theme is not known to the shell: ADR-0016's `host.theme` is not ported). */
    public func has(_ id: String, dark: Bool) -> Bool {
        themes.contains { $0.id == id && (dark ? $0.dark : $0.light) }
    }

    public func colors(_ theme: String, dark: Bool, oled: Bool) -> [String: String]? {
        palettes["\(theme)/\(dark ? "dark" : "light")/\(oled ? 1 : 0)"] ?? palettes["\(theme)/\(dark ? "dark" : "light")/0"]
    }

    public func ansi(_ theme: String, dark: Bool, oled: Bool) -> [String]? {
        ansis["\(theme)/\(dark ? "dark" : "light")/\(oled ? 1 : 0)"] ?? ansis["\(theme)/\(dark ? "dark" : "light")/0"]
    }
}

/** What applies now; the names are the pages' (`prefs`, theme-attrs.js). */
public struct ResolvedTheme: Equatable {
    public let theme: String
    public let dark: Bool
    public let oled: Bool
    public let density: String
    public let shape: String
    public let reading: String
    /** `screen` or `ink` (ADR-0020). iOS has no e-ink device, so auto is a screen; ink only when it is chosen. */
    public let display: String
    /** `off` or `on`: zen puts the pages' secondary detail away (axes.css `data-zen`). */
    public let zen: String
    public let fontUi: String
    public let fontRead: String
    public let fontMono: String

    public var mode: String { dark ? "dark" : "light" }
    /** The old attribute (`natt`, `dag`), for a page that reads only that. */
    public var legacy: String { dark ? "natt" : "dag" }

    /** The page address's theme query (fixtures/theme/query.json). */
    public var query: [(String, String)] {
        [("theme", theme), ("mode", mode), ("oled", oled ? "1" : "0"), ("dens", density), ("shape", shape), ("read", reading),
         ("display", display), ("zen", zen), ("fontUi", fontUi), ("fontRead", fontRead), ("fontMono", fontMono)]
    }

    public static func resolve(_ prefs: ShellPrefs, systemDark: Bool, tablet: Bool, tables: ThemeTables) -> ResolvedTheme {
        let dark: Bool = switch prefs.string("appearance") {
        case "dark": true
        case "light": false
        default: systemDark
        }
        let oled = dark && prefs.bool("oledBlack")
        let chosen = prefs.string(dark ? "darkTheme" : "lightTheme")
        let theme = tables.has(chosen, dark: dark) ? chosen : tables.defaultTheme
        let auto = tablet ? tables.tablet : tables.phone
        let density = prefs.string("densityAxis") == "auto" ? auto.density : prefs.string("densityAxis")
        let shape = prefs.string("shapeAxis") == "auto" ? auto.shape : prefs.string("shapeAxis")
        func font(_ role: String, _ name: String) -> String {
            let v = prefs.string(name)
            return tables.fontChoices[role]?.contains(v) == true ? v : (tables.fontDefaults[role] ?? v)
        }
        return ResolvedTheme(theme: theme, dark: dark, oled: oled, density: density, shape: shape, reading: prefs.string("readingSize"),
                             display: prefs.string("displayAxis") == "ink" ? "ink" : "screen",
                             zen: prefs.string("zen") == "on" ? "on" : "off",
                             fontUi: font("ui", "fontUi"), fontRead: font("read", "fontRead"), fontMono: font("mono", "fontMono"))
    }
}

/** The terminal's colours (ADR-0016), as android TerminalColors and ThemeResolver.terminal: the palette shown, or
 *  always the dark or the light theme picked (`termColors`). Each a `#rrggbb`; the selection is flattened over the
 *  ground, since the engine draws it without alpha. */
public struct TerminalPalette: Equatable {
    public let foreground: String
    public let background: String
    public let cursor: String
    public let selection: String
    public let ansi: [String]

    public static func of(_ prefs: ShellPrefs, shown: ResolvedTheme, tables: ThemeTables) -> TerminalPalette? {
        let (theme, dark, oled): (String, Bool, Bool) = switch prefs.string("termColors") {
        case "dark": (prefs.string("darkTheme"), true, prefs.bool("oledBlack"))
        case "light": (prefs.string("lightTheme"), false, false)
        default: (shown.theme, shown.dark, shown.oled)
        }
        func pick(_ t: String) -> ([String: String], [String])? {
            guard let c = tables.colors(t, dark: dark, oled: oled), let a = tables.ansi(t, dark: dark, oled: oled) else { return nil }
            return (c, a)
        }
        guard let (c, a) = pick(theme) ?? pick(tables.defaultTheme),
              let fg = c["term-fg"], let bg = c["term-bg"].map(opaque), let cur = c["term-cursor"] else { return nil }
        return TerminalPalette(foreground: opaque(fg), background: bg, cursor: opaque(cur),
                               selection: flatten(c["term-selection"] ?? fg, over: bg), ansi: a.map(opaque))
    }

    /** `#rrggbb` of a `#rrggbb` or `#rrggbbaa` (its alpha dropped). */
    static func opaque(_ hex: String) -> String {
        let h = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        return "#" + h.prefix(6).lowercased()
    }

    /** [hex] at its alpha over the opaque [under], as one opaque `#rrggbb`. */
    static func flatten(_ hex: String, over under: String) -> String {
        let h = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard h.count == 8, let o = UInt32(h, radix: 16), let u = UInt32(under.dropFirst(), radix: 16) else { return opaque(hex) }
        let a = o & 0xff
        func ch(_ shift: UInt32) -> UInt32 {
            let ov = (o >> (shift + 8)) & 0xff, uv = (u >> shift) & 0xff
            return (ov * a + uv * (255 - a) + 127) / 255
        }
        return String(format: "#%02x%02x%02x", ch(16), ch(8), ch(0))
    }
}
