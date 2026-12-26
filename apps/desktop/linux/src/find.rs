//! The line to search with, over a session or a terminal: whichever is in the middle finds it.
use std::rc::Rc;

use gtk::prelude::*;
use gtk::{gdk, glib};

use crate::bar::{DOWN, Icon, UP};

pub enum Search<'a> {
    /// Empty ends it.
    For(&'a str),
    /// The next hit, up or down.
    Next { up: bool },
}

pub struct Find {
    pub widget: gtk::Box,
    entry: gtk::Text,
    hits: gtk::Label,
    search: Rc<dyn Fn(Search)>,
}

impl Find {
    pub fn new(search: Rc<dyn Fn(Search)>) -> Find {
        let f = Find {
            widget: gtk::Box::builder().css_classes(["find"]).visible(false).build(),
            entry: gtk::Text::builder().hexpand(true).placeholder_text("Find").build(),
            hits: gtk::Label::builder().css_classes(["sub"]).build(),
            search,
        };
        f.widget.append(&f.entry);
        f.widget.append(&f.hits);
        for (icon, tip, up) in [(UP, "Before (Enter)", true), (DOWN, "After (Shift+Enter)", false)] {
            let b = gtk::Button::builder().child(&Icon::new(icon)).tooltip_text(tip).focus_on_click(false).css_classes(["tool"]).build();
            let s = f.search.clone();
            b.connect_clicked(move |_| s(Search::Next { up }));
            f.widget.append(&b);
        }
        let s = f.search.clone();
        f.entry.connect_changed(move |e| s(Search::For(&e.text())));
        // The latest is at the bottom, so Enter goes up.
        let keys = gtk::EventControllerKey::new();
        let s = f.search.clone();
        keys.connect_key_pressed(move |_, key, _, held| {
            let shift = held.contains(gdk::ModifierType::SHIFT_MASK);
            let up = match key {
                gdk::Key::Return | gdk::Key::KP_Enter => !shift,
                gdk::Key::Up => true,
                gdk::Key::Down => false,
                _ => return glib::Propagation::Proceed,
            };
            s(Search::Next { up });
            glib::Propagation::Stop
        });
        f.entry.add_controller(keys);
        f
    }

    pub fn open(&self) {
        self.widget.set_visible(true);
        self.entry.grab_focus();
        self.entry.select_region(0, -1);
        if !self.entry.text().is_empty() {
            (self.search)(Search::For(&self.entry.text()));
        }
    }

    /// False when it was not open.
    pub fn close(&self) -> bool {
        let open = self.widget.is_visible();
        if open {
            self.widget.set_visible(false);
            (self.search)(Search::For(""));
        }
        open
    }

    /// How many there are, and which one is shown, from 0.
    pub fn found(&self, total: Option<usize>, at: Option<usize>) {
        let text = match (total, at) {
            _ if self.entry.text().is_empty() => String::new(),
            (Some(0), _) => "none".into(),
            (Some(n), Some(i)) => format!("{} of {n}", i + 1),
            (Some(n), None) => n.to_string(),
            (None, _) => String::new(),
        };
        self.hits.set_text(&text);
    }
}
