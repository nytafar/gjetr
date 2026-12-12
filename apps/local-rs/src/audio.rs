//! Audio for a call: mic in, remote voice out, both as 48 kHz mono f32.
//!
//! With real devices, the mic goes through WebRTC's audio processing (AEC3 echo cancellation,
//! noise suppression, AGC2, high-pass) from `sonora`, with the remote voice as the echo reference.
//! That is the same processing Chromium applies, so the voice played through laptop speakers is
//! not sent back to it. With a WAV file (`--fake-audio`), the file is the mic, looped in real
//! time, and remote audio is only measured.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use sonora::config::{EchoCanceller, GainController2, HighPassFilter, NoiseSuppression};
use sonora::{AudioProcessing, Config, StreamConfig};
use tokio::sync::mpsc;

pub const RATE: u32 = 48_000;
/// One APM frame: 10 ms.
const APM_FRAME: usize = (RATE / 100) as usize;
/// One Opus frame: 20 ms.
pub const SEND_FRAME: usize = 2 * APM_FRAME;
/// Remote audio buffered before playback starts or resumes after an underrun.
const PLAYOUT_START: Duration = Duration::from_millis(60);
/// Playout buffer cap; beyond it the oldest audio is dropped to bound latency.
const PLAYOUT_MAX: Duration = Duration::from_millis(400);

#[derive(Debug, Clone)]
pub enum Source {
    /// The system's devices, or ones whose name contains these strings.
    Devices { input: Option<String>, output: Option<String> },
    /// A WAV file as the mic, looped; nothing is played.
    Wav(PathBuf),
}

/// An open audio path. Dropping it stops the devices or the WAV reader.
pub struct Audio {
    /// 20 ms mic frames at 48 kHz mono, echo-cancelled.
    pub mic: mpsc::Receiver<Vec<f32>>,
    /// Remote audio to play, 48 kHz mono.
    pub play: std_mpsc::Sender<Vec<f32>>,
    _stop: Stopper,
}

struct Stopper(Option<Box<dyn FnOnce() + Send>>);
impl Drop for Stopper {
    fn drop(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}

pub fn open(source: &Source) -> Result<Audio> {
    match source {
        Source::Wav(path) => open_wav(path),
        Source::Devices { input, output } => open_devices(input.as_deref(), output.as_deref()),
    }
}

// ---------- WAV mic ----------

fn open_wav(path: &Path) -> Result<Audio> {
    let samples = read_wav_48k_mono(path)?;
    if samples.is_empty() {
        bail!("{} has no samples", path.display());
    }
    let (mic_tx, mic) = mpsc::channel(50);
    let (play, play_rx) = std_mpsc::channel::<Vec<f32>>();
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop2 = stop.clone();
    thread::Builder::new().name("wav-mic".into()).spawn(move || {
        let mut pos = 0;
        let start = Instant::now();
        for n in 0u64.. {
            if stop2.load(std::sync::atomic::Ordering::Relaxed) {
                return;
            }
            let frame: Vec<f32> = (0..SEND_FRAME).map(|i| samples[(pos + i) % samples.len()]).collect();
            pos = (pos + SEND_FRAME) % samples.len();
            if mic_tx.try_send(frame).is_err() && mic_tx.is_closed() {
                return;
            }
            // Drain remote audio: nothing plays it.
            while play_rx.try_recv().is_ok() {}
            let due = start + Duration::from_millis(20 * (n + 1));
            thread::sleep(due.saturating_duration_since(Instant::now()));
        }
    })?;
    Ok(Audio { mic, play, _stop: Stopper(Some(Box::new(move || stop.store(true, std::sync::atomic::Ordering::Relaxed)))) })
}

fn read_wav_48k_mono(path: &Path) -> Result<Vec<f32>> {
    let mut r = hound::WavReader::open(path).with_context(|| format!("open {}", path.display()))?;
    let spec = r.spec();
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => r.samples::<f32>().collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => {
            let scale = 1.0 / (1u64 << (spec.bits_per_sample - 1)) as f32;
            r.samples::<i32>().map(|s| s.map(|v| v as f32 * scale)).collect::<Result<_, _>>()?
        }
    };
    let mono = downmix(&interleaved, spec.channels as usize);
    let mut out = Vec::with_capacity(mono.len() * RATE as usize / spec.sample_rate as usize + 1);
    Resampler::new(spec.sample_rate, RATE).process(&mono, &mut out);
    Ok(out)
}

// ---------- devices ----------

enum DspIn {
    Mic(Vec<f32>),
    Remote(Vec<f32>),
}

fn open_devices(input: Option<&str>, output: Option<&str>) -> Result<Audio> {
    let (mic_tx, mic) = mpsc::channel(50);
    let (dsp_tx, dsp_rx) = std_mpsc::channel::<DspIn>();
    let (play, play_rx) = std_mpsc::channel::<Vec<f32>>();

    // Remote audio enters the DSP thread as the echo reference before it is played.
    let fwd = dsp_tx.clone();
    thread::Builder::new().name("audio-remote".into()).spawn(move || {
        while let Ok(pcm) = play_rx.recv() {
            if fwd.send(DspIn::Remote(pcm)).is_err() {
                return;
            }
        }
    })?;

    // cpal streams aren't Send on every platform: one thread builds and owns them until stopped.
    let (ready_tx, ready_rx) = std_mpsc::channel::<Result<(u32, u32)>>();
    let (stop_tx, stop_rx) = std_mpsc::channel::<()>();
    let playout = Arc::new(Mutex::new(Playout::default()));
    let playout2 = playout.clone();
    let (input, output) = (input.map(str::to_owned), output.map(str::to_owned));
    thread::Builder::new().name("audio-devices".into()).spawn(move || {
        let streams = build_streams(input.as_deref(), output.as_deref(), dsp_tx, playout2);
        match streams {
            Ok((inp, out, rates)) => {
                let _ = ready_tx.send(Ok(rates));
                let _ = stop_rx.recv();
                drop((inp, out));
            }
            Err(e) => {
                let _ = ready_tx.send(Err(e));
            }
        }
    })?;
    let (in_rate, out_rate) = ready_rx.recv().map_err(|_| anyhow!("audio thread died"))??;
    playout.lock().unwrap().configure(out_rate);

    thread::Builder::new().name("audio-dsp".into()).spawn(move || dsp(dsp_rx, mic_tx, playout, in_rate, out_rate))?;

    Ok(Audio {
        mic,
        play,
        _stop: Stopper(Some(Box::new(move || {
            let _ = stop_tx.send(());
        }))),
    })
}

fn pick(devices: impl Iterator<Item = cpal::Device>, want: &str) -> Option<cpal::Device> {
    let want = want.to_lowercase();
    devices.into_iter().find(|d| d.description().is_ok_and(|n| n.to_string().to_lowercase().contains(&want)))
}

type Streams = (cpal::Stream, cpal::Stream, (u32, u32));

fn build_streams(input: Option<&str>, output: Option<&str>, dsp: std_mpsc::Sender<DspIn>, playout: Arc<Mutex<Playout>>) -> Result<Streams> {
    let host = cpal::default_host();
    let in_dev = match input {
        Some(name) => pick(host.input_devices()?, name).ok_or_else(|| anyhow!("no input device matching {name:?}"))?,
        None => host.default_input_device().ok_or_else(|| anyhow!("no default input device"))?,
    };
    let out_dev = match output {
        Some(name) => pick(host.output_devices()?, name).ok_or_else(|| anyhow!("no output device matching {name:?}"))?,
        None => host.default_output_device().ok_or_else(|| anyhow!("no default output device"))?,
    };
    let in_cfg = prefer_48k(in_dev.default_input_config()?, in_dev.supported_input_configs()?.collect());
    let out_cfg = prefer_48k(out_dev.default_output_config()?, out_dev.supported_output_configs()?.collect());
    let in_rate = in_cfg.sample_rate();
    let out_rate = out_cfg.sample_rate();

    let err = |e: cpal::Error| eprintln!("audio: {e}");
    let input = match in_cfg.sample_format() {
        cpal::SampleFormat::F32 => input_stream::<f32>(&in_dev, &in_cfg, dsp, err)?,
        cpal::SampleFormat::I16 => input_stream::<i16>(&in_dev, &in_cfg, dsp, err)?,
        cpal::SampleFormat::I32 => input_stream::<i32>(&in_dev, &in_cfg, dsp, err)?,
        f => bail!("unsupported input sample format {f:?}"),
    };
    let output = match out_cfg.sample_format() {
        cpal::SampleFormat::F32 => output_stream::<f32>(&out_dev, &out_cfg, playout, err)?,
        cpal::SampleFormat::I16 => output_stream::<i16>(&out_dev, &out_cfg, playout, err)?,
        cpal::SampleFormat::I32 => output_stream::<i32>(&out_dev, &out_cfg, playout, err)?,
        f => bail!("unsupported output sample format {f:?}"),
    };
    input.play()?;
    output.play()?;
    Ok((input, output, (in_rate, out_rate)))
}

/// The device's default format, at 48 kHz when the device offers it.
fn prefer_48k(default: cpal::SupportedStreamConfig, all: Vec<cpal::SupportedStreamConfigRange>) -> cpal::SupportedStreamConfig {
    all.into_iter()
        .filter(|r| r.channels() == default.channels() && r.sample_format() == default.sample_format())
        .find_map(|r| r.try_with_sample_rate(RATE))
        .unwrap_or(default)
}

fn input_stream<T>(
    dev: &cpal::Device,
    cfg: &cpal::SupportedStreamConfig,
    dsp: std_mpsc::Sender<DspIn>,
    err: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = cfg.channels() as usize;
    let stream = dev.build_input_stream::<T, _, _>(
        cfg.config(),
        move |data: &[T], _| {
            let mono: Vec<f32> = data
                .chunks(channels)
                .map(|f| f.iter().map(|s| <f32 as FromSample<T>>::from_sample_(*s)).sum::<f32>() / channels as f32)
                .collect();
            let _ = dsp.send(DspIn::Mic(mono));
        },
        err,
        None,
    )?;
    Ok(stream)
}

fn output_stream<T>(
    dev: &cpal::Device,
    cfg: &cpal::SupportedStreamConfig,
    playout: Arc<Mutex<Playout>>,
    err: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = cfg.channels() as usize;
    let stream = dev.build_output_stream::<T, _, _>(
        cfg.config(),
        move |data: &mut [T], _| {
            let mut p = playout.lock().unwrap();
            for frame in data.chunks_mut(channels) {
                let s = p.next();
                for x in frame {
                    *x = T::from_sample(s);
                }
            }
        },
        err,
        None,
    )?;
    Ok(stream)
}

/// Remote audio at the output device's rate, with a small start buffer against jitter.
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
        match self.buf.pop_front() {
            Some(s) => s,
            None => {
                self.playing = false;
                0.0
            }
        }
    }
}

fn apm() -> AudioProcessing {
    let config = Config {
        high_pass_filter: Some(HighPassFilter::default()),
        echo_canceller: Some(EchoCanceller::default()),
        noise_suppression: Some(NoiseSuppression::default()),
        gain_controller2: Some(GainController2 { adaptive_digital: Some(Default::default()), ..Default::default() }),
        ..Default::default()
    };
    AudioProcessing::builder().config(config).capture_config(StreamConfig::new(RATE, 1)).render_config(StreamConfig::new(RATE, 1)).build()
}

/// The DSP thread: resamples to 48 kHz, runs the APM on 10 ms frames (render = remote voice,
/// capture = mic), sends 20 ms mic frames on, and hands remote audio to the playout buffer.
fn dsp(rx: std_mpsc::Receiver<DspIn>, mic_tx: mpsc::Sender<Vec<f32>>, playout: Arc<Mutex<Playout>>, in_rate: u32, out_rate: u32) {
    let mut apm = apm();
    let mut mic_rs = Resampler::new(in_rate, RATE);
    let mut out_rs = Resampler::new(RATE, out_rate);
    let mut mic_in: Vec<f32> = Vec::new();
    let mut mic_out: Vec<f32> = Vec::new();
    let mut remote: Vec<f32> = Vec::new();
    let mut frame = vec![0.0f32; APM_FRAME];
    let mut resampled = Vec::new();
    while let Ok(msg) = rx.recv() {
        match msg {
            DspIn::Remote(pcm) => {
                remote.extend_from_slice(&pcm);
                let whole = remote.len() / APM_FRAME * APM_FRAME;
                for chunk in remote[..whole].chunks(APM_FRAME) {
                    let _ = apm.process_render_f32(&[chunk], &mut [&mut frame]);
                }
                resampled.clear();
                out_rs.process(&remote[..whole], &mut resampled);
                playout.lock().unwrap().push(&resampled);
                remote.drain(..whole);
            }
            DspIn::Mic(pcm) => {
                mic_rs.process(&pcm, &mut mic_in);
                let whole = mic_in.len() / APM_FRAME * APM_FRAME;
                for chunk in mic_in[..whole].chunks(APM_FRAME) {
                    if apm.process_capture_f32(&[chunk], &mut [&mut frame]).is_ok() {
                        mic_out.extend_from_slice(&frame);
                    }
                }
                mic_in.drain(..whole);
                while mic_out.len() >= SEND_FRAME {
                    let f: Vec<f32> = mic_out.drain(..SEND_FRAME).collect();
                    if mic_tx.try_send(f).is_err() && mic_tx.is_closed() {
                        return;
                    }
                }
            }
        }
    }
}

// ---------- helpers ----------

fn downmix(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved.chunks(channels).map(|f| f.iter().sum::<f32>() / channels as f32).collect()
}

/// Streaming linear-interpolation resampler (voice quality; a no-op at equal rates).
pub struct Resampler {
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
            out.extend_from_slice(input);
            return;
        }
        if input.is_empty() {
            return;
        }
        if !self.primed {
            self.last = input[0];
            self.primed = true;
        }
        // Index -1 is `last`, 0.. is `input`.
        let at = |i: isize| if i < 0 { self.last } else { input[i as usize] };
        let n = input.len() as f64;
        let mut t = self.pos - 1.0;
        while t < n - 1.0 {
            let i = t.floor();
            let frac = (t - i) as f32;
            let a = at(i as isize);
            let b = at(i as isize + 1);
            out.push(a + (b - a) * frac);
            t += self.step;
        }
        self.pos = t - (n - 1.0);
        self.last = input[input.len() - 1];
    }
}

/// Signal energy the way WebRTC stats count `totalAudioEnergy`: sum of squared samples
/// (full scale = 1) times the sample duration.
pub fn energy(pcm: &[f32]) -> f64 {
    pcm.iter().map(|s| (*s as f64).powi(2)).sum::<f64>() / RATE as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampler_keeps_duration_and_shape() {
        for (from, to) in [(16_000, 48_000), (44_100, 48_000), (48_000, 44_100), (96_000, 48_000)] {
            let mut r = Resampler::new(from, to);
            let mut out = vec![];
            let secs = 1.0;
            let n = (from as f64 * secs) as usize;
            let sine: Vec<f32> = (0..n).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / from as f32).sin()).collect();
            for chunk in sine.chunks(333) {
                r.process(chunk, &mut out);
            }
            let expect = (to as f64 * secs) as isize;
            assert!((out.len() as isize - expect).abs() <= 2, "{from}->{to}: {} vs {expect}", out.len());
            let peak = out.iter().fold(0f32, |m, s| m.max(s.abs()));
            assert!(peak > 0.9 && peak <= 1.0001, "{from}->{to}: peak {peak}");
        }
    }

    #[test]
    fn echo_canceller_removes_a_played_signal_from_the_mic() {
        // The mic hears the remote voice 30 ms late and attenuated; AEC3 should remove most of it.
        let mut apm = apm();
        let delay = 30 * APM_FRAME / 10;
        let secs = 6;
        let n = RATE as usize * secs;
        let mut rng = 1u32;
        let render: Vec<f32> = (0..n)
            .map(|i| {
                rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let noise = (rng >> 8) as f32 / (1u32 << 24) as f32 - 0.5;
                let env = ((i as f32 / RATE as f32) * 3.0).sin().abs();
                0.3 * noise * env
            })
            .collect();
        let capture: Vec<f32> = (0..n).map(|i| if i >= delay { 0.5 * render[i - delay] } else { 0.0 }).collect();
        let mut out = vec![0.0; APM_FRAME];
        let (mut e_in, mut e_out) = (0.0, 0.0);
        for k in 0..n / APM_FRAME {
            let r = &render[k * APM_FRAME..(k + 1) * APM_FRAME];
            let c = &capture[k * APM_FRAME..(k + 1) * APM_FRAME];
            apm.process_render_f32(&[r], &mut [&mut out]).unwrap();
            apm.process_capture_f32(&[c], &mut [&mut out]).unwrap();
            if k * APM_FRAME > n / 2 {
                e_in += energy(c);
                e_out += energy(&out);
            }
        }
        let erle_db = 10.0 * (e_in / e_out.max(1e-12)).log10();
        eprintln!("ERLE {erle_db:.1} dB");
        assert!(erle_db > 20.0, "echo return loss enhancement {erle_db:.1} dB");
    }

    #[test]
    fn playout_waits_for_a_start_buffer_and_bounds_latency() {
        let mut p = Playout::default();
        p.configure(48_000);
        p.push(&vec![0.5; 480]);
        assert_eq!(p.next(), 0.0, "below the start buffer");
        p.push(&vec![0.5; 48_000]);
        assert_eq!(p.buf.len(), p.max);
        assert_eq!(p.next(), 0.5);
    }
}
