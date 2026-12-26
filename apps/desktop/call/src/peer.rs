//! One WebRTC peer on its own thread: `str0m` (sans-IO) between UDP sockets, Opus and the sound.
//!
//! The rules of design 02 (4.8, B3): the plan's data channels are made before the offer, every candidate is
//! in it (one host candidate per local IPv4 address, no trickle, no ICE servers), the microphone sends
//! nothing before the peer is connected, and nothing is ever sent on a data channel.
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::thread;
use std::time::{Duration, Instant};

use gjetr_core::call::{MediaIn, MediaState, NoOffer, Peer};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::format::Codec;
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event as RtcEvent, IceConnectionState, Input, Output, Rtc};

use crate::audio::{self, Audio, SEND_FRAME, Sound};
use crate::listen::{Listener, Lookback};
use crate::{Emit, Event, Levels};

/// No `connected` this long after the answer: the peer has failed.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// `disconnected` this long: the peer has failed.
const DISCONNECTED_TIMEOUT: Duration = Duration::from_secs(15);
/// Without the microphone's frames, silence goes on this clock, as a shut track's would.
const FRAME: Duration = Duration::from_millis(20);
/// An open microphone this long without a frame has stopped: silence goes in its place.
const MIC_GAP: Duration = Duration::from_millis(60);
const LEVELS: Duration = Duration::from_millis(200);
/// How long a socket's reader waits before it looks whether the peer is gone.
const READ_WAIT: Duration = Duration::from_millis(100);
/// Data channel events worth a line in the host's journal (WebRtcMediaPeer.kt); the per-word ones are not.
const TRACED: [&str; 5] = ["session.started", "session.context.appended", "turn.created", "turn.done", "delegation.created"];

pub(crate) enum Cmd {
    Answer(String),
    Mic(bool),
    /// What was said before the microphone here opens.
    Before(Listener),
    Playback(bool),
    /// A tone, as the voice would sound.
    Tone(Vec<f32>),
    Use(Sound),
}

enum In {
    Cmd(Cmd),
    Net(Datagram),
    Mic(Vec<f32>),
}

struct Datagram {
    data: Vec<u8>,
    source: SocketAddr,
    destination: SocketAddr,
    at: Instant,
}

/// The way to a peer's thread. Dropping it ends the peer, without a word.
pub(crate) struct PeerHandle {
    tx: Sender<In>,
    closed: Arc<AtomicBool>,
}

impl PeerHandle {
    pub fn start(peer: Peer, channels: Vec<String>, sound: Sound, emit: Emit) -> PeerHandle {
        let (tx, rx) = channel();
        let closed = Arc::new(AtomicBool::new(false));
        let handle = PeerHandle { tx: tx.clone(), closed: closed.clone() };
        let said = emit.clone();
        let run = move || {
            match Running::setup(peer, &channels, sound, tx, closed.clone(), emit.clone()) {
                Err(no) => emit(Event::Call(peer, MediaIn::Offer(Err(no)))),
                Ok((run, sdp)) => {
                    emit(Event::Call(peer, MediaIn::Offer(Ok(sdp))));
                    run.run(rx);
                }
            }
            closed.store(true, Ordering::Relaxed);
        };
        if let Err(e) = thread::Builder::new().name("gjetr-peer".into()).spawn(run) {
            said(Event::Call(peer, MediaIn::Offer(Err(NoOffer::Failed(format!("the call's thread could not start: {e}"))))));
        }
        handle
    }

    pub fn send(&self, c: Cmd) {
        let _ = self.tx.send(In::Cmd(c));
    }
}

impl Drop for PeerHandle {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Relaxed);
    }
}

struct Running {
    peer: Peer,
    emit: Emit,
    rtc: Rtc,
    sockets: Vec<(UdpSocket, SocketAddr)>,
    pending: Option<SdpPendingOffer>,
    mid: Mid,
    audio: Audio,
    encoder: opus::Encoder,
    decoder: opus::Decoder,
    closed: Arc<AtomicBool>,
    pt: Option<Pt>,
    rtp: u64,
    connected: bool,
    ever: bool,
    playback: bool,
    /// Fail at this instant: no connection, or too long without it.
    deadline: Option<Instant>,
    mic: bool,
    /// Listens until the microphone here gives its first frame.
    before: Option<Listener>,
    /// What it heard, until that has been sent.
    lookback: Option<Lookback>,
    /// When the next silent frame is due.
    silence_at: Instant,
    levels: (f32, usize, f32, usize),
    levels_at: Instant,
    state: MediaState,
}

impl Running {
    fn setup(
        peer: Peer,
        channels: &[String],
        sound: Sound,
        tx: Sender<In>,
        closed: Arc<AtomicBool>,
        emit: Emit,
    ) -> Result<(Running, String), NoOffer> {
        let failed = |what: &str, e: &dyn std::fmt::Display| NoOffer::Failed(format!("{what}: {e}"));
        let now = Instant::now();
        let mut rtc = Rtc::builder().clear_codecs().enable_opus(true, false).build(now);
        let mut sockets = vec![];
        for ip in local_ips() {
            let Ok(sock) = UdpSocket::bind(SocketAddr::new(ip, 0)) else { continue };
            let Ok(addr) = sock.local_addr() else { continue };
            let Ok(c) = Candidate::host(addr, "udp") else { continue };
            if rtc.add_local_candidate(c).is_some() {
                sockets.push((sock, addr));
            }
        }
        if sockets.is_empty() {
            return Err(NoOffer::NoCandidates);
        }
        let mut change = rtc.sdp_api();
        let mid = change.add_media(MediaKind::Audio, Direction::SendRecv, None, None, None);
        for label in channels {
            change.add_channel(label.clone());
        }
        let (offer, pending) = change.apply().ok_or_else(|| NoOffer::Failed("nothing to offer".into()))?;
        let sdp = offer.to_sdp_string();
        let encoder = opus::Encoder::new(audio::RATE, opus::Channels::Mono, opus::Application::Voip).map_err(|e| failed("opus", &e))?;
        let decoder = opus::Decoder::new(audio::RATE, opus::Channels::Mono).map_err(|e| failed("opus", &e))?;
        let mic = tx.clone();
        let said = emit.clone();
        let trouble = move |why| said(Event::Call(peer, MediaIn::Trouble(why)));
        let audio = Audio::start(sound, move |f, _| drop(mic.send(In::Mic(f))), trouble).map_err(NoOffer::Failed)?;
        for (sock, addr) in &sockets {
            let sock = sock.try_clone().map_err(|e| failed("the network", &e))?;
            read(sock, *addr, tx.clone(), closed.clone()).map_err(|e| failed("the network", &e))?;
        }
        let run = Running {
            peer,
            emit,
            rtc,
            sockets,
            pending: Some(pending),
            mid,
            audio,
            encoder,
            decoder,
            closed,
            pt: None,
            rtp: 0,
            connected: false,
            ever: false,
            playback: false,
            deadline: None,
            mic: false,
            before: None,
            lookback: None,
            silence_at: now,
            levels: (0.0, 0, 0.0, 0),
            levels_at: now,
            state: MediaState::Connecting,
        };
        Ok((run, sdp))
    }

    fn run(mut self, rx: Receiver<In>) {
        // Why it failed is for no one: the call says "media connection failed" either way.
        if self.serve(&rx).is_err() {
            self.set(MediaState::Failed);
        }
        self.closed.store(true, Ordering::Relaxed);
        self.rtc.disconnect();
    }

    fn say(&self, what: MediaIn) {
        (self.emit)(Event::Call(self.peer, what));
    }

    fn serve(&mut self, rx: &Receiver<In>) -> Result<(), String> {
        loop {
            if self.closed.load(Ordering::Relaxed) {
                return Ok(());
            }
            let timeout = self.drain()?;
            let now = Instant::now();
            if !self.rtc.is_alive() && self.connected {
                // Closed from the far end: the host's call.ended usually follows; else the timer fails it.
                self.connected = false;
                self.deadline = Some(now + DISCONNECTED_TIMEOUT);
                self.set(MediaState::Disconnected);
            }
            let silence = self.connected.then_some(self.silence_at);
            let levels = self.connected.then(|| self.levels_at + LEVELS);
            // Never longer than a reader's wait, so a close is seen soon.
            let wake = [Some(timeout), self.deadline, silence, levels, Some(now + READ_WAIT)].into_iter().flatten().min().expect("one");
            match rx.recv_timeout(wake.saturating_duration_since(now)) {
                Ok(In::Cmd(Cmd::Answer(sdp))) => self.answer(&sdp)?,
                Ok(In::Cmd(Cmd::Mic(on))) => {
                    self.mic = on;
                    if !on {
                        (self.before, self.lookback) = (None, None);
                    }
                    self.silence_at = Instant::now() + if on { MIC_GAP } else { Duration::ZERO };
                    self.audio.mic(on);
                }
                Ok(In::Cmd(Cmd::Before(l))) => self.before = Some(l),
                Ok(In::Cmd(Cmd::Tone(pcm))) => self.audio.remote(pcm),
                Ok(In::Cmd(Cmd::Playback(on))) => {
                    self.playback = on;
                    self.audio.playback(on);
                }
                Ok(In::Cmd(Cmd::Use(sound))) => self.audio.use_sound(sound),
                Ok(In::Net(d)) => {
                    if let Ok(r) = Receive::new(Protocol::Udp, d.source, d.destination, &d.data) {
                        self.rtc.handle_input(Input::Receive(d.at, r)).map_err(|e| e.to_string())?;
                    }
                }
                // What the capture still had when it was shut is not sent.
                Ok(In::Mic(mut frame)) if self.mic => {
                    if let Some(l) = self.before.take() {
                        self.lookback = l.take();
                    }
                    if let Some(l) = &mut self.lookback {
                        let done;
                        (frame, done) = l.send(&frame);
                        if done {
                            self.lookback = None;
                        }
                    }
                    self.send_frame(&frame)?;
                    self.silence_at = Instant::now() + MIC_GAP;
                }
                Ok(In::Mic(_)) => {}
                Err(RecvTimeoutError::Disconnected) => return Ok(()),
                Err(RecvTimeoutError::Timeout) => {
                    let now = Instant::now();
                    if self.deadline.is_some_and(|d| d <= now) {
                        return Err(if self.ever { "media disconnected too long" } else { "media did not connect" }.into());
                    }
                    if self.connected && now >= self.silence_at {
                        self.send_frame(&[0.0; SEND_FRAME])?;
                        self.silence_at += FRAME;
                        // Behind by more than a few frames (a busy machine): the clock starts again.
                        if self.silence_at + 3 * FRAME < now {
                            self.silence_at = now + FRAME;
                        }
                    }
                    if self.connected && now >= self.levels_at + LEVELS {
                        self.say_levels();
                    }
                    self.rtc.handle_input(Input::Timeout(now)).map_err(|e| e.to_string())?;
                }
            }
        }
    }

    fn answer(&mut self, sdp: &str) -> Result<(), String> {
        let applied = SdpAnswer::from_sdp_string(sdp)
            .map_err(|e| format!("the host's answer cannot be read: {}", e.to_string().lines().next().unwrap_or("unreadable SDP")))
            .and_then(|answer| {
                let pending = self.pending.take().ok_or("the answer came twice")?;
                self.rtc.sdp_api().accept_answer(pending, answer).map_err(|e| format!("the host's answer was refused: {e}"))
            });
        match applied {
            Ok(()) => self.deadline = Some(Instant::now() + CONNECT_TIMEOUT),
            Err(why) => {
                self.say(MediaIn::Refused(why));
                self.closed.store(true, Ordering::Relaxed);
            }
        }
        Ok(())
    }

    fn send_frame(&mut self, pcm: &[f32]) -> Result<(), String> {
        if !self.connected {
            return Ok(());
        }
        let Some(pt) = self.pt.or_else(|| self.opus_pt()) else { return Ok(()) };
        self.pt = Some(pt);
        let mut out = [0u8; 1500];
        let n = self.encoder.encode_float(pcm, &mut out).map_err(|e| e.to_string())?;
        let Some(writer) = self.rtc.writer(self.mid) else { return Ok(()) };
        let at = MediaTime::new(self.rtp, Frequency::FORTY_EIGHT_KHZ);
        writer.write(pt, Instant::now(), at, out[..n].to_vec()).map_err(|e| e.to_string())?;
        self.rtp += SEND_FRAME as u64;
        let r = audio::rms(pcm);
        self.levels.0 += r * r * pcm.len() as f32;
        self.levels.1 += pcm.len();
        Ok(())
    }

    fn say_levels(&mut self) {
        let (si, ni, so, no) = std::mem::take(&mut self.levels);
        let level = |s: f32, n: usize| if n == 0 { 0.0 } else { (s / n as f32).sqrt() };
        self.levels_at = Instant::now();
        (self.emit)(Event::Levels(Levels { input: level(si, ni), output: level(so, no) }));
    }

    fn opus_pt(&mut self) -> Option<Pt> {
        let writer = self.rtc.writer(self.mid)?;
        writer.payload_params().find(|p| p.spec().codec == Codec::Opus).map(|p| p.pt())
    }

    /// `poll_output` until the next timeout (str0m's rule: drain after every input).
    fn drain(&mut self) -> Result<Instant, String> {
        loop {
            match self.rtc.poll_output().map_err(|e| e.to_string())? {
                Output::Timeout(t) => return Ok(t),
                Output::Transmit(t) => {
                    if let Some((s, _)) = self.sockets.iter().find(|(_, a)| *a == t.source) {
                        let _ = s.send_to(&t.contents, t.destination);
                    }
                }
                Output::Event(e) => self.on_event(e),
            }
        }
    }

    fn on_event(&mut self, e: RtcEvent) {
        match e {
            RtcEvent::Connected => self.up(),
            RtcEvent::IceConnectionStateChange(IceConnectionState::Disconnected) if self.connected => {
                self.connected = false;
                self.deadline = Some(Instant::now() + DISCONNECTED_TIMEOUT);
                self.set(MediaState::Disconnected);
            }
            RtcEvent::IceConnectionStateChange(IceConnectionState::Connected | IceConnectionState::Completed)
                if self.ever && !self.connected =>
            {
                self.up()
            }
            RtcEvent::MediaData(data) => {
                let mut pcm = vec![0.0f32; 5760];
                if let Ok(n) = self.decoder.decode_float(&data.data, &mut pcm, false) {
                    pcm.truncate(n);
                    let r = audio::rms(&pcm);
                    self.levels.2 += r * r * n as f32;
                    self.levels.3 += n;
                    if self.playback {
                        self.audio.remote(pcm);
                    }
                }
            }
            RtcEvent::ChannelData(d) if !d.binary => {
                if let Some(kind) = traced(&d.data) {
                    self.say(MediaIn::Trace(kind));
                }
            }
            RtcEvent::Closed if self.connected => {
                self.connected = false;
                self.deadline = Some(Instant::now() + DISCONNECTED_TIMEOUT);
                self.set(MediaState::Disconnected);
            }
            _ => {}
        }
    }

    fn up(&mut self) {
        (self.connected, self.ever, self.deadline) = (true, true, None);
        self.silence_at = Instant::now() + FRAME;
        self.set(MediaState::Connected);
    }

    fn set(&mut self, s: MediaState) {
        if self.state != s {
            self.state = s;
            self.say(MediaIn::State(s));
        }
    }
}

/// The type of a provider's event (and a turn's role), when it is one worth tracing. No text is read.
fn traced(data: &[u8]) -> Option<String> {
    let event: serde_json::Value = serde_json::from_slice(data).ok()?;
    let kind = event["type"].as_str().filter(|k| TRACED.contains(k))?;
    Some(match event["turn"]["role"].as_str() {
        Some(role) if !role.is_empty() => format!("{kind} {role}"),
        _ => kind.into(),
    })
}

/// Reads one socket into the peer's inbox until the peer is gone.
fn read(sock: UdpSocket, destination: SocketAddr, tx: Sender<In>, closed: Arc<AtomicBool>) -> std::io::Result<()> {
    sock.set_read_timeout(Some(READ_WAIT))?;
    let run = move || {
        let mut buf = vec![0u8; 2000];
        while !closed.load(Ordering::Relaxed) {
            if let Ok((n, source)) = sock.recv_from(&mut buf) {
                let d = Datagram { data: buf[..n].to_vec(), source, destination, at: Instant::now() };
                if tx.send(In::Net(d)).is_err() {
                    return;
                }
            }
        }
    };
    thread::Builder::new().name("gjetr-udp".into()).spawn(run).map(drop)
}

/// Local IPv4 addresses that can carry media: not loopback, not link-local.
fn local_ips() -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|i| i.ip())
        .filter(|ip| matches!(ip, IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified()))
        .collect();
    ips.dedup();
    ips
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_traced_event_types_and_a_turns_role() {
        assert_eq!(super::traced(br#"{"type":"turn.created","turn":{"role":"assistant"}}"#).as_deref(), Some("turn.created assistant"));
        assert_eq!(super::traced(br#"{"type":"session.started","text":"secret"}"#).as_deref(), Some("session.started"));
        assert_eq!(super::traced(br#"{"type":"response.audio.delta"}"#), None);
        assert_eq!(super::traced(b"not json"), None);
    }
}
