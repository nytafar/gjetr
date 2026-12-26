//! Something that waits for a yes, over everything else. The keyboard is on the no: a paste is often followed by an
//! Enter, and that must not be the answer.
use gtk::glib;
use gtk::prelude::*;

/// No more of what it is about than one can look over.
const LINES: usize = 12;

pub fn form(title: &str, about: &str, what: &str, yes: &str, answer: impl Fn(bool) + 'static) -> gtk::Widget {
    let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).hexpand(true).css_classes(["form"]).build();
    for (text, class) in [(title, "title"), (about, "sub")] {
        column.append(&gtk::Label::builder().label(text).xalign(0.).wrap(true).css_classes([class]).build());
    }
    if !what.is_empty() {
        let all = what.lines().count();
        let mut shown = what.lines().take(LINES).collect::<Vec<_>>().join("\n");
        if all > LINES {
            shown += &format!("\n… and {} lines more", all - LINES);
        }
        let l = gtk::Label::builder().label(shown).xalign(0.).ellipsize(gtk::pango::EllipsizeMode::End).css_classes(["mono"]).build();
        column.append(&l);
    }
    let buttons = gtk::Box::builder().spacing(8).halign(gtk::Align::End).build();
    let answer = std::rc::Rc::new(answer);
    let button = |text: &str, class: &str, said: bool| {
        let b = gtk::Button::builder().label(text).css_classes(["tool", "word", class]).build();
        let a = answer.clone();
        b.connect_clicked(move |_| a(said));
        buttons.append(&b);
        b
    };
    let no = button("Cancel", "plain", false);
    button(yes, "allow", true);
    column.append(&buttons);
    glib::idle_add_local_once(move || {
        no.grab_focus();
    });
    column.upcast()
}
