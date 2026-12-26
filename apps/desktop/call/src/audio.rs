//! A call's sound: the microphone in and the remote voice out, both as 48 kHz mono f32, on one thread that
//! owns the device streams and runs WebRTC's audio processing (`sonora`: AEC3 echo cancelling with the remote
//! voice as reference, noise suppression, AGC2, high-pass, as Chromium does) between them.
//!
//! A stream is open only while it is wanted: the microphone's capture stops when the mic is shut, so the
//! desktop's "in use" mark goes with it. A device that fails is said in a sentence and the system's default
//! is tried in its place; without either, the call goes on without that side.
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{ErrorKind, FromSample, SizedSample};
use sonora::config::{EchoCanceller, GainController2, HighPassFilter, NoiseSuppression};
use sonora::{AudioProcessing, Config, StreamConfig};

pub const RATE: u32 = 48_000;
/// One processing frame: 10 ms.
const APM_FRAME: usize = (RATE / 100) as usize;
/// The echo canceller took out this much (as energy) of what the microphone heard: it was the speakers.
const ECHO: f32 = 0.1;
/// For so long after others start to play, too: the canceller is learning the room, and lets some of it through.
const LEARNING: Duration = Duration::from_secs(2);
/// Within so many decibels it is the same loudness. Over 54 made-up minutes of music, voices and rooms this took the
/// false starts from 18 to 3, and one voice in 162 with them.
const SLIPPED: f32 = 3.0;
const ECHO_LAG: usize = 40;
/// Quiet for so long, they start again.
const PAUSED: Duration = Duration::from_secs(1);
/// Over about this many processing frames.
const ECHO_OVER: f32 = 10.0;
/// One Opus frame: 20 ms.
pub const SEND_FRAME: usize = 2 * APM_FRAME;
/// Remote audio held before playback starts, or starts again after running dry, against jitter.
const PLAYOUT_START: Duration = Duration::from_millis(60);
/// Beyond this the oldest remote audio goes, so the delay stays short.
const PLAYOUT_MAX: Duration = Duration::from_millis(400);
/// The names cpal's PipeWire host gives the devices that follow the system's choice: what `None` means.
const FOLLOWERS: [&str; 3] = ["default_input", "default_output", "default_sink"];

/// Where the sound comes from and goes.
#[derive(Debug, Clone, PartialEq)]
pub enum Sound {
    /// The system's devices; a name picks one ([`devices`]), none follows the system's default.
    System { input: Option<String>, output: Option<String> },
    /// A WAV file as the microphone, looped in real time; nothing is played, no device is opened.
    Wav(PathBuf),
}

/// The devices there are, by name.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Devices {
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
}

/// Lists the devices. It asks the sound server, so it can take a moment: not on a UI thread.
pub fn devices() -> Devices {
    fn names(all: impl Iterator<Item = cpal::Device>) -> Vec<String> {
        let mut names: Vec<String> = all.filter_map(|d| d.description().ok().map(|d| d.name().to_owned())).collect();
        // PipeWire's own drivers have no name.
        names.retain(|n| n != "unknown" && !FOLLOWERS.contains(&n.as_str()));
        names.dedup();
        names
    }
    let host = cpal::default_host();
    let inputs = host.input_devices().map(names).unwrap_or_default();
    Devices { inputs, outputs: host.output_devices().map(names).unwrap_or_default() }
}

enum Msg {
    Mic(bool),
    Playback(bool),
    Use(Sound),
    /// Captured audio at the stream's rate, from the stream of that generation.
    Captured(u32, Vec<f32>),
    Remote(Vec<f32>),
    /// Played by others: only to be taken out of what the microphone hears.
    Reference(Vec<f32>),
    Broke(Side, u32, String),
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Side {
    Input = 0,
    Output = 1,
}

/// The sound of one peer. Dropping it closes the devices.
pub(crate) struct Audio {
    tx: Sender<Msg>,
}

impl Audio {
    /// `mic` gets 20 ms frames while the microphone is open, and whether that was mostly the speakers before they were
    /// taken out of it; `trouble` a sentence about a device.
    pub fn start(
        sound: Sound,
        mic: impl FnMut(Vec<f32>, bool) + Send + 'static,
        trouble: impl Fn(String) + Send + 'static,
    ) -> Result<Audio, String> {
        Audio::with(sound, true, mic, trouble)
    }

    /// The same for one who only listens for a voice: as loud as it is, and no trouble worth a word.
    pub fn listen(sound: Sound, mic: impl FnMut(Vec<f32>, bool) + Send + 'static) -> Result<Audio, String> {
        Audio::with(sound, false, mic, |_| {})
    }

    fn with(
        sound: Sound,
        even: bool,
        mic: impl FnMut(Vec<f32>, bool) + Send + 'static,
        trouble: impl Fn(String) + Send + 'static,
    ) -> Result<Audio, String> {
        let (tx, rx) = channel();
        let me = tx.clone();
        let run = move || Engine::new(sound, even, me, Box::new(mic), Box::new(trouble)).run(rx);
        thread::Builder::new().name("gjetr-audio".into()).spawn(run).map_err(|e| format!("The sound could not start: {e}."))?;
        Ok(Audio { tx })
    }

    pub fn mic(&self, on: bool) {
        let _ = self.tx.send(Msg::Mic(on));
    }

    pub fn playback(&self, on: bool) {
        let _ = self.tx.send(Msg::Playback(on));
    }

    pub fn use_sound(&self, sound: Sound) {
        let _ = self.tx.send(Msg::Use(sound));
    }

    /// The remote voice, 48 kHz mono.
    pub fn remote(&self, pcm: Vec<f32>) {
        let _ = self.tx.send(Msg::Remote(pcm));
    }

    /// Takes what the speakers play from elsewhere, 48 kHz mono, for as long as this lives.
    pub fn reference(&self) -> impl Fn(Vec<f32>) + Send + 'static {
        let tx = self.tx.clone();
        move |pcm| drop(tx.send(Msg::Reference(pcm)))
    }
}

impl Drop for Audio {
    fn drop(&mut self) {
        let _ = self.tx.send(Msg::Stop);
    }
}

/// An open capture: a device stream, or the WAV reader's thread.
enum Capture {
    /// Held only: dropping it stops the device.
    Device(#[allow(dead_code)] cpal::Stream),
    Wav(Arc<AtomicBool>),
}

impl Drop for Capture {
    fn drop(&mut self) {
        if let Capture::Wav(stop) = self {
            stop.store(true, Ordering::Relaxed);
        }
    }
}

/// What others play while the microphone is open, and how loud it comes back.
#[derive(Default)]
struct Others {
    /// Since when, and when last.
    playing: Option<(Instant, Instant)>,
    /// Their energy, and that of the last [`ECHO_LAG`] frames: the room and the devices take their time.
    energy: f32,
    late: VecDeque<f32>,
    /// How much louder or quieter it is in the microphone, in decibels.
    comes_back: Option<f32>,
    /// Frames of the microphone since they started.
    met: usize,
}

impl Others {
    fn play(&mut self, pcm: &[f32], now: Instant) {
        if rms(pcm) > 0.001 {
            let since = self.playing.filter(|(_, last)| now - *last < PAUSED).map(|p| p.0);
            if since.is_none() {
                (self.comes_back, self.met) = (None, 0);
            }
            self.playing = Some((since.unwrap_or(now), now));
        }
        for frame in pcm.chunks(APM_FRAME) {
            self.energy += (rms(frame).powi(2) - self.energy) / ECHO_OVER;
            self.late.push_back(self.energy);
        }
        self.late.drain(..self.late.len().saturating_sub(ECHO_LAG));
    }

    /// In the microphone, if it is as loud as it has been.
    fn expected(&self) -> Option<f32> {
        Some(decibels(self.late.iter().copied().fold(0.0, f32::max)) + self.comes_back?)
    }

    /// One processing frame of the microphone.
    fn meet(&mut self, heard: f32) {
        if self.playing.is_none() {
            return;
        }
        // At first it is on its way to the microphone. Then the mean, and slowly on: the reader moves, or turns it down.
        self.met += 1;
        let Some(n) = self.met.checked_sub(ECHO_LAG).filter(|n| *n > 0) else { return };
        let off = decibels(heard) - decibels(self.late.iter().copied().fold(0.0, f32::max));
        let was = self.comes_back.unwrap_or(off);
        self.comes_back = Some(was + (off - was) * (1.0 / n as f32).max(0.01));
    }

    /// Whether the microphone has only them, though the echo canceller did not take them out: it is learning the room,
    /// or has slipped, and then nothing is gone and it is no louder than they alone make it.
    fn are_it(&self, (before, after): (f32, f32), now: Instant) -> bool {
        let Some((since, last)) = self.playing.filter(|(_, last)| now - *last < PAUSED) else { return false };
        let slipped = decibels(after) > decibels(before) - SLIPPED && self.expected().is_some_and(|e| decibels(before) < e + SLIPPED);
        last - since < LEARNING || slipped
    }
}

fn decibels(energy: f32) -> f32 {
    10.0 * energy.max(1e-12).log10()
}

type Mic = Box<dyn FnMut(Vec<f32>, bool) + Send>;

struct Engine {
    sound: Sound,
    me: Sender<Msg>,
    mic: Mic,
    trouble: Box<dyn Fn(String) + Send>,
    want_mic: bool,
    want_playback: bool,
    capture: Option<Capture>,
    output: Option<cpal::Stream>,
    /// Which stream of each side counts: what a dropped one still sends does not.
    generations: [u32; 2],
    playout: Arc<Mutex<Playout>>,
    apm: AudioProcessing,
    mic_rs: Resampler,
    out_rs: Resampler,
    mic_in: Vec<f32>,
    mic_out: Vec<f32>,
    /// The microphone's energy of late, before and after the processing.
    energy: (f32, f32),
    others: Others,
    remote: Vec<f32>,
}

impl Engine {
    fn new(sound: Sound, even: bool, me: Sender<Msg>, mic: Mic, trouble: Box<dyn Fn(String) + Send>) -> Engine {
        Engine {
            sound,
            me,
            mic,
            trouble,
            want_mic: false,
            want_playback: false,
            capture: None,
            output: None,
            generations: [0, 0],
            playout: Arc::default(),
            apm: apm(even),
            mic_rs: Resampler::new(RATE, RATE),
            out_rs: Resampler::new(RATE, RATE),
            mic_in: vec![],
            mic_out: vec![],
            energy: (0.0, 0.0),
            others: Others::default(),
            remote: vec![],
        }
    }

    fn run(mut self, rx: Receiver<Msg>) {
        while let Ok(msg) = rx.recv() {
            match msg {
                Msg::Stop => return,
                Msg::Mic(on) => {
                    self.want_mic = on;
                    self.apply(Side::Input, false);
                }
                Msg::Playback(on) => {
                    self.want_playback = on;
                    self.apply(Side::Output, false);
                }
                Msg::Use(sound) => {
                    self.sound = sound;
                    (self.capture, self.output) = (None, None);
                    self.apply(Side::Input, false);
                    self.apply(Side::Output, false);
                }
                Msg::Broke(side, generation, why) if generation == self.generations[side as usize] => {
                    match side {
                        Side::Input => self.capture = None,
                        Side::Output => self.output = None,
                    }
                    (self.trouble)(why);
                    self.apply(side, true);
                }
                Msg::Broke(..) => {}
                Msg::Captured(generation, pcm) if generation == self.generations[Side::Input as usize] && self.capture.is_some() => {
                    self.captured(&pcm)
                }
                Msg::Captured(..) => {}
                Msg::Remote(pcm) => self.played(&pcm, true),
                Msg::Reference(pcm) => {
                    self.others.play(&pcm, Instant::now());
                    self.played(&pcm, false);
                }
            }
        }
    }

    /// Opens or closes one side as wanted. After a failure the system's default is tried, once.
    fn apply(&mut self, side: Side, failed: bool) {
        let want = match side {
            Side::Input => self.want_mic,
            Side::Output => self.want_playback,
        };
        let open = match side {
            Side::Input => self.capture.is_some(),
            Side::Output => self.output.is_some(),
        };
        if !want {
            match side {
                Side::Input => self.capture = None,
                Side::Output => self.output = None,
            }
            return;
        }
        if open {
            return;
        }
        self.generations[side as usize] += 1;
        let chosen = match (&self.sound, side) {
            (Sound::System { input, .. }, Side::Input) => input.clone(),
            (Sound::System { output, .. }, Side::Output) => output.clone(),
            (Sound::Wav(_), _) => None,
        };
        let chosen = chosen.filter(|_| !failed);
        let mut result = self.open(side, chosen.as_deref());
        if let (Err(why), Some(_)) = (&result, &chosen) {
            (self.trouble)(format!("{why} The system's is used instead."));
            result = self.open(side, None);
        }
        if let Err(why) = result {
            (self.trouble)(why);
        }
    }

    fn open(&mut self, side: Side, name: Option<&str>) -> Result<(), String> {
        if let Sound::Wav(path) = &self.sound {
            if side == Side::Input {
                self.mic_rs = Resampler::new(RATE, RATE);
                self.capture = Some(Capture::Wav(wav(path, self.me.clone(), self.generations[Side::Input as usize])?));
            }
            return Ok(());
        }
        let what = match side {
            Side::Input => "microphone",
            Side::Output => "speaker",
        };
        let host = cpal::default_host();
        let device = match (side, name) {
            (Side::Input, None) => host.default_input_device(),
            (Side::Output, None) => host.default_output_device(),
            (Side::Input, Some(n)) => host.input_devices().ok().and_then(|mut all| all.find(|d| named(d, n))),
            (Side::Output, Some(n)) => host.output_devices().ok().and_then(|mut all| all.find(|d| named(d, n))),
        };
        let Some(device) = device else {
            return Err(match name {
                Some(n) => format!("There is no {what} called “{n}”."),
                None => format!("There is no {what}."),
            });
        };
        let label = name.map(|n| format!(" “{n}”")).unwrap_or_default();
        let failed = |e: cpal::Error| format!("The {what}{label} could not be opened: {e}.");
        let (me, generation, named) = (self.me.clone(), self.generations[side as usize], label.clone());
        let gone = move |e: cpal::Error| {
            let label = &named;
            // Glitches and a default that moved are not the device going.
            if !matches!(e.kind(), ErrorKind::Xrun | ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied) {
                let _ = me.send(Msg::Broke(side, generation, format!("The {what}{label} stopped: {e}.")));
            }
        };
        match side {
            Side::Input => {
                let config = prefer_48k(device.default_input_config().map_err(failed)?, device.supported_input_configs().map_err(failed)?);
                let (me, rate) = (self.me.clone(), config.sample_rate());
                let stream = match config.sample_format() {
                    cpal::SampleFormat::F32 => input::<f32>(&device, &config, me, generation, gone),
                    cpal::SampleFormat::I16 => input::<i16>(&device, &config, me, generation, gone),
                    cpal::SampleFormat::I32 => input::<i32>(&device, &config, me, generation, gone),
                    f => return Err(format!("The {what}{label} gives samples as {f}, which this app cannot read.")),
                }
                .map_err(failed)?;
                stream.play().map_err(failed)?;
                self.mic_rs = Resampler::new(rate, RATE);
                self.mic_in.clear();
                self.capture = Some(Capture::Device(stream));
            }
            Side::Output => {
                let config =
                    prefer_48k(device.default_output_config().map_err(failed)?, device.supported_output_configs().map_err(failed)?);
                let rate = config.sample_rate();
                lock(&self.playout).configure(rate);
                let playout = self.playout.clone();
                let stream = match config.sample_format() {
                    cpal::SampleFormat::F32 => output::<f32>(&device, &config, playout, gone),
                    cpal::SampleFormat::I16 => output::<i16>(&device, &config, playout, gone),
                    cpal::SampleFormat::I32 => output::<i32>(&device, &config, playout, gone),
                    f => return Err(format!("The {what}{label} takes samples as {f}, which this app cannot give.")),
                }
                .map_err(failed)?;
                stream.play().map_err(failed)?;
                self.out_rs = Resampler::new(RATE, rate);
                self.output = Some(stream);
            }
        }
        Ok(())
    }

    fn captured(&mut self, pcm: &[f32]) {
        self.mic_rs.process(pcm, &mut self.mic_in);
        let whole = self.mic_in.len() / APM_FRAME * APM_FRAME;
        let mut frame = vec![0.0f32; APM_FRAME];
        for chunk in self.mic_in[..whole].chunks(APM_FRAME) {
            // A file hears no speaker: nothing to take out of it.
            if let Sound::Wav(_) = self.sound {
                self.mic_out.extend_from_slice(chunk);
            } else if self.apm.process_capture_f32(&[chunk], &mut [&mut frame]).is_ok() {
                self.mic_out.extend_from_slice(&frame);
                let follow = |was: &mut f32, pcm: &[f32]| *was += (rms(pcm).powi(2) - *was) / ECHO_OVER;
                follow(&mut self.energy.0, chunk);
                follow(&mut self.energy.1, &frame);
                self.others.meet(self.energy.0);
            }
        }
        self.mic_in.drain(..whole);
        while self.mic_out.len() >= SEND_FRAME {
            let f: Vec<f32> = self.mic_out.drain(..SEND_FRAME).collect();
            (self.mic)(f, self.energy.1 < self.energy.0 * ECHO || self.others.are_it(self.energy, Instant::now()));
        }
    }

    /// The remote voice is the echo canceller's reference before it is played.
    fn played(&mut self, pcm: &[f32], here: bool) {
        self.remote.extend_from_slice(pcm);
        let whole = self.remote.len() / APM_FRAME * APM_FRAME;
        let mut frame = vec![0.0f32; APM_FRAME];
        for chunk in self.remote[..whole].chunks(APM_FRAME) {
            let _ = self.apm.process_render_f32(&[chunk], &mut [&mut frame]);
        }
        if here && self.output.is_some() {
            let mut out = vec![];
            self.out_rs.process(&self.remote[..whole], &mut out);
            lock(&self.playout).push(&out);
        }
        self.remote.drain(..whole);
    }
}

fn named(d: &cpal::Device, name: &str) -> bool {
    d.description().is_ok_and(|d| d.name() == name)
}

/// A poisoned lock only means a callback panicked mid-push; the buffer is still a buffer.
fn lock(p: &Mutex<Playout>) -> MutexGuard<'_, Playout> {
    p.lock().unwrap_or_else(|e| e.into_inner())
}

/// The device's own format, at 48 kHz when it has that.
fn prefer_48k(
    default: cpal::SupportedStreamConfig,
    mut all: impl Iterator<Item = cpal::SupportedStreamConfigRange>,
) -> cpal::SupportedStreamConfig {
    let same = |r: &cpal::SupportedStreamConfigRange| r.channels() == default.channels() && r.sample_format() == default.sample_format();
    all.find_map(|r| same(&r).then(|| r.try_with_sample_rate(RATE)).flatten()).unwrap_or(default)
}

fn input<T>(
    dev: &cpal::Device,
    cfg: &cpal::SupportedStreamConfig,
    me: Sender<Msg>,
    generation: u32,
    gone: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = cfg.channels() as usize;
    let data = move |data: &[T], _: &cpal::InputCallbackInfo| {
        let mono = data.chunks(channels).map(|f| f.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / channels as f32).collect();
        let _ = me.send(Msg::Captured(generation, mono));
    };
    dev.build_input_stream::<T, _, _>(cfg.config(), data, gone, None)
}

fn output<T>(
    dev: &cpal::Device,
    cfg: &cpal::SupportedStreamConfig,
    playout: Arc<Mutex<Playout>>,
    gone: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = cfg.channels() as usize;
    let data = move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
        let mut p = lock(&playout);
        for frame in data.chunks_mut(channels) {
            let s = p.next();
            frame.iter_mut().for_each(|x| *x = T::from_sample(s));
        }
    };
    dev.build_output_stream::<T, _, _>(cfg.config(), data, gone, None)
}

/// The WAV file played into the capture side in real time, until stopped.
fn wav(path: &PathBuf, me: Sender<Msg>, generation: u32) -> Result<Arc<AtomicBool>, String> {
    let samples = read_wav(path).map_err(|e| format!("The sound file {} could not be read: {e}.", path.display()))?;
    if samples.is_empty() {
        return Err(format!("The sound file {} is empty.", path.display()));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let run = move || {
        let (start, mut pos) = (Instant::now(), 0);
        for n in 0u64.. {
            if stopped.load(Ordering::Relaxed) {
                return;
            }
            let frame = (0..SEND_FRAME).map(|i| samples[(pos + i) % samples.len()]).collect();
            pos = (pos + SEND_FRAME) % samples.len();
            if me.send(Msg::Captured(generation, frame)).is_err() {
                return;
            }
            thread::sleep((start + Duration::from_millis(20 * (n + 1))).saturating_duration_since(Instant::now()));
        }
    };
    thread::Builder::new().name("gjetr-wav".into()).spawn(run).map_err(|e| format!("The sound file could not be played: {e}."))?;
    Ok(stop)
}

fn read_wav(path: &PathBuf) -> Result<Vec<f32>, hound::Error> {
    let mut r = hound::WavReader::open(path)?;
    let spec = r.spec();
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => r.samples::<f32>().collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => {
            let scale = 1.0 / (1u64 << (spec.bits_per_sample - 1)) as f32;
            r.samples::<i32>().map(|s| s.map(|v| v as f32 * scale)).collect::<Result<_, _>>()?
        }
    };
    let channels = spec.channels.max(1) as usize;
    let mono: Vec<f32> = interleaved.chunks(channels).map(|f| f.iter().sum::<f32>() / channels as f32).collect();
    let mut out = vec![];
    Resampler::new(spec.sample_rate, RATE).process(&mono, &mut out);
    Ok(out)
}

/// Remote audio at the output's rate, with a small start buffer against jitter.
#[derive(Default)]
struct Playout {
    buf: VecDeque<f32>,
    playing: bool,
    start: usize,
    max: usize,
}

impl Playout {
    fn configure(&mut self, rate: u32) {
        self.start = (rate as u128 * PLAYOUT_START.as_millis() / 1000) as usize;
        self.max = (rate as u128 * PLAYOUT_MAX.as_millis() / 1000) as usize;
        self.buf.clear();
        self.playing = false;
    }

    fn push(&mut self, pcm: &[f32]) {
        self.buf.extend(pcm);
        let excess = self.buf.len().saturating_sub(self.max.max(1));
        self.buf.drain(..excess);
        if self.buf.len() >= self.start {
            self.playing = true;
        }
    }

    fn next(&mut self) -> f32 {
        if !self.playing {
            return 0.0;
        }
        self.buf.pop_front().unwrap_or_else(|| {
            self.playing = false;
            0.0
        })
    }
}

/// `even` lifts a quiet voice for whoever is to hear it. That lifts what is left of an echo as well.
fn apm(even: bool) -> AudioProcessing {
    let config = Config {
        high_pass_filter: Some(HighPassFilter::default()),
        echo_canceller: Some(EchoCanceller::default()),
        noise_suppression: Some(NoiseSuppression::default()),
        gain_controller2: even.then(|| GainController2 { adaptive_digital: Some(Default::default()), ..Default::default() }),
        ..Default::default()
    };
    AudioProcessing::builder().config(config).capture_config(StreamConfig::new(RATE, 1)).render_config(StreamConfig::new(RATE, 1)).build()
}

/// Streaming linear interpolation: enough for a voice, and nothing at equal rates.
pub(crate) struct Resampler {
    step: f64,
    pos: f64,
    last: f32,
    primed: bool,
}

impl Resampler {
    pub fn new(from: u32, to: u32) -> Self {
        Resampler { step: from as f64 / to as f64, pos: 0.0, last: 0.0, primed: false }
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if (self.step - 1.0).abs() < f64::EPSILON {
            return out.extend_from_slice(input);
        }
        let (Some(&first), Some(&last)) = (input.first(), input.last()) else { return };
        if !self.primed {
            (self.last, self.primed) = (first, true);
        }
        // Index -1 is the last sample of the call before.
        let at = |i: isize| if i < 0 { self.last } else { input[i as usize] };
        let n = input.len() as f64;
        let mut t = self.pos - 1.0;
        while t < n - 1.0 {
            let i = t.floor();
            let (a, b) = (at(i as isize), at(i as isize + 1));
            out.push(a + (b - a) * (t - i) as f32);
            t += self.step;
        }
        self.pos = t - (n - 1.0);
        self.last = last;
    }
}

/// Root mean square, full scale 1.
pub(crate) fn rms(pcm: &[f32]) -> f32 {
    if pcm.is_empty() {
        return 0.0;
    }
    (pcm.iter().map(|s| s * s).sum::<f32>() / pcm.len() as f32).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_echo_that_slipped_through_is_still_the_speakers() {
        let (mut o, t0) = (Others::default(), Instant::now());
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let loud = vec![0.1f32; APM_FRAME];
        for i in 0..400 {
            o.play(&loud, at(i * 10));
            // It comes back 10 dB quieter.
            o.meet(0.001);
            if i == 100 {
                assert!(o.are_it((0.001, 0.001), at(1_000)), "not yet: it is learning the room");
            }
        }
        let now = at(4_000);
        assert!(o.are_it((0.001, 0.000_9), now), "all of it came through, as loud as ever");
        assert!(!o.are_it((0.004, 0.003), now), "someone talks over it");
        assert!(!o.are_it((0.001, 0.000_2), now), "someone talks under it, and the echo is out");
        assert!(!o.are_it((0.001, 0.001), at(6_000)), "nothing has played for a while");
    }

    #[test]
    fn resampler_keeps_duration_and_shape() {
        for (from, to) in [(16_000, 48_000), (44_100, 48_000), (48_000, 44_100), (96_000, 48_000)] {
            let mut r = Resampler::new(from, to);
            let mut out = vec![];
            let sine: Vec<f32> = (0..from).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / from as f32).sin()).collect();
            sine.chunks(333).for_each(|c| r.process(c, &mut out));
            assert!((out.len() as i64 - to as i64).abs() <= 2, "{from}->{to}: {}", out.len());
            let peak = out.iter().fold(0f32, |m, s| m.max(s.abs()));
            assert!(peak > 0.9 && peak <= 1.0001, "{from}->{to}: peak {peak}");
        }
    }

    #[test]
    fn echo_canceller_removes_a_played_signal_from_the_mic() {
        // The mic hears the remote voice 30 ms late and softer; AEC3 should take most of it out.
        let mut apm = apm(true);
        let delay = 30 * APM_FRAME / 10;
        let n = RATE as usize * 6;
        let mut rng = 1u32;
        let render: Vec<f32> = (0..n)
            .map(|i| {
                rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let noise = (rng >> 8) as f32 / (1u32 << 24) as f32 - 0.5;
                0.3 * noise * ((i as f32 / RATE as f32) * 3.0).sin().abs()
            })
            .collect();
        let capture: Vec<f32> = (0..n).map(|i| if i >= delay { 0.5 * render[i - delay] } else { 0.0 }).collect();
        let mut out = vec![0.0; APM_FRAME];
        let (mut e_in, mut e_out) = (0.0f64, 0.0f64);
        for k in 0..n / APM_FRAME {
            let (r, c) = (&render[k * APM_FRAME..(k + 1) * APM_FRAME], &capture[k * APM_FRAME..(k + 1) * APM_FRAME]);
            apm.process_render_f32(&[r], &mut [&mut out]).unwrap();
            apm.process_capture_f32(&[c], &mut [&mut out]).unwrap();
            if k * APM_FRAME > n / 2 {
                e_in += c.iter().map(|s| (*s as f64).powi(2)).sum::<f64>();
                e_out += out.iter().map(|s| (*s as f64).powi(2)).sum::<f64>();
            }
        }
        let erle = 10.0 * (e_in / e_out.max(1e-12)).log10();
        assert!(erle > 20.0, "echo return loss enhancement {erle:.1} dB");
    }

    #[test]
    fn speech_gets_through_while_the_far_end_talks() {
        // The reader talks over the voice, in headphones: the echo canceller must not take the reader out.
        // (Against a steady tone it does, by 40 dB: a voice is not a tone.)
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../e2e/audio");
        let (near, far) = (read_wav(&dir.join("hello.wav")).unwrap(), read_wav(&dir.join("count-files.wav")).unwrap());
        let mut apm = apm(true);
        let mut out = vec![0.0; APM_FRAME];
        let (mut e_in, mut e_out) = (0.0f64, 0.0f64);
        for k in 0..near.len().min(far.len()) / APM_FRAME {
            let (c, r) = (&near[k * APM_FRAME..(k + 1) * APM_FRAME], &far[k * APM_FRAME..(k + 1) * APM_FRAME]);
            apm.process_render_f32(&[r], &mut [&mut out]).unwrap();
            apm.process_capture_f32(&[c], &mut [&mut out]).unwrap();
            if k >= 100 {
                e_in += c.iter().map(|s| (*s as f64).powi(2)).sum::<f64>();
                e_out += out.iter().map(|s| (*s as f64).powi(2)).sum::<f64>();
            }
        }
        let kept = 10.0 * (e_out / e_in).log10();
        assert!(kept > -6.0, "speech kept at {kept:.1} dB");
    }

    #[test]
    fn playout_waits_for_a_start_buffer_and_bounds_the_delay() {
        let mut p = Playout::default();
        p.configure(48_000);
        p.push(&[0.5; 480]);
        assert_eq!(p.next(), 0.0, "below the start buffer");
        p.push(&vec![0.5; 48_000]);
        assert_eq!(p.buf.len(), p.max);
        assert_eq!(p.next(), 0.5);
    }
}
