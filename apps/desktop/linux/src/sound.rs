//! The call's sound: WebRTC, microphone and speaker in `gjetr-call`, and the music while the line waits.
use std::cell::{Cell, RefCell};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::rc::Rc;

use gjetr_call::{Event, Media, Playing, Sound as From};
use gjetr_core::call::Media as Order;
use gst::prelude::*;
use gtk::glib;

/// Under where speech would be, as on the phone.
const MUSIC: f64 = 0.35;

pub struct Sound {
    media: RefCell<Media>,
    music: Music,
    /// The desktop's devices or picked ones; a WAV file stays what it is.
    from: RefCell<From>,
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
        let media = Media::new(from.clone(), move || {
            // Full means that it is awake already.
            let _ = (&there).write(&[1]);
        });
        let music = Music { now: RefCell::default(), silent: Cell::default(), playing: media.playing() };
        let sound = Rc::new(Sound { media: RefCell::new(media), music, from: RefCell::new(from) });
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

    /// Calls use these devices from now on, by name; none is the desktop's.
    pub fn pick(&self, input: Option<String>, output: Option<String>) {
        let to = From::System { input, output };
        if matches!(*self.from.borrow(), From::System { .. }) && *self.from.borrow() != to {
            self.media.borrow_mut().use_sound(to.clone());
            self.from.replace(to);
        }
    }

    /// Asks which devices there are ([`Event::Devices`]).
    pub fn list(&self) {
        self.media.borrow().list();
    }

    /// Plays that stream while the line waits, or nothing.
    pub fn music(&self, url: Option<&str>) {
        self.music.play(url.filter(|u| u.starts_with("https://") || u.starts_with("http://")));
    }
}

/// A radio stream, played by GStreamer, which the pages' engine brings along.
struct Music {
    now: RefCell<Option<(String, gst::Element, gst::bus::BusWatchGuard)>>,
    silent: Cell<bool>,
    playing: Playing,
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
        match Music::start(url, self.playing.clone()) {
            Ok(now) => *self.now.borrow_mut() = Some(now),
            Err(e) => {
                // Once is enough: without its plugins it will not play the next time either.
                self.silent.set(true);
                eprintln!("no waiting music: {e}");
            }
        }
    }

    fn start(url: &str, playing: Playing) -> Result<(String, gst::Element, gst::bus::BusWatchGuard), Box<dyn std::error::Error>> {
        gst::init()?;
        let player = gst::ElementFactory::make("playbin3").property("uri", url).property("volume", MUSIC).build()?;
        // What is played goes to the call too, a little before it is heard (`ts-offset`; the echo canceller cannot use it
        // after): a parked call listens for someone to talk, and music in the speakers is not that.
        let out = gst::parse::bin_from_description(
            "tee name=t ! queue ! audioconvert ! audioresample ! autoaudiosink \
             t. ! queue ! audioconvert ! audioresample ! audio/x-raw,format=F32LE,layout=interleaved,channels=1,rate=48000 \
             ! fakesink name=heard sync=true ts-offset=-80000000 signal-handoffs=true",
            true,
        )?;
        let heard = out.by_name("heard").ok_or("no way to the call")?;
        heard.connect("handoff", false, move |v| {
            let buffer = v[1].get::<gst::Buffer>().ok()?;
            let bytes = buffer.map_readable().ok()?;
            playing.hear(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect());
            None
        });
        player.set_property("audio-sink", &out);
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
