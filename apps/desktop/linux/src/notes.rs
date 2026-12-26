//! Notifications, by the desktop's own (org.freedesktop.Notifications). Said directly rather than through
//! `GNotification`: it can take the place of one that stands, and it hands over the token that lets the window
//! come to the front on Wayland.
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use gjetr_core::Note;
use gtk::gio;
use gtk::glib;
use gtk::prelude::*;

const NAME: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";

/// What the reader did with one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Did {
    Open,
    /// Allowed, or denied, the request that the notification was about.
    Decided(bool, String),
}

type Heard = dyn Fn(&str, Did, Option<String>);

pub struct Notes {
    bus: gio::DBusConnection,
    /// The server's number for each of ours; none while it has not answered.
    shown: RefCell<HashMap<String, Option<u32>>>,
    /// It reads `<b>` and `&amp;` in the text, so what looks like that has to be written out.
    markup: Cell<bool>,
    token: RefCell<Option<String>>,
    heard: Box<Heard>,
    /// Heard for as long as this lives.
    signals: RefCell<Option<gio::SignalSubscription>>,
}

impl Notes {
    /// None where there is no session bus. `heard` gets the agent's address and a token for the window, if any.
    pub fn new(heard: Box<Heard>) -> Option<Rc<Notes>> {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
        let n = Rc::new(Notes {
            bus,
            shown: RefCell::default(),
            markup: Cell::new(false),
            token: RefCell::default(),
            heard,
            signals: RefCell::default(),
        });
        let me = Rc::downgrade(&n);
        let subscription =
            n.bus.subscribe_to_signal(Some(NAME), Some(NAME), None, Some(PATH), None, gio::DBusSignalFlags::NONE, move |s| {
                if let Some(n) = me.upgrade() {
                    n.signal(s.signal_name, s.parameters);
                }
            });
        *n.signals.borrow_mut() = Some(subscription);
        let me = n.clone();
        n.call("GetCapabilities", None, move |r| {
            let can: Vec<String> = r.and_then(|v| v.child_value(0).get()).unwrap_or_default();
            me.markup.set(can.iter().any(|c| c == "body-markup"));
        });
        Some(n)
    }

    fn call(&self, method: &str, args: Option<glib::Variant>, then: impl FnOnce(Option<glib::Variant>) + 'static) {
        let flags = gio::DBusCallFlags::NONE;
        self.bus.call(Some(NAME), PATH, NAME, method, args.as_ref(), None, flags, 5_000, gio::Cancellable::NONE, move |r| {
            if let Err(e) = &r {
                eprintln!("notifications: {}", e.message());
            }
            then(r.ok());
        });
    }

    fn signal(&self, name: &str, args: &glib::Variant) {
        let Some(id) = args.try_child_value(0).and_then(|v| v.get::<u32>()) else { return };
        let found = self.shown.borrow().iter().find(|(_, n)| **n == Some(id)).map(|(tag, _)| tag.clone());
        let Some(tag) = found else { return };
        let word = args.try_child_value(1).and_then(|v| v.get::<String>());
        match (name, word.as_deref()) {
            ("ActivationToken", Some(t)) => *self.token.borrow_mut() = Some(t.to_owned()),
            ("ActionInvoked", Some(action)) => {
                // The request is named in the button itself: the one that was pressed may be about an earlier one
                // than what the notification has become since.
                let did = match action.split_once(' ') {
                    Some(("allow", request)) => Did::Decided(true, request.to_owned()),
                    Some(("deny", request)) => Did::Decided(false, request.to_owned()),
                    _ => Did::Open,
                };
                let addr = tag.split_once(':').map_or("", |t| t.1).to_owned();
                (self.heard)(&addr, did, self.token.take());
            }
            ("NotificationClosed", _) => drop(self.shown.borrow_mut().remove(&tag)),
            _ => {}
        }
    }

    pub fn show(self: &Rc<Self>, n: &Note) {
        let mut actions: Vec<String> = vec![];
        if n.addr.is_some() {
            actions.extend(["default".into(), "Open".into()]);
        }
        if let Some(r) = &n.decide {
            actions.extend([format!("allow {r}"), "Allow".into(), format!("deny {r}"), "Deny".into()]);
        }
        let hints = glib::VariantDict::new(None);
        hints.insert("desktop-entry", crate::APP_ID);
        hints.insert("category", if n.waits { "im.received" } else { "transfer.complete" });
        hints.insert("urgency", 1u8);
        let body = if self.markup.get() { glib::markup_escape_text(&n.body).to_string() } else { n.body.clone() };
        let replaces = self.shown.borrow().get(&n.id).copied().flatten().unwrap_or(0);
        // One that waits for an answer stays until it has one; the rest as long as the desktop likes.
        let expires = if n.waits { 0 } else { -1i32 };
        // Put together by hand: a dictionary inside a tuple would be packed as a variant of its own.
        let parts = [
            "Gjetr".to_variant(),
            replaces.to_variant(),
            crate::APP_ID.to_variant(),
            n.title.to_variant(),
            body.to_variant(),
            actions.to_variant(),
            hints.end(),
            expires.to_variant(),
        ];
        let args = glib::Variant::tuple_from_iter(parts);
        self.shown.borrow_mut().entry(n.id.clone()).or_default();
        let (me, tag) = (self.clone(), n.id.clone());
        self.call("Notify", Some(args), move |r| {
            let Some(id) = r.and_then(|v| v.child_value(0).get::<u32>()) else { return };
            // Taken away again before it had a number.
            let wanted = me.shown.borrow_mut().get_mut(&tag).map(|n| *n = Some(id)).is_some();
            if !wanted {
                me.close(id);
            }
        });
    }

    pub fn take_away(&self, tag: &str) {
        if let Some(Some(id)) = self.shown.borrow_mut().remove(tag) {
            self.close(id);
        }
    }

    fn close(&self, id: u32) {
        self.call("CloseNotification", Some((id,).to_variant()), |_| {});
    }
}
