//! The settings the pages draw by, and their file: `settings.json`, which the reader edits too. Defaults and
//! choices are those of the other shells (ios/Core/Sources/ShellPrefs.swift, android UiPrefs.kt). A value that
//! does not hold is the default, and what this app does not know is left as it stands.
use serde_json::{Map, Value};

use crate::theme::Tables;

/// `|` splits what a word may be; `#a-b` is a range of whole numbers; nothing takes any word.
const KNOWN: &[(&str, &str, &str)] = &[
    // The theme and its axes (ADR-0016). `omarchy` follows the desktop, and is the default theme elsewhere.
    ("appearance", "auto", "auto|light|dark"),
    ("lightTheme", "omarchy", "@light"),
    ("darkTheme", "omarchy", "@dark"),
    ("oledBlack", "!", ""),
    ("densityAxis", "auto", "auto|compact|standard|airy"),
    ("shapeAxis", "auto", "auto|square|crisp|soft|round"),
    ("displayAxis", "auto", "auto|screen|ink"),
    ("zen", "off", "off|on"),
    ("readingSize", "follow", "follow|s|m|l"),
    ("termColors", "theme", "theme|dark|light"),
    ("fontUi", "geist", "@ui"),
    ("fontRead", "ui", "@read"),
    ("fontMono", "adwaita", "@mono"),
    ("scale", "100", "#50-200"),
    // The lists.
    ("lines", "two", "two|one"),
    ("ind", "ring", "ring|dot|edge|tag"),
    ("density", "roomy", "roomy|tight"),
    ("preset", "needs", "needs|space|machine|recent"),
    ("filters", "auto", "auto|menus|chips"),
    // The middle.
    ("viewClaude", "native", "native|terminal"),
    ("viewCodex", "native", "native|terminal"),
    ("termFont", "12", "#6-36"),
    // Usage (design 10).
    ("usageSide", "workspace", "workspace|agents"),
    ("usageDock", "line", "off|line|lines|open"),
    ("usageNote", "always", "off|always|near"),
    ("usageDockLayout", "stacked", "side|stacked|tightest|columns"),
    ("meter", "bar", "bar|pips|ring"),
    ("usageDensity", "roomy", "roomy|tight"),
    ("usageDetail", "auto", "auto|sparse|full"),
    ("usageWhich", "use", "use|all"),
    // What is notified.
    ("notify", "?", ""),
    ("permission", "?", ""),
    ("question", "?", ""),
    ("error", "?", ""),
    ("done", "?", ""),
    ("machineDown", "?", ""),
    ("workers", "!", ""),
    ("onScreen", "!", ""),
    ("inCall", "?", ""),
    ("quiet", "!", ""),
    ("quietNeeds", "?", ""),
    ("actions", "?", ""),
    // The app goes on without its window, for the notifications.
    ("background", "!", ""),
    ("lock", "all", "all|hide"),
    // Calls.
    ("callWake", "?", ""),
    // Empty: the desktop's.
    ("callMic", "", ""),
    ("callSpeaker", "", ""),
    ("holdMusic", "?", ""),
    ("holdMusicWorking", "?", ""),
    ("holdStream", "https://stream.audiobookmanager.com/listen/lofi/radio.mp3", ""),
];

/// What a page reads and this app has one answer to: there is no phone around it.
const FIXED: &str = r#"{"railKeys": 11, "assist": "openApp", "battery": "unrestricted", "assistant": false, "holdStreams": [
    {"name": "ABM Lofi", "url": "https://stream.audiobookmanager.com/listen/lofi/radio.mp3"},
    {"name": "Nightride Chillsynth", "url": "https://stream.nightride.fm/chillsynth.mp3"},
    {"name": "Ambient Sleeping Pill", "url": "https://radio.stereoscenic.com/asp-h"}]}"#;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Prefs {
    values: Map<String, Value>,
}

fn default_of(raw: &str, rule: &str) -> Value {
    match raw {
        "?" => true.into(),
        "!" => false.into(),
        n if rule.starts_with('#') => n.parse::<u32>().expect("a number by its rule").into(),
        s => s.into(),
    }
}

impl Prefs {
    /// From the file's text; none when it is not a JSON object, and then nothing is to be written over it.
    pub fn read(text: &str) -> Option<Prefs> {
        if text.trim().is_empty() {
            return Some(Prefs::default());
        }
        serde_json::from_str(text).ok().map(|values| Prefs { values })
    }

    /// The file, with what this app does not know as it stood.
    pub fn text(&self) -> String {
        serde_json::to_string_pretty(&self.values).expect("plain values") + "\n"
    }

    pub fn get(&self, name: &str, tables: &Tables) -> Value {
        let Some((_, raw, rule)) = KNOWN.iter().find(|k| k.0 == name) else {
            return self.values.get(name).cloned().unwrap_or_default();
        };
        let held = self.values.get(name).filter(|v| holds(raw, rule, v, tables));
        held.cloned().unwrap_or_else(|| default_of(raw, rule))
    }

    pub fn word(&self, name: &str, tables: &Tables) -> String {
        self.get(name, tables).as_str().unwrap_or_default().to_owned()
    }

    pub fn on(&self, name: &str) -> bool {
        self.get(name, &Tables::default()) == true
    }

    /// What this app keeps for itself, in the same file: the panels, the window. No page reads it.
    pub fn own(&self, name: &str) -> &Value {
        self.values.get(name).unwrap_or(&Value::Null)
    }

    pub fn set_own(&mut self, name: &str, value: Value) {
        self.values.insert(name.into(), value);
    }

    /// A page's `set`. False when there is no such setting or it cannot be that.
    pub fn set(&mut self, name: &str, value: Option<Value>, tables: &Tables) -> bool {
        if name == "machine" {
            return match value {
                Some(v) if !v.is_string() => false,
                v => {
                    self.values.insert(name.into(), v.unwrap_or_default());
                    true
                }
            };
        }
        let Some((_, raw, rule)) = KNOWN.iter().find(|k| k.0 == name) else { return false };
        let Some(v) = value.filter(|v| holds(raw, rule, v, tables)) else { return false };
        self.values.insert(name.into(), v);
        true
    }

    /// The names whose value in the file does not hold, to tell whoever wrote it.
    pub fn refused(&self, tables: &Tables) -> Vec<&'static str> {
        let bad = |(name, raw, rule): &&(&str, &str, &str)| self.values.get(*name).is_some_and(|v| !holds(raw, rule, v, tables));
        KNOWN.iter().filter(bad).map(|k| k.0).collect()
    }

    /// All of them as `prefs` says them (fixtures/bridge/shell/app.prefs.json), before what applies is added.
    pub(crate) fn message(&self, tables: &Tables) -> Map<String, Value> {
        let mut o: Map<String, Value> = serde_json::from_str(FIXED).expect("an object");
        o.extend(KNOWN.iter().map(|k| (k.0.to_owned(), self.get(k.0, tables))));
        o.insert("machine".into(), self.values.get("machine").cloned().unwrap_or_default());
        o.insert("muteUntil".into(), self.values.get("muteUntil").cloned().unwrap_or_default());
        o
    }
}

fn holds(raw: &str, rule: &str, v: &Value, tables: &Tables) -> bool {
    if matches!(raw, "?" | "!") {
        return v.is_boolean();
    }
    if let Some((lo, hi)) = rule.strip_prefix('#').and_then(|r| r.split_once('-')) {
        let (lo, hi) = (lo.parse::<u64>().expect("a range"), hi.parse::<u64>().expect("a range"));
        return v.as_u64().is_some_and(|n| (lo..=hi).contains(&n));
    }
    let Some(word) = v.as_str() else { return false };
    match rule.strip_prefix('@') {
        Some("light") => tables.has(word, false),
        Some("dark") => tables.has(word, true),
        Some(font) => tables.fonts(font).is_empty() || tables.fonts(font).iter().any(|f| f == word),
        None => rule.is_empty() || rule.split('|').any(|w| w == word),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_value_that_does_not_hold_is_the_default_and_the_rest_stays() {
        let t = Tables::default();
        let mut p = Prefs::read(r#"{"scale": 900, "lines": "one", "notify": "yes", "mine": {"a": 1}, "termFont": 14.5}"#).unwrap();
        assert_eq!(p.get("scale", &t), 100);
        assert_eq!(p.get("termFont", &t), 12);
        assert_eq!(p.word("lines", &t), "one");
        assert!(p.on("notify"));
        assert_eq!(p.refused(&t), ["scale", "termFont", "notify"]);
        assert!(p.set("scale", Some(json!(120)), &t));
        assert!(!p.set("scale", Some(json!("120")), &t));
        assert!(!p.set("nothing", Some(json!(1)), &t));
        assert!(!p.set("lines", Some(json!("three")), &t));
        assert!(!p.set("lines", None, &t));
        let again = Prefs::read(&p.text()).unwrap();
        assert_eq!(again, p);
        assert_eq!(again.own("mine"), &json!({"a": 1}));
        assert_eq!(Prefs::read("[1]"), None);
        assert_eq!(Prefs::read(" \n"), Some(Prefs::default()));
    }

    #[test]
    fn the_machine_can_be_cleared() {
        let t = Tables::default();
        let mut p = Prefs::default();
        assert!(p.set("machine", Some(json!("studio")), &t));
        assert_eq!(p.message(&t)["machine"], "studio");
        assert!(p.set("machine", None, &t));
        assert_eq!(p.message(&t)["machine"], Value::Null);
    }

    /// Every name the pages type (apps/ui/src/shell/bridge.ts `PrefsMessage`) is answered.
    #[test]
    fn all_that_the_pages_read_is_there() {
        let sample = include_str!("../../../../fixtures/bridge/shell/app.prefs.json");
        let sample: Map<String, Value> = serde_json::from_str(sample).unwrap();
        let said = Prefs::default().message(&Tables::default());
        // Said by what applies now (theme.rs), or by the core about the host.
        let elsewhere = [
            "v",
            "t",
            "theme",
            "mode",
            "oled",
            "dens",
            "shape",
            "read",
            "display",
            "resolved",
            "hostTheme",
            "version",
            "canNotify",
            "terminalEngine",
        ];
        let host = ["requireTap", "parkAfter", "hostVersion", "live", "liveOptions", "einkDetected", "keepAwake", "termKeys"];
        let missing: Vec<_> =
            sample.keys().filter(|k| !said.contains_key(*k) && !elsewhere.contains(&k.as_str()) && !host.contains(&k.as_str())).collect();
        assert!(missing.is_empty(), "{missing:?}");
    }
}
