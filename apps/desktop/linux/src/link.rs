//! The connection the core asks for, on GTK's own loop: libsoup's WebSocket, which WebKitGTK brings along.
use std::cell::{Cell, RefCell};
use std::rc::Rc;

use gjetr_core::{Endpoint, MAX_MESSAGE, SUBPROTOCOL};
use gtk::glib;
use gtk::prelude::*;
use soup::prelude::*;

/// What became of a connection.
pub enum Heard {
    Up,
    Bytes(glib::Bytes),
    Down { code: Option<u16>, reason: String },
}

#[derive(Default)]
pub struct Link {
    session: RefCell<Option<soup::Session>>,
    conn: Rc<RefCell<Option<soup::WebsocketConnection>>>,
    /// Which connection is the one asked for last; what comes from another is dropped.
    turn: Rc<Cell<u32>>,
}

impl Link {
    pub fn connect(&self, to: &Endpoint, hear: impl Fn(Heard) + 'static) {
        self.drop_conn();
        let turn = self.turn.get();
        let (current, conn_of, still) = (self.turn.clone(), self.conn.clone(), self.turn.clone());
        let hear = Rc::new(move |h| {
            if current.get() == turn {
                hear(h)
            }
        });
        let session = self.session.borrow_mut().get_or_insert_with(soup::Session::new).clone();
        let Ok(message) = soup::Message::new("GET", &to.url) else {
            return hear(Heard::Down { code: None, reason: "The host's address does not hold.".into() });
        };
        glib::spawn_future_local(async move {
            let conn = match session.websocket_connect_async_future(&message, None, &[SUBPROTOCOL], glib::Priority::DEFAULT).await {
                Ok(c) => c,
                Err(e) => {
                    return hear(Heard::Down { code: None, reason: e.message().into() });
                }
            };
            // Another was asked for while this one was on its way.
            if still.get() != turn {
                return conn.close(1000, None);
            }
            conn.set_max_incoming_payload_size(MAX_MESSAGE as u64);
            let h = hear.clone();
            conn.connect_message(move |_, _, bytes| h(Heard::Bytes(bytes.clone())));
            let h = hear.clone();
            conn.connect_closed(move |c| {
                let code = Some(c.close_code()).filter(|c| *c != 0);
                h(Heard::Down { code, reason: c.close_data().unwrap_or_default().into() });
            });
            *conn_of.borrow_mut() = Some(conn);
            hear(Heard::Up);
        });
    }

    pub fn send(&self, bytes: &[u8]) {
        if let Some(c) = self.conn.borrow().as_ref().filter(|c| c.state() == soup::WebsocketState::Open) {
            // The crate leaves this one out.
            unsafe { soup::ffi::soup_websocket_connection_send_binary(c.as_ptr(), bytes.as_ptr().cast(), bytes.len()) }
        }
    }

    pub fn hangup(&self, code: u16, reason: &str) {
        if let Some(c) = self.conn.borrow().as_ref().filter(|c| c.state() == soup::WebsocketState::Open) {
            c.close(code, Some(reason));
        }
        self.drop_conn();
    }

    fn drop_conn(&self) {
        self.turn.set(self.turn.get() + 1);
        self.conn.take();
    }
}

/// The host on this machine, as `gjetr serve` leaves it (apps/host/src/platform.ts). It holds a token.
pub fn local_host() -> Option<Endpoint> {
    let dir = |name: &str| glib::user_runtime_dir().join(name);
    let dirs = match std::env::var_os("GJETR_RUNTIME_DIR") {
        Some(set) => vec![set.into()],
        None => vec![dir("gjetr-host"), dir("gjetr-live")],
    };
    dirs.into_iter().filter_map(|d| std::fs::read_to_string(d.join("local.endpoint")).ok()).find_map(|t| Endpoint::parse(&t).ok())
}
