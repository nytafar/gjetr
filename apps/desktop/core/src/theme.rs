//! What applies now (ADR-0016): the settings against what only the desktop knows. The colours are computed once,
//! in packages/theme; this reads the finished tables (`themes.json`) and Omarchy's own theme from the same place.
use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::prefs::Prefs;

/// The theme that follows the desktop's.
pub const DESKTOP: &str = "omarchy";
const FALLBACK: &str = "default";

/// One theme in one mode, OLED black or not.
#[derive(Debug, Clone, PartialEq, Default)]
struct Palette {
    colors: BTreeMap<String, String>,
    ansi: Vec<String>,
}

type Palettes = BTreeMap<(String, bool, bool), Palette>;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Tables {
    /// Each theme, and whether it has a light and a dark mode.
    themes: BTreeMap<String, (bool, bool)>,
    fonts: BTreeMap<String, Vec<String>>,
    font_defaults: BTreeMap<String, String>,
    palettes: Palettes,
}

fn palettes(list: &Value) -> Palettes {
    let one = |p: &Value| {
        let colors = p["colors"].as_object()?.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))).collect();
        let ansi: Vec<String> = p["ansi"].as_array()?.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
        let key = (p["theme"].as_str()?.to_owned(), p["mode"].as_str()? == "dark", p["oled"] == true);
        (ansi.len() == 16).then_some((key, Palette { colors, ansi }))
    };
    list.as_array().into_iter().flatten().filter_map(one).collect()
}

impl Tables {
    /// From the pages' `themes.json` (ios/scripts/gen-themes.mjs).
    pub fn read(text: &str) -> Option<Tables> {
        let o: Value = serde_json::from_str(text).ok()?;
        let themes = o["themes"].as_array()?.iter();
        let choices = o["fonts"]["choices"].as_object()?.iter();
        let defaults = o["fonts"]["defaults"].as_object()?.iter();
        Some(Tables {
            themes: themes.filter_map(|t| Some((t["id"].as_str()?.to_owned(), (t["light"] == true, t["dark"] == true)))).collect(),
            fonts: choices
                .map(|(k, v)| (k.clone(), v.as_array().into_iter().flatten().filter_map(|f| f.as_str().map(str::to_owned)).collect()))
                .collect(),
            font_defaults: defaults.filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))).collect(),
            palettes: palettes(&o["palettes"]),
        })
    }

    /// Whether a setting may name the theme for that mode. The desktop's may always be asked for: it is what the
    /// default is where the desktop has none.
    pub(crate) fn has(&self, id: &str, dark: bool) -> bool {
        id == DESKTOP || self.themes.get(id).is_some_and(|&(l, d)| if dark { d } else { l })
    }

    pub(crate) fn fonts(&self, role: &str) -> &[String] {
        self.fonts.get(role).map_or(&[], Vec::as_slice)
    }
}

/// The theme the desktop shows, as apps/desktop/pages/theme.ts makes it of Omarchy's.
#[derive(Debug, Clone, PartialEq)]
pub struct DesktopTheme {
    pub name: String,
    css: String,
    palettes: Palettes,
}

impl DesktopTheme {
    pub fn read(text: &str) -> Option<DesktopTheme> {
        let o: Value = serde_json::from_str(text).ok()?;
        let palettes = palettes(&o["modes"]);
        (!palettes.is_empty()).then_some(())?;
        Some(DesktopTheme { name: o["name"].as_str()?.into(), css: o["css"].as_str()?.into(), palettes })
    }

    fn has(&self, dark: bool) -> bool {
        self.palettes.keys().any(|k| k.1 == dark)
    }
}

/// What only the desktop knows.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Desktop {
    /// It prefers dark, where it has no theme of its own to say so.
    pub dark: bool,
    pub theme: Option<DesktopTheme>,
    /// The radius of its windows' corners in pixels, when it says.
    pub rounding: Option<u32>,
    /// Its font for text of one width.
    pub mono: Option<String>,
    /// Something there shows notifications.
    pub notifies: bool,
}

/// What applies. The names are the pages' (`prefs`, apps/ui/src/theme-attrs.js).
#[derive(Debug, Clone, PartialEq)]
pub struct Applied {
    pub theme: String,
    pub dark: bool,
    pub oled: bool,
    pub density: String,
    pub shape: String,
    pub reading: String,
    pub display: String,
    pub zen: String,
    pub font_ui: String,
    pub font_read: String,
    pub font_mono: String,
    pub scale: u32,
}

/// The colours a terminal is drawn with, each `#rrggbb`.
#[derive(Debug, Clone, PartialEq)]
pub struct TermColors {
    pub fg: String,
    pub bg: String,
    pub cursor: String,
    /// Laid over the ground already: no engine draws it see-through.
    pub selection: String,
    pub ansi: Vec<String>,
}

pub fn apply(p: &Prefs, t: &Tables, d: &Desktop) -> Applied {
    let word = |name: &str| p.word(name, t);
    let dark = match word("appearance").as_str() {
        "dark" => true,
        "light" => false,
        // The desktop's own theme says which it is, whatever its toolkit settings say.
        _ => d.theme.as_ref().map_or(d.dark, |own| own.has(true)),
    };
    let chosen = word(if dark { "darkTheme" } else { "lightTheme" });
    let there = if chosen == DESKTOP { d.theme.as_ref().is_some_and(|own| own.has(dark)) } else { t.has(&chosen, dark) };
    let auto = |name: &str, or: &str| Some(word(name)).filter(|v| v != "auto").unwrap_or_else(|| or.into());
    // The corners of the desktop's own windows, by the nearest shape; soft where it does not say.
    let shape = match d.rounding {
        Some(0) => "square",
        Some(1..=4) => "crisp",
        Some(12..) => "round",
        _ => "soft",
    };
    Applied {
        theme: if there { chosen } else { FALLBACK.into() },
        dark,
        oled: dark && p.get("oledBlack", t) == true,
        density: auto("densityAxis", "standard"),
        shape: auto("shapeAxis", shape),
        reading: word("readingSize"),
        display: auto("displayAxis", "screen"),
        zen: word("zen"),
        font_ui: word("fontUi"),
        font_read: word("fontRead"),
        font_mono: word("fontMono"),
        scale: p.get("scale", t).as_u64().unwrap_or(100) as u32,
    }
}

impl Applied {
    fn mode(&self) -> &'static str {
        if self.dark { "dark" } else { "light" }
    }

    /// The theme's part of a page's address (fixtures/theme/query.json), read before its first paint.
    pub fn query(&self) -> String {
        let oled = if self.oled { "1" } else { "0" };
        [
            ("theme", self.theme.as_str()),
            ("mode", self.mode()),
            ("oled", oled),
            ("dens", &self.density),
            ("shape", &self.shape),
            ("read", &self.reading),
            ("display", &self.display),
            ("zen", &self.zen),
            ("fontUi", &self.font_ui),
            ("fontRead", &self.font_read),
            ("fontMono", &self.font_mono),
        ]
        .map(|(k, v)| format!("&{k}={v}"))
        .concat()
    }

    pub(crate) fn sheet(&self, d: &Desktop) -> Option<String> {
        d.theme.as_ref().filter(|_| self.theme == DESKTOP).map(|own| sheet(own, d))
    }

    /// The same for a session page that is open, with the desktop's own theme as a sheet.
    pub(crate) fn told(&self, d: &Desktop) -> Value {
        json!({
            "v": 1, "t": "theme", "theme": self.theme, "mode": self.mode(), "oled": self.oled, "dens": self.density, "shape": self.shape,
            "read": self.reading, "display": self.display, "zen": self.zen, "fontUi": self.font_ui, "fontRead": self.font_read,
            "fontMono": self.font_mono, "css": self.sheet(d),
        })
    }

    fn palette<'a>(&self, t: &'a Tables, d: &'a Desktop) -> Option<&'a Palette> {
        pick(t, d, &self.theme, self.dark, self.oled)
    }

    /// One of the theme's roles, for what the shell draws itself.
    pub fn color<'a>(&self, role: &str, t: &'a Tables, d: &'a Desktop) -> Option<&'a str> {
        self.palette(t, d)?.colors.get(role).map(String::as_str)
    }

    /// The settings as the pages take them.
    pub(crate) fn message(&self, p: &Prefs, t: &Tables, d: &Desktop) -> Map<String, Value> {
        let mut o = p.message(t);
        let now = json!({
            "theme": self.theme, "mode": self.mode(), "oled": self.oled, "dens": self.density, "shape": self.shape,
            "read": self.reading, "display": self.display, "zen": self.zen,
            "resolved": if self.dark { "natt" } else { "dag" }, "canNotify": d.notifies,
            "hostTheme": d.theme.as_ref().map(|own| {
                json!({"id": DESKTOP, "name": format!("Omarchy · {}", own.name), "light": own.has(false), "dark": own.has(true), "css": sheet(own, d)})
            }),
        });
        if let Value::Object(now) = now {
            o.extend(now);
        }
        o
    }

    /// `termColors` may hold the terminal to the dark or the light theme whatever is shown around it.
    pub fn terminal(&self, p: &Prefs, t: &Tables, d: &Desktop) -> Option<TermColors> {
        let found = match p.word("termColors", t).as_str() {
            "dark" => pick(t, d, &p.word("darkTheme", t), true, p.get("oledBlack", t) == true),
            "light" => pick(t, d, &p.word("lightTheme", t), false, false),
            _ => self.palette(t, d),
        };
        let c = found?;
        let role = |name: &str| c.colors.get(name).map(|v| opaque(v));
        let (fg, bg) = (role("term-fg")?, role("term-bg")?);
        Some(TermColors {
            cursor: role("term-cursor").unwrap_or_else(|| fg.clone()),
            selection: over(c.colors.get("term-selection").unwrap_or(&fg), &bg),
            ansi: c.ansi.iter().map(|a| opaque(a)).collect(),
            fg,
            bg,
        })
    }
}

/// The desktop's theme brings its font of one width too, unless the reader has picked one.
fn sheet(own: &DesktopTheme, d: &Desktop) -> String {
    let plain = |f: &&String| f.chars().all(|c| c.is_alphanumeric() || " -_.".contains(c));
    let font = d
        .mono
        .as_ref()
        .filter(plain)
        .map(|f| format!(":root[data-theme='{DESKTOP}']:not([data-font-mono]) {{\n\t--gj-font-mono: '{f}', monospace;\n}}\n"));
    own.css.clone() + font.as_deref().unwrap_or_default()
}

fn pick<'a>(t: &'a Tables, d: &'a Desktop, theme: &str, dark: bool, oled: bool) -> Option<&'a Palette> {
    let all = match (&d.theme, theme) {
        (Some(own), DESKTOP) => &own.palettes,
        _ => &t.palettes,
    };
    let find = |id: &str| [oled, false].into_iter().find_map(|o| all.get(&(id.to_owned(), dark, o)));
    find(theme).or_else(|| t.palettes.get(&(FALLBACK.to_owned(), dark, oled)))
}

/// `#rrggbb` of a colour that may carry how see-through it is.
fn opaque(hex: &str) -> String {
    hex.chars().take(7).collect::<String>().to_lowercase()
}

/// `#rrggbbaa` as it looks on the ground.
fn over(hex: &str, ground: &str) -> String {
    let read = |s: &str| u32::from_str_radix(s.trim_start_matches('#'), 16).ok();
    let (Some(top), Some(under), 9) = (read(hex), read(ground), hex.len()) else { return opaque(hex) };
    let a = top & 0xff;
    let part = |shift: u32| ((((top >> (shift + 8)) & 0xff) * a + ((under >> shift) & 0xff) * (255 - a) + 127) / 255) << shift;
    format!("#{:06x}", part(16) | part(8) | part(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tables() -> Tables {
        let one = |theme: &str, mode: &str, oled: bool, bg: &str| {
            json!({"theme": theme, "mode": mode, "oled": oled, "ansi": vec![bg; 16],
                "colors": {"surface": bg, "term-bg": bg, "term-fg": "#eeeeee", "term-cursor": "#ff0000", "term-selection": "#ffffff80"}})
        };
        let text = json!({
            "themes": [{"id": "default", "light": true, "dark": true}, {"id": "paper", "light": true, "dark": false}],
            "fonts": {"defaults": {"ui": "geist"}, "choices": {"ui": ["geist", "plex"], "read": ["ui"], "mono": ["adwaita"]}},
            "palettes": [one("default", "dark", false, "#111111"), one("default", "dark", true, "#000000"),
                one("default", "light", false, "#ffffff"), one("paper", "light", false, "#fafafa")],
        });
        Tables::read(&text.to_string()).unwrap()
    }

    fn own(mode: &str) -> Option<DesktopTheme> {
        let modes = json!([{"theme": "omarchy", "mode": mode, "oled": false, "ansi": vec!["#010203"; 16],
            "colors": {"surface": "#2c2525", "term-bg": "#2c2525", "term-fg": "#e6d9db"}}]);
        DesktopTheme::read(&json!({"name": "Ristretto", "modes": modes, "css": "x{}"}).to_string())
    }

    #[test]
    fn it_follows_the_desktop_until_told_otherwise() {
        let (t, mut p) = (tables(), Prefs::default());
        let mut d = Desktop { theme: own("dark"), rounding: Some(0), mono: Some("JetBrainsMono Nerd Font".into()), ..Default::default() };
        let a = apply(&p, &t, &d);
        assert_eq!((a.theme.as_str(), a.dark, a.shape.as_str()), ("omarchy", true, "square"));
        for (px, shape) in [(2, "crisp"), (8, "soft"), (12, "round")] {
            assert_eq!(apply(&p, &t, &Desktop { rounding: Some(px), ..Default::default() }).shape, shape);
        }
        assert_eq!(a.color("surface", &t, &d), Some("#2c2525"));
        let term = a.terminal(&p, &t, &d).unwrap();
        assert_eq!((term.bg.as_str(), term.cursor.as_str()), ("#2c2525", "#e6d9db"));
        let m = a.message(&p, &t, &d);
        assert_eq!(m["hostTheme"]["name"], "Omarchy · Ristretto");
        assert!(m["hostTheme"]["css"].as_str().unwrap().contains("'JetBrainsMono Nerd Font', monospace"));

        // A light theme on the desktop turns all of it light.
        d.theme = own("light");
        assert_eq!((apply(&p, &t, &d).theme.as_str(), apply(&p, &t, &d).dark), ("omarchy", false));
        // Held to dark: the desktop has no such mode, and the default is drawn.
        assert!(p.set("appearance", Some("dark".into()), &t));
        assert_eq!((apply(&p, &t, &d).theme.as_str(), apply(&p, &t, &d).dark), ("default", true));
        // One of ours, picked.
        assert!(p.set("appearance", Some("light".into()), &t) && p.set("lightTheme", Some("paper".into()), &t));
        assert!(!p.set("darkTheme", Some("paper".into()), &t), "it has no dark mode");
        assert_eq!(apply(&p, &t, &d).theme, "paper");
    }

    #[test]
    fn a_desktop_without_a_theme_gets_ours() {
        let (t, mut p) = (tables(), Prefs::default());
        let d = Desktop { dark: true, ..Default::default() };
        let a = apply(&p, &t, &d);
        assert_eq!((a.theme.as_str(), a.dark, a.shape.as_str()), ("default", true, "soft"));
        assert_eq!(a.message(&p, &t, &d)["hostTheme"], Value::Null);
        assert!(p.set("oledBlack", Some(true.into()), &t));
        assert_eq!(apply(&p, &t, &d).terminal(&p, &t, &d).unwrap().bg, "#000000");
        // The terminal can stay light in a dark app.
        assert!(p.set("termColors", Some("light".into()), &t));
        assert_eq!(apply(&p, &t, &d).terminal(&p, &t, &d).unwrap().bg, "#ffffff");
    }

    #[test]
    fn what_is_see_through_is_laid_over_the_ground() {
        assert_eq!(over("#ffffff80", "#000000"), "#808080");
        assert_eq!(over("#5EA9FF", "#000000"), "#5ea9ff");
        assert_eq!(over("#5ea9ff4d", "#0d0d0f"), "#253c57");
    }

    #[test]
    fn a_font_name_cannot_leave_the_sheet() {
        let d = Desktop { theme: own("dark"), mono: Some("x'; } body { display: none".into()), ..Default::default() };
        assert_eq!(sheet(d.theme.as_ref().unwrap(), &d), "x{}");
    }

    /// The names the pages read before the first paint.
    #[test]
    fn the_address_has_every_axis() {
        let names: Vec<String> = serde_json::from_str(include_str!("../../../../fixtures/theme/query.json")).unwrap();
        let q = apply(&Prefs::default(), &tables(), &Desktop::default()).query();
        let said: Vec<&str> = q.trim_start_matches('&').split('&').map(|p| p.split('=').next().unwrap()).collect();
        assert_eq!(said, names);
    }
}
