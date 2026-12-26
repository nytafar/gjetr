//! The microphone while a call is parked, after the phone's Lookback.kt and ParkedMic.kt (design 06, section 4): it
//! waits for someone to start to talk, keeps the few seconds from before that, and gives them to the new peer's
//! microphone ahead of the live sound, so that the first words are not lost while the voice comes back.
//!
//! What it hears never leaves the machine unless speech starts the voice: it is in memory, overwritten every four
//! seconds, and gone when the listening stops.
use std::collections::VecDeque;
use std::f32::consts::TAU;
use std::sync::{Arc, Mutex};

use crate::audio::{Audio, RATE, Sound, rms};

/// One frame here: 10 ms.
const FRAME: usize = (RATE / 100) as usize;
const FRAME_MS: usize = 10;

/// Kept from before the start: a quiet first word or a breath can come a second or two before what is loud enough.
const RING: usize = 4_000 / FRAME_MS;
/// A pause this long ends a spell of speech, and this much of it is kept before the first word.
const GAP: usize = 600 / FRAME_MS;
const PAD: usize = 200 / FRAME_MS;
/// While catching up, pauses are cut to this. Speech is never cut or sped up.
const PAUSE: usize = 120 / FRAME_MS;
/// The most that can wait: if the voice takes longer to come, the oldest goes.
const BACKLOG: usize = 12_000 / FRAME_MS;
/// Not listened to at first: the tone that says the voice went is in it, when the speakers play it.
const DEAF: usize = 600 / FRAME_MS;

/// Energy against a floor that follows the room, with the phone's numbers but for the start: 150 ms of speech where
/// the phone takes 100, since here the waiting music comes from speakers. A minute and a half of it through a made-up
/// room, at four loudnesses, then started nothing, and a voice 28 dB under a recording's was heard within half a
/// second. A false start costs little (the voice comes, hears nothing and goes again); a missed one the first words.
mod vad {
    /// So far above the floor counts toward a start.
    pub const START_DB: f32 = 12.0;
    /// So far above it is speech to keep: lower, for soft first words and endings.
    pub const VOICED_DB: f32 = 6.0;
    /// Nothing quieter is speech, however quiet the room.
    pub const LEAST_DB: f32 = -50.0;
    /// This many loud frames among the last [`WINDOW`]: a click or the tail of a cough is no start.
    pub const ONSET: usize = 15;
    pub const WINDOW: usize = 20;
    /// The floor is learnt from the first ones.
    pub const WARMUP: usize = 30;
    pub const FLOOR_DB: (f32, f32) = (-90.0, -35.0);
    pub const WARMING: f32 = 0.3;
    pub const FALL: f32 = 0.2;
    pub const RISE: f32 = 0.003;
    pub const RISE_LOUD: f32 = 0.0005;
}

#[derive(Default)]
struct Vad {
    floor: Option<f32>,
    frames: usize,
    recent: VecDeque<bool>,
    onset: bool,
}

impl Vad {
    /// Whether this frame is speech; [`Vad::onset`] says when enough of them were. What was mostly the speakers is no
    /// start, though a little of it comes through the echo canceller.
    fn voiced(&mut self, pcm: &[f32], echo: bool) -> bool {
        let level = 20.0 * rms(pcm).max(1e-6).log10();
        let (least, most) = vad::FLOOR_DB;
        let floor = self.floor.unwrap_or(level.clamp(least, most));
        self.frames += 1;
        let warm = self.frames > vad::WARMUP;
        let loud = warm && !echo && level >= vad::LEAST_DB && level >= floor + vad::START_DB;
        self.recent.push_back(loud);
        if self.recent.len() > vad::WINDOW {
            self.recent.pop_front();
        }
        self.onset |= self.recent.iter().filter(|l| **l).count() >= vad::ONSET;
        let rate = match () {
            _ if !warm => vad::WARMING,
            _ if level < floor => vad::FALL,
            _ if loud => vad::RISE_LOUD,
            _ => vad::RISE,
        };
        self.floor = Some((floor + (level - floor) * rate).clamp(least, most));
        level >= vad::LEAST_DB && level >= floor + vad::VOICED_DB
    }
}

struct Frame {
    pcm: Vec<f32>,
    voiced: bool,
}

/// First the ring that waits for a start, then the backlog behind the live sound.
#[derive(Default)]
pub(crate) struct Lookback {
    vad: Vad,
    frames: VecDeque<Frame>,
    heard: usize,
    started: bool,
    /// Frames of pause played in a row.
    pause: usize,
}

impl Lookback {
    /// Takes 10 ms of the microphone. True when that made it a start.
    fn push(&mut self, pcm: &[f32], echo: bool) -> bool {
        self.heard += 1;
        if self.heard <= DEAF {
            return false;
        }
        let voiced = self.vad.voiced(pcm, echo);
        self.frames.push_back(Frame { pcm: pcm.to_vec(), voiced });
        while self.frames.len() > if self.started { BACKLOG } else { RING } {
            self.frames.pop_front();
        }
        let now = self.vad.onset && !self.started;
        if now {
            self.started = true;
            self.frames.drain(..self.spell());
        }
        now
    }

    /// Where the spell of speech there is now begins: after the last long pause, and a little of that.
    fn spell(&self) -> usize {
        let mut quiet = 0;
        for (i, f) in self.frames.iter().enumerate().rev() {
            quiet = if f.voiced { 0 } else { quiet + 1 };
            if quiet >= GAP {
                return i + GAP - PAD;
            }
        }
        0
    }

    /// Takes 10 ms of the live sound and gives what is to be sent in its place. None once it has caught up: from
    /// then on the live sound goes as it is.
    fn through(&mut self, live: &[f32]) -> Option<Vec<f32>> {
        self.push(live, false);
        while self.frames.len() > 1 {
            let f = self.frames.pop_front()?;
            if f.voiced {
                self.pause = 0;
            } else if self.pause >= PAUSE {
                continue;
            } else {
                self.pause += 1;
            }
            return Some(f.pcm);
        }
        None
    }

    /// The same for whole frames of the microphone. True with it once it has caught up.
    pub fn send(&mut self, live: &[f32]) -> (Vec<f32>, bool) {
        let mut out = Vec::with_capacity(live.len());
        let mut done = false;
        for part in live.chunks(FRAME) {
            match self.through(part).filter(|_| !done) {
                Some(f) => out.extend(f),
                None => {
                    done = true;
                    out.extend_from_slice(part);
                }
            }
        }
        (out, done)
    }
}

/// An open microphone that waits. Dropping it shuts it, and forgets.
pub(crate) struct Listener {
    audio: Audio,
    ear: Arc<Mutex<Option<Lookback>>>,
}

impl Listener {
    /// `start` is called once, from another thread, when someone starts to talk.
    pub fn new(sound: Sound, start: impl Fn() + Send + 'static) -> Result<Listener, String> {
        let ear = Arc::new(Mutex::new(Some(Lookback::default())));
        let into = ear.clone();
        let mic = move |pcm: Vec<f32>, echo: bool| {
            let mut ear = into.lock().unwrap_or_else(|e| e.into_inner());
            let Some(l) = ear.as_mut() else { return };
            // Every frame, also after the start.
            if pcm.chunks(FRAME).filter(|f| l.push(f, echo)).count() > 0 {
                start();
            }
        };
        // Without a microphone it hears nothing, and the call says so itself when its voice is back.
        let audio = Audio::listen(sound, mic)?;
        audio.mic(true);
        Ok(Listener { audio, ear })
    }

    /// Whether someone started to talk.
    pub fn started(&self) -> bool {
        self.ear.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|l| l.started)
    }

    pub fn use_sound(&self, sound: Sound) {
        self.audio.use_sound(sound);
    }

    /// What the speakers play meanwhile, 48 kHz mono: it is not someone who talks.
    pub fn reference(&self) -> impl Fn(Vec<f32>) + Send + 'static {
        self.audio.reference()
    }

    /// Shuts the microphone and gives what it heard.
    pub fn take(self) -> Option<Lookback> {
        self.ear.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

/// Two short soft notes, 48 kHz mono, at about -18 dBFS: up when the voice listens again, down when it goes.
pub(crate) fn tone(up: bool) -> Vec<f32> {
    const NOTE: usize = RATE as usize * 110 / 1000;
    const BETWEEN: usize = RATE as usize * 40 / 1000;
    const FADE: f32 = RATE as f32 * 0.012;
    let note =
        |hz: f32| (0..NOTE).map(move |i| (TAU * hz * i as f32 / RATE as f32).sin() * 0.12 * (i.min(NOTE - 1 - i) as f32 / FADE).min(1.0));
    let (first, second) = if up { (440.0, 660.0) } else { (660.0, 440.0) };
    note(first).chain(std::iter::repeat_n(0.0, BETWEEN)).chain(note(second)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Noise at a level, the same each time.
    fn noise(db: f32, frames: usize, seed: &mut u32) -> Vec<Vec<f32>> {
        // Uniform noise has its peak at the square root of three times its rms.
        let peak = 10f32.powf(db / 20.0) * 3f32.sqrt();
        let mut one = || {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (*seed as f32 / u32::MAX as f32 * 2.0 - 1.0) * peak
        };
        (0..frames).map(|_| (0..FRAME).map(|_| one()).collect()).collect()
    }

    fn starts(l: &mut Lookback, frames: &[Vec<f32>]) -> Option<usize> {
        frames.iter().position(|f| l.push(f, false))
    }

    #[test]
    fn a_room_a_fan_and_clicks_are_no_one_talking() {
        let (mut l, mut seed) = (Lookback::default(), 1);
        assert_eq!(starts(&mut l, &noise(-62.0, 1_000, &mut seed)), None, "a room");
        assert_eq!(starts(&mut l, &noise(-52.0, 1_000, &mut seed)), None, "a fan that starts");
        for _ in 0..20 {
            assert_eq!(starts(&mut l, &noise(-20.0, 2, &mut seed)), None, "a key on the keyboard");
            assert_eq!(starts(&mut l, &noise(-52.0, 18, &mut seed)), None);
        }
    }

    #[test]
    fn talking_starts_it_and_a_little_before_is_kept() {
        let (mut l, mut seed) = (Lookback::default(), 2);
        assert_eq!(starts(&mut l, &noise(-60.0, 300, &mut seed)), None);
        let at = starts(&mut l, &noise(-30.0, 50, &mut seed)).expect("a start");
        assert!(at < vad::WINDOW, "{at}");
        assert_eq!(l.frames.len(), PAD + at + 1);
        assert_eq!(starts(&mut l, &noise(-30.0, 50, &mut seed)), None, "once");
    }

    #[test]
    fn what_the_speakers_play_is_no_one_talking() {
        let (mut l, mut seed) = (Lookback::default(), 5);
        starts(&mut l, &noise(-60.0, 200, &mut seed));
        assert!(!noise(-30.0, 100, &mut seed).iter().any(|f| l.push(f, true)));
        assert!(starts(&mut l, &noise(-30.0, 50, &mut seed)).is_some(), "and someone who talks over it is");
    }

    #[test]
    fn the_first_half_second_is_not_listened_to() {
        let mut l = Lookback::default();
        let tone: Vec<Vec<f32>> = tone(false).chunks(FRAME).map(<[f32]>::to_vec).collect();
        assert!(tone.len() < DEAF);
        assert_eq!(starts(&mut l, &tone), None);
        assert!(l.frames.is_empty());
    }

    #[test]
    fn all_that_was_said_is_sent_in_order_and_it_catches_up() {
        let (mut l, mut seed) = (Lookback::default(), 3);
        starts(&mut l, &noise(-65.0, 200, &mut seed));
        // Speech with pauses in it, as people talk: 600 ms of words, 300 ms of nothing.
        let mut said = vec![];
        for _ in 0..24 {
            said.extend(noise(-25.0, 60, &mut seed).into_iter().map(|f| (f, true)));
            said.extend(noise(-65.0, 30, &mut seed).into_iter().map(|f| (f, false)));
        }
        // The voice is back after 2.5 s.
        let mut sent = vec![];
        let mut done = false;
        for (i, (f, _)) in said.iter().enumerate() {
            if i < 250 {
                l.push(f, false);
            } else if done {
                sent.push(f.clone());
            } else {
                let (out, now) = l.send(f);
                sent.push(out);
                done = now;
            }
        }
        assert!(done, "caught up");
        let words: Vec<&Vec<f32>> = said.iter().filter(|(_, w)| *w).map(|(f, _)| f).collect();
        let mut rest = sent.iter();
        let missing = words.iter().filter(|w| !rest.any(|s| s == **w)).count();
        assert_eq!(missing, 0, "every word, in order");
    }

    #[test]
    fn a_voice_that_is_slow_to_come_loses_the_oldest() {
        let (mut l, mut seed) = (Lookback::default(), 4);
        starts(&mut l, &noise(-60.0, 200, &mut seed));
        for f in noise(-25.0, 3_000, &mut seed) {
            l.push(&f, false);
        }
        assert_eq!(l.frames.len(), BACKLOG);
    }
}
