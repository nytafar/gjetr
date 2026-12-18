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
    public let fontDefaults: [String: String]
    public let fontChoices: [String: [String]]
    /** Colours by "theme/mode/oled" (`default/dark/1`), each role a CSS hex. */
    public let palettes: [String: [String: String]]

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
        fontDefaults = fonts["defaults"] as? [String: String] ?? [:]
        fontChoices = fonts["choices"] as? [String: [String]] ?? [:]
        var p: [String: [String: String]] = [:]
        for x in pals {
            guard let t = x["theme"] as? String, let m = x["mode"] as? String, let c = x["colors"] as? [String: String] else { continue }
            p["\(t)/\(m)/\((x["oled"] as? Bool ?? false) ? 1 : 0)"] = c
        }
        palettes = p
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
}

/** What applies now; the names are the pages' (`prefs`, theme-attrs.js). */
public struct ResolvedTheme: Equatable {
    public let theme: String
    public let dark: Bool
    public let oled: Bool
    public let density: String
    public let shape: String
    public let reading: String
    public let fontUi: String
    public let fontRead: String
    public let fontMono: String

    public var mode: String { dark ? "dark" : "light" }
    /** The old attribute (`natt`, `dag`), for a page that reads only that. */
    public var legacy: String { dark ? "natt" : "dag" }

    /** The page address's theme query (theme-attrs.js THEME_QUERY). */
    public var query: [(String, String)] {
        [("theme", theme), ("mode", mode), ("oled", oled ? "1" : "0"), ("dens", density), ("shape", shape), ("read", reading),
         ("fontUi", fontUi), ("fontRead", fontRead), ("fontMono", fontMono)]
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
                             fontUi: font("ui", "fontUi"), fontRead: font("read", "fontRead"), fontMono: font("mono", "fontMono"))
    }
}
