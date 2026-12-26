//! Which host this app follows: the one on this machine, or one the reader has paired it with. What pairs is an
//! address with a token in it, so it is kept in the keyring and never in a file.
use std::collections::HashMap;
use std::rc::Rc;

use gjetr_core::Endpoint;
use gtk::prelude::*;
use gtk::{gio, glib};

const LABEL: &str = "Gjetr: the paired host";

fn schema() -> libsecret::Schema {
    let kind = HashMap::from([("kind", libsecret::SchemaAttributeType::String)]);
    libsecret::Schema::new(crate::APP_ID, libsecret::SchemaFlags::NONE, kind)
}

const KIND: [(&str, &str); 1] = [("kind", "host")];

pub fn load(then: impl FnOnce(Option<Endpoint>) + 'static) {
    libsecret::password_lookup(Some(&schema()), HashMap::from(KIND), gio::Cancellable::NONE, move |r| {
        if let Err(e) = &r {
            eprintln!("keyring: {}", e.message());
        }
        then(r.ok().flatten().and_then(|t| Endpoint::parse(&t).ok()));
    });
}

pub fn keep(text: &str, then: impl FnOnce(Result<(), String>) + 'static) {
    let kind = HashMap::from(KIND);
    libsecret::password_store(Some(&schema()), kind, Some(libsecret::COLLECTION_DEFAULT), LABEL, text, gio::Cancellable::NONE, move |r| {
        then(r.map_err(|e| e.message().to_owned()));
    });
}

pub fn forget() {
    libsecret::password_clear(Some(&schema()), HashMap::from(KIND), gio::Cancellable::NONE, |r| {
        if let Err(e) = r {
            eprintln!("keyring: {}", e.message());
        }
    });
}

/// The endpoint in a `gjetr://pair?e=…` link. A link only fills in the form.
pub fn of_link(uri: &str) -> Option<String> {
    let query = uri.strip_prefix("gjetr://pair?")?;
    let e = query.split('&').find_map(|p| p.strip_prefix("e="))?;
    glib::Uri::unescape_string(e, None::<&str>).map(Into::into)
}

/// What the form leads to.
pub enum Chose {
    Pair(Endpoint, String),
    /// Back to the host on this machine.
    Local,
    Cancel,
}

/// `paired`: the address of the host it is paired with, without the token.
pub fn form(draft: &str, paired: Option<&str>, chose: impl Fn(Chose) + 'static) -> gtk::Widget {
    let chose = Rc::new(chose);
    let line = |text: &str, class: &str| {
        let l = gtk::Label::builder().label(text).xalign(0.).wrap(true).build();
        l.add_css_class(class);
        l
    };
    let command = line(&format!("gjetr pair --name {}", glib::host_name()), "mono");
    command.set_selectable(true);
    let entry = gtk::PasswordEntry::builder().show_peek_icon(true).text(draft).placeholder_text("ws://…:7421/v1#…").build();
    let wrong = line("", "wrong");
    wrong.set_visible(false);

    let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).hexpand(true).css_classes(["form"]).build();
    column.append(&line("Pair with a host on another machine", "title"));
    if let Some(p) = paired {
        column.append(&line(&format!("Now paired with {p}."), "sub"));
    }
    column.append(&line("On that machine, run", "sub"));
    column.append(&command);
    column.append(&line("and paste the endpoint it prints. It is a key to the host: it goes in this machine's keyring.", "sub"));
    column.append(&entry);
    column.append(&wrong);

    let buttons = gtk::Box::builder().spacing(8).halign(gtk::Align::End).build();
    let button = |text: &str, class: &str| {
        let b = gtk::Button::builder().label(text).css_classes(["tool", "word", class]).build();
        buttons.append(&b);
        b
    };
    let c = chose.clone();
    button("Cancel", "plain").connect_clicked(move |_| c(Chose::Cancel));
    if paired.is_some() {
        let c = chose.clone();
        button("Use this machine's host", "deny").connect_clicked(move |_| c(Chose::Local));
    }
    let pair = button("Pair", "allow");
    let e = entry.clone();
    let try_it = move || {
        let text = e.text().trim().to_owned();
        match Endpoint::parse(&text) {
            Ok(to) => chose(Chose::Pair(to, text)),
            Err(_) => {
                wrong.set_text("That is not an endpoint: ws://host:port/v1#token.");
                wrong.set_visible(true);
            }
        }
    };
    let t = Rc::new(try_it);
    let t2 = t.clone();
    pair.connect_clicked(move |_| t());
    entry.connect_activate(move |_| t2());
    column.append(&buttons);
    glib::idle_add_local_once(move || {
        entry.grab_focus();
    });
    column.upcast()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_link_says_the_endpoint() {
        let of = super::of_link;
        assert_eq!(of("gjetr://pair?e=ws%3A%2F%2Fbox%3A7421%2Fv1%23abc").as_deref(), Some("ws://box:7421/v1#abc"));
        assert_eq!(of("gjetr://pair?x=1&e=a").as_deref(), Some("a"));
        assert_eq!((of("gjetr://open?e=a"), of("gjetr://pair?x=1")), (None, None));
    }
}
