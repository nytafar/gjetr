//! The shortcuts and their file, `keys.json`, in the Mac app's form: `{"global": {"ctrl-shift-j": "view.toggle"}}`.
//! The file goes on top of the defaults: an action it names has only the file's chords, `null` takes a chord
//! away, and an action it does not name keeps its default.
use std::collections::BTreeMap;

use serde_json::Value;

/// What a chord does. The names are the Mac's (ios/Core/Sources/KeyMap.swift) where it has the same.
const DEFAULTS: &[(&str, &str)] = &[
    ("ctrl-shift-h", "focus.workspace"),
    ("ctrl-shift-l", "focus.agents"),
    ("ctrl-shift-i", "focus.middle"),
    ("ctrl-shift-j", "view.toggle"),
    ("ctrl-shift-f", "view.find"),
    ("ctrl-shift-up", "agent.prev"),
    ("ctrl-shift-down", "agent.next"),
    ("ctrl-alt-shift-up", "agent.prev_waiting"),
    ("ctrl-alt-shift-down", "agent.next_waiting"),
    ("ctrl-shift-k", "agent.find"),
    ("ctrl-shift-.", "agent.interrupt"),
    ("ctrl-shift-enter", "agent.approve"),
    ("ctrl-shift-backspace", "agent.deny"),
    ("ctrl-shift-d", "voice.dictate"),
    ("ctrl-shift-r", "voice.read"),
    ("ctrl-shift-g", "call.toggle"),
    ("ctrl-shift-m", "call.mute"),
    ("ctrl-,", "app.settings"),
    ("ctrl-+", "app.zoom_in"),
    ("ctrl--", "app.zoom_out"),
    ("ctrl-0", "app.zoom_reset"),
    ("ctrl-shift-w", "app.close"),
];

/// Not on a key until the file says so.
const SPARE: &[&str] = &["focus.prompt", "call.hold", "app.usage", "app.quit"];

/// Copying and pasting in a terminal, and the character GTK writes by its number.
const RESERVED: &[&str] = &["ctrl-shift-c", "ctrl-shift-v", "ctrl-shift-u", "ctrl-shift-a"];

const NAMED: &[&str] = &["up", "down", "left", "right", "enter", "escape", "tab", "space", "backspace"];

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Keys {
    /// By the chord in one form: `ctrl-alt-shift-super-` and the key.
    actions: BTreeMap<String, String>,
    /// What the file said that does not hold.
    pub problems: Vec<String>,
}

const MODS: [&str; 4] = ["ctrl-", "alt-", "shift-", "super-"];

/// The one form of a chord. `[ctrl, alt, shift, super]`, and the key as the layout has it without them.
pub fn chord(mods: [bool; 4], key: &str) -> String {
    let held = MODS.iter().zip(mods).filter(|m| m.1).map(|m| *m.0).collect::<String>();
    held + key
}

/// None for what is no chord, and for what would take a letter or Ctrl+letter from the terminal.
fn read(text: &str) -> Option<String> {
    let text = text.to_lowercase();
    let mut rest = text.as_str();
    let mut held = [false; 4];
    while let Some(i) = MODS.iter().position(|m| rest.starts_with(m) && rest.len() > m.len()) {
        if std::mem::replace(&mut held[i], true) {
            return None;
        }
        rest = &rest[MODS[i].len()..];
    }
    let letter = rest.chars().count() == 1;
    if !letter && !NAMED.contains(&rest) {
        return None;
    }
    let [ctrl, alt, shift, sup] = held;
    let plain_ctrl = ctrl && !shift && !alt && !sup && rest.chars().all(|c| c.is_ascii_lowercase() || "[]\\/".contains(c));
    ((ctrl || alt || sup) && !plain_ctrl).then(|| chord(held, rest))
}

impl Keys {
    /// From the file's text; empty is the defaults. What does not hold is in `problems`, and the rest applies.
    pub fn read(text: &str) -> Keys {
        let mut k = Keys::default();
        let file: Value = if text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(text).unwrap_or_else(|e| {
                k.problems.push(format!("keys.json: {e}"));
                Value::Null
            })
        };
        let known = |a: &str| DEFAULTS.iter().any(|d| d.1 == a) || SPARE.contains(&a);
        let mut gone = vec![];
        for (text, action) in file["global"].as_object().into_iter().flatten() {
            let Some(chord) = read(text) else {
                k.problems.push(format!("{text}: not a chord this app can take"));
                continue;
            };
            match action.as_str() {
                _ if RESERVED.contains(&chord.as_str()) => k.problems.push(format!("{text}: the terminal's own")),
                Some(a) if known(a) => drop(k.actions.insert(chord, a.into())),
                None if action.is_null() => gone.push(chord),
                _ => k.problems.push(format!("{text}: no action {action}")),
            }
        }
        let named: Vec<String> = k.actions.values().cloned().collect();
        for (chord, action) in DEFAULTS {
            let chord = read(chord).expect("a default is a chord");
            if !named.iter().any(|n| n == action) && !gone.contains(&chord) {
                k.actions.entry(chord).or_insert_with(|| (*action).into());
            }
        }
        k
    }

    pub fn action(&self, chord: &str) -> Option<&str> {
        self.actions.get(chord).map(String::as_str)
    }

    /// Each chord and what it does, for a list of them.
    pub fn all(&self) -> impl Iterator<Item = (&str, &str)> {
        self.actions.iter().map(|(c, a)| (c.as_str(), a.as_str()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_goes_on_top_of_the_defaults() {
        let k = Keys::read("");
        assert_eq!((k.actions.len(), k.problems.len()), (DEFAULTS.len(), 0));
        assert_eq!(k.action(&chord([true, false, true, false], "j")), Some("view.toggle"));

        let k = Keys::read(r#"{"global": {"Shift-Ctrl-E": "view.toggle", "ctrl-shift-m": null, "alt-1": "focus.prompt"}}"#);
        assert_eq!(k.problems, Vec::<String>::new());
        assert_eq!((k.action("ctrl-shift-e"), k.action("ctrl-shift-j")), (Some("view.toggle"), None));
        assert_eq!((k.action("ctrl-shift-m"), k.action("alt-1")), (None, Some("focus.prompt")));
        assert_eq!(k.action("ctrl-shift-k"), Some("agent.find"));
    }

    #[test]
    fn what_the_terminal_needs_is_never_taken() {
        let k = Keys::read(
            r#"{"global": {"ctrl-c": "app.quit", "x": "app.quit", "shift-a": "app.quit", "ctrl-shift-c": "app.quit", "ctrl-shift-y": "nothing", "ctrl-ctrl-9": "app.quit"}}"#,
        );
        assert_eq!(k.problems.len(), 6, "{:?}", k.problems);
        assert_eq!(k.actions.len(), DEFAULTS.len());
        assert_eq!(Keys::read("{").problems.len(), 1);
        assert_eq!(Keys::read("{").actions, Keys::read("").actions);
    }
}
