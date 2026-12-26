//! The call's sound: WebRTC, microphone and speaker in `gjetr-call`, and the music while the line waits.
use std::cell::{Cell, RefCell};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::rc::Rc;

use gjetr_call::{Event, Media, Sound as From};
use gjetr_core::call::Media as Order;
use gst::prelude::*;
use gtk::glib;

/// Under where speech would be, as on the phone.
const MUSIC: f64 = 0.35;

pub struct Sound {
    media: RefCell<Media>,
    music: Music,
}

impl Sound {
    /// `heard` is told of all that happens, on GTK's thread.
    pub fn new(heard: impl Fn(Event) + 'static) -> Rc<Sound> {
        let from = match std::env::var_os("GJETR_CALL_WAV") {
            // For trying a call where nobody speaks.
            Some(wav) => From::Wav(wav.into()),
            None => From::System { input: None, output: None },
        };
        // The media's threads wake GTK's by a byte: there is no other way in that takes nothing along.
        let (mut here, there) = UnixStream::pair().expect("a pair of sockets");
        here.set_nonblocking(true).and(there.set_nonblocking(true)).expect("a socket that does not block");
        let media = Media::new(from, move || {
            // Full means that it is awake already.
            let _ = (&there).write(&[1]);
        });
        let sound = Rc::new(Sound { media: RefCell::new(media), music: Music::default() });
        let s = Rc::downgrade(&sound);
        glib_unix::unix_fd_add_local(here.as_raw_fd(), glib::IOCondition::IN, move |_, _| {
            let Some(s) = s.upgrade() else { return glib::ControlFlow::Break };
            while here.read(&mut [0; 64]).is_ok_and(|n| n == 64) {}
            loop {
                let event = s.media.borrow().poll();
                let Some(e) = event else { return glib::ControlFlow::Continue };
                heard(e);
            }
        });
        sound
    }

    pub fn apply(&self, order: Order) {
        self.media.borrow_mut().apply(order);
    }

    /// Plays that stream while the line waits, or nothing.
    pub fn music(&self, url: Option<&str>) {
        self.music.play(url.filter(|u| u.starts_with("https://") || u.starts_with("http://")));
    }
}

/// A radio stream, played by GStreamer, which the pages' engine brings along.
#[derive(Default)]
struct Music {
    now: RefCell<Option<(String, gst::Element, gst::bus::BusWatchGuard)>>,
    silent: Cell<bool>,
}

impl Music {
    fn play(&self, url: Option<&str>) {
        if self.now.borrow().as_ref().map(|n| n.0.as_str()) == url {
            return;
        }
        if let Some((_, player, _)) = self.now.take() {
            let _ = player.set_state(gst::State::Null);
        }
        let Some(url) = url.filter(|_| !self.silent.get()) else { return };
        match Music::start(url) {
            Ok(now) => *self.now.borrow_mut() = Some(now),
            Err(e) => {
                // Once is enough: without its plugins it will not play the next time either.
                self.silent.set(true);
                eprintln!("no waiting music: {e}");
            }
        }
    }

    fn start(url: &str) -> Result<(String, gst::Element, gst::bus::BusWatchGuard), Box<dyn std::error::Error>> {
        gst::init()?;
        let player = gst::ElementFactory::make("playbin3").property("uri", url).property("volume", MUSIC).build()?;
        let bus = player.bus().ok_or("a player without a bus")?;
        let weak = player.downgrade();
        let watch = bus.add_watch_local(move |_, m| {
            if let gst::MessageView::Error(e) = m.view() {
                eprintln!("the waiting music stopped: {}", e.error());
                if let Some(p) = weak.upgrade() {
                    let _ = p.set_state(gst::State::Null);
                }
            }
            glib::ControlFlow::Continue
        })?;
        player.set_state(gst::State::Playing)?;
        Ok((url.to_owned(), player, watch))
    }
}

impl Drop for Music {
    fn drop(&mut self) {
        self.play(None);
    }
}
