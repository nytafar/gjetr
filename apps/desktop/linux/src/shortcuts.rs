//! From GTK's key events to the chords of `keys.json`, before whatever has the keyboard hears them.
use std::rc::Rc;

use gjetr_core::keys::chord;
use gtk::prelude::*;
use gtk::{gdk, glib};
use webkit6::prelude::WebViewExt;

use crate::shell::Shell;

/// The name a key goes by in a chord.
fn name(key: gdk::Key) -> Option<String> {
    Some(match key {
        gdk::Key::Up | gdk::Key::KP_Up => "up".into(),
        gdk::Key::Down | gdk::Key::KP_Down => "down".into(),
        gdk::Key::Left | gdk::Key::KP_Left => "left".into(),
        gdk::Key::Right | gdk::Key::KP_Right => "right".into(),
        gdk::Key::Return | gdk::Key::KP_Enter => "enter".into(),
        gdk::Key::Escape => "escape".into(),
        gdk::Key::Tab | gdk::Key::ISO_Left_Tab => "tab".into(),
        gdk::Key::space => "space".into(),
        gdk::Key::BackSpace => "backspace".into(),
        k => k.to_unicode().filter(|c| !c.is_control())?.to_lowercase().to_string(),
    })
}

pub fn controller(shell: &Rc<Shell>) -> gtk::EventControllerKey {
    let keys = gtk::EventControllerKey::new();
    keys.set_propagation_phase(gtk::PropagationPhase::Capture);
    let shell = Rc::downgrade(shell);
    keys.connect_key_pressed(move |keys, key, code, held| {
        let Some(s) = shell.upgrade() else { return glib::Propagation::Proceed };
        let has = |m| held.contains(m);
        let mods = [
            has(gdk::ModifierType::CONTROL_MASK),
            has(gdk::ModifierType::ALT_MASK),
            has(gdk::ModifierType::SHIFT_MASK),
            has(gdk::ModifierType::SUPER_MASK),
        ];
        if mods == [false; 4] {
            let out = key == gdk::Key::Escape && s.back();
            return if out { glib::Propagation::Stop } else { glib::Propagation::Proceed };
        }
        // The key as the layout has it without Shift; and as it was typed, for `+` where that takes a Shift.
        let display = keys.widget().map(|w| w.display());
        let plain = display.and_then(|d| d.translate_key(code, gdk::ModifierType::empty(), keys.group() as i32)).map(|t| t.0);
        let [ctrl, alt, _, sup] = mods;
        let chords = [plain.and_then(name).map(|n| chord(mods, &n)), name(key).map(|n| chord([ctrl, alt, false, sup], &n))];
        // Copy and paste in a page: the window says it is a terminal, so the desktop's keys for it come with Shift.
        let edit = match chords[0].as_deref() {
            Some("ctrl-shift-c") => Some("Copy"),
            Some("ctrl-shift-v") => Some("Paste"),
            _ => None,
        };
        if let Some((command, page)) = edit.and_then(|c| Some((c, s.page_with_focus()?))) {
            page.execute_editing_command(command);
            return glib::Propagation::Stop;
        }
        match chords.iter().flatten().find_map(|c| s.action(c)) {
            Some(action) => {
                s.perform(&action);
                glib::Propagation::Stop
            }
            None => glib::Propagation::Proceed,
        }
    });
    keys
}
