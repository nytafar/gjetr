//! A call's media for the Linux app: WebRTC to the host and the sound, doing what the core's call says
//! ([`gjetr_core::call::Media`]) and telling it what happened ([`Event::Call`]).
//!
//! Each peer is a thread with its UDP sockets (one reader thread for each); the sound is another. Nothing
//! here blocks its caller, so GTK's main thread calls it directly: orders go in by [`Media::apply`], and
//! events come out of [`Media::poll`], after the `wake` given to [`Media::new`] has said there are some.
//!
//! Sound goes through cpal on its PipeWire host (cpal's `pipewire` feature), and through ALSA where there is
//! no PipeWire. That host lists the PipeWire nodes by the names the desktop shows, can pick one, and follows
//! the system's default when none is picked, while the code stays the one the earlier Rust client ran with
//! on the Mac. PipeWire direct would add nothing a call needs, and ALSA alone only knows `default` and the
//! cards PipeWire holds.
mod audio;
mod listen;
mod peer;

use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub use audio::{Devices, Sound};
use gjetr_core::call::{Media as Order, MediaIn, Peer};
use listen::Listener;
use peer::{Cmd, PeerHandle};

/// What happened.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// For [`gjetr_core::call::Call::media`].
    Call(Peer, MediaIn),
    /// Someone started to talk to the parked call: for [`gjetr_core::call::Call::spoken`].
    Spoken,
    /// A few times a second while connected.
    Levels(Levels),
    /// The answer to [`Media::list`].
    Devices(Devices),
}

/// How loud, as root mean square (full scale 1), over the last fifth of a second.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Levels {
    /// What went to the host: silence while the microphone is shut.
    pub input: f32,
    /// What came from it.
    pub output: f32,
}

/// Time for the speaker and the parked call's microphone to open.
const TONE_AFTER: Duration = Duration::from_millis(100);

pub(crate) type Emit = Arc<dyn Fn(Event) + Send + Sync>;

pub struct Media {
    sound: Sound,
    emit: Emit,
    events: Receiver<Event>,
    current: Option<(Peer, PeerHandle)>,
    listener: Option<Listener>,
    /// The way to the listener there is, for what others play.
    playing: Playing,
}

type Taker = Box<dyn Fn(Vec<f32>) + Send>;

/// Takes what is played while the call is parked, so that it is not heard as someone who talks.
#[derive(Clone, Default)]
pub struct Playing(Arc<Mutex<Option<Taker>>>);

impl Playing {
    /// 48 kHz mono, as it is played. From any thread; nothing happens when no one listens.
    pub fn hear(&self, pcm: Vec<f32>) {
        if let Some(to) = &*self.0.lock().unwrap_or_else(|e| e.into_inner()) {
            to(pcm);
        }
    }

    fn set(&self, to: Option<Taker>) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = to;
    }
}

impl Media {
    /// `wake` is called from another thread when there are events to [`poll`](Media::poll).
    pub fn new(sound: Sound, wake: impl Fn() + Send + Sync + 'static) -> Media {
        let (tx, events) = channel();
        let emit: Emit = Arc::new(move |e| {
            if tx.send(e).is_ok() {
                wake();
            }
        });
        Media { sound, emit, events, current: None, listener: None, playing: Playing::default() }
    }

    pub fn apply(&mut self, order: Order) {
        let is = |peer: Peer, me: &Self| me.current.as_ref().is_some_and(|(p, _)| *p == peer);
        match order {
            Order::Offer { peer, channels } => {
                let handle = PeerHandle::start(peer, channels, self.sound.clone(), self.emit.clone());
                self.current = Some((peer, handle));
            }
            Order::Answer { peer, sdp } if is(peer, self) => self.to_peer(Cmd::Answer(sdp)),
            Order::Close(peer) if is(peer, self) => self.current = None,
            Order::Answer { .. } | Order::Close(_) => {}
            Order::Mic(on) => {
                if on && let Some(l) = self.listener.take_if(|l| l.started()) {
                    self.playing.set(None);
                    self.to_peer(Cmd::Before(l));
                }
                self.to_peer(Cmd::Mic(on));
            }
            Order::Listen(on) => self.listen(on),
            Order::Tone { up: true } => self.to_peer(Cmd::Tone(listen::tone(true))),
            Order::Tone { up: false } => self.last_tone(),
            Order::Playback(on) => self.to_peer(Cmd::Playback(on)),
            // The music is a stream the shell plays.
            Order::Music(_) => {}
        }
    }

    fn listen(&mut self, on: bool) {
        self.playing.set(None);
        // The old one first: what it heard is gone.
        self.listener = None;
        if on {
            let emit = self.emit.clone();
            self.listener = Listener::new(self.sound.clone(), move || emit(Event::Spoken)).ok();
            self.playing.set(self.listener.as_ref().map(|l| Box::new(l.reference()) as Taker));
        }
    }

    /// The tone after a peer: there is none left to play it.
    fn last_tone(&self) {
        let (sound, playing) = (self.sound.clone(), self.playing.clone());
        let _ = thread::Builder::new().name("gjetr-tone".into()).spawn(move || {
            let Ok(audio) = audio::Audio::start(sound, |_, _| {}, |_| {}) else { return };
            audio.playback(true);
            // The listener starts meanwhile, and is to know what this was.
            thread::sleep(TONE_AFTER);
            playing.hear(listen::tone(false));
            audio.remote(listen::tone(false));
            thread::sleep(Duration::from_millis(900));
        });
    }

    /// For what this app plays itself while the line waits.
    pub fn playing(&self) -> Playing {
        self.playing.clone()
    }

    fn to_peer(&self, c: Cmd) {
        if let Some((_, h)) = &self.current {
            h.send(c);
        }
    }

    pub fn poll(&self) -> Option<Event> {
        // A listener that was shut meanwhile is not to be believed.
        let stale = |e: &Event| *e == Event::Spoken && !self.listener.as_ref().is_some_and(Listener::started);
        self.events.try_iter().find(|e| !stale(e))
    }

    /// Other devices, or the system's; a call there is changes over at once.
    pub fn use_sound(&mut self, sound: Sound) {
        self.sound = sound.clone();
        if let Some(l) = &self.listener {
            l.use_sound(sound.clone());
        }
        self.to_peer(Cmd::Use(sound));
    }

    /// Asks which devices there are: [`Event::Devices`] answers.
    pub fn list(&self) {
        let emit = self.emit.clone();
        let _ = thread::Builder::new().name("gjetr-devices".into()).spawn(move || emit(Event::Devices(audio::devices())));
    }
}
