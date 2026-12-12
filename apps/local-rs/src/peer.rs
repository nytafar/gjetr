//! A WebRTC peer for one call, on `str0m` (sans-IO WebRTC) with Opus.
//!
//! Follows the media rules in design 02 (4.8, B3): the plan's data channels are created before
//! the offer, ICE gathering is complete before the offer leaves (host candidates on every local
//! IPv4 interface; no trickle), the mic sends nothing until media is connected, and nothing is
//! ever sent on a data channel.

use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::format::Codec;
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

use crate::audio::{self, Audio, SEND_FRAME, Source};
use crate::protocol::{MediaPlan, MediaState};

/// No `connected` this long after the answer: the peer has failed.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// `disconnected` this long: the peer has failed.
const DISCONNECTED_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq)]
pub enum PeerEvent {
    Offer(Result<String, String>),
    State(MediaState),
    AcceptFailed(String),
}

enum Command {
    Accept(String),
    Mute(bool),
    Hold(bool),
    Close,
}

/// Counters for `levels`: WebRTC-stats style energy and RTP payload bytes.
#[derive(Debug, Default, Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Levels {
    pub in_energy: f64,
    pub out_energy: f64,
    pub in_bytes: u64,
    pub out_bytes: u64,
    pub data_events: u64,
}

#[derive(Debug, Default)]
pub struct Shared {
    pub levels: Levels,
    /// The peer's connection state as `levels` reports it (`pc`), like RTCPeerConnection's.
    pub state: Option<&'static str>,
}

pub struct Peer {
    tx: mpsc::UnboundedSender<Command>,
}

impl Peer {
    /// Starts the peer: opens audio, binds sockets, builds the offer and reports it as
    /// `PeerEvent::Offer`, then runs until closed.
    pub fn start(plan: MediaPlan, source: Source, events: mpsc::UnboundedSender<PeerEvent>, shared: Arc<Mutex<Shared>>) -> Peer {
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let setup = setup(&plan, &source).await;
            match setup {
                Err(e) => {
                    let _ = events.send(PeerEvent::Offer(Err(format!("{e:#}"))));
                }
                Ok((run, sdp)) => {
                    shared.lock().unwrap().state = Some("new");
                    let _ = events.send(PeerEvent::Offer(Ok(sdp)));
                    run.run(rx, events, shared).await;
                }
            }
        });
        Peer { tx }
    }

    pub fn accept(&self, sdp: String) {
        let _ = self.tx.send(Command::Accept(sdp));
    }
    pub fn set_muted(&self, muted: bool) {
        let _ = self.tx.send(Command::Mute(muted));
    }
    /// On hold: the mic sends silence and nothing is played.
    pub fn set_held(&self, held: bool) {
        let _ = self.tx.send(Command::Hold(held));
    }
    pub fn close(&self) {
        let _ = self.tx.send(Command::Close);
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.tx.send(Command::Close);
    }
}

struct Running {
    rtc: Rtc,
    sockets: Vec<Arc<UdpSocket>>,
    pending: Option<SdpPendingOffer>,
    mid: Mid,
    audio: Audio,
    encoder: opus::Encoder,
    decoder: opus::Decoder,
}

async fn setup(plan: &MediaPlan, source: &Source) -> Result<(Running, String)> {
    // Audio first: a missing mic or permission fails the dial before anything is offered.
    let src = source.clone();
    let audio = tokio::task::spawn_blocking(move || audio::open(&src)).await??;

    let mut rtc = Rtc::builder().clear_codecs().enable_opus(true, false).build(Instant::now());
    let mut sockets = vec![];
    for ip in local_ips() {
        let Ok(sock) = UdpSocket::bind(SocketAddr::new(ip, 0)).await else { continue };
        let addr = sock.local_addr()?;
        let Ok(c) = Candidate::host(addr, "udp") else { continue };
        if rtc.add_local_candidate(c).is_some() {
            sockets.push(Arc::new(sock));
        }
    }
    if sockets.is_empty() {
        bail!("no network interface for media");
    }

    let mut change = rtc.sdp_api();
    let mid = change.add_media(MediaKind::Audio, Direction::SendRecv, None, None, None);
    for label in &plan.data_channels {
        change.add_channel(label.clone());
    }
    let (offer, pending) = change.apply().ok_or_else(|| anyhow!("nothing to offer"))?;
    let sdp = offer.to_sdp_string();
    if !sdp.contains("a=candidate:") {
        bail!("no ICE candidates gathered");
    }
    let encoder = opus::Encoder::new(audio::RATE, opus::Channels::Mono, opus::Application::Voip)?;
    let decoder = opus::Decoder::new(audio::RATE, opus::Channels::Mono)?;
    Ok((Running { rtc, sockets, pending: Some(pending), mid, audio, encoder, decoder }, sdp))
}

/// Local IPv4 addresses that can carry media (no loopback, no link-local).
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

struct Datagram {
    data: Vec<u8>,
    source: SocketAddr,
    destination: SocketAddr,
    at: Instant,
}

impl Running {
    async fn run(
        mut self,
        mut cmds: mpsc::UnboundedReceiver<Command>,
        events: mpsc::UnboundedSender<PeerEvent>,
        shared: Arc<Mutex<Shared>>,
    ) {
        let (net_tx, mut net_rx) = mpsc::channel::<Datagram>(256);
        let readers: Vec<_> = self
            .sockets
            .iter()
            .map(|s| {
                let (s, tx) = (s.clone(), net_tx.clone());
                tokio::spawn(async move {
                    let destination = match s.local_addr() {
                        Ok(a) => a,
                        Err(_) => return,
                    };
                    let mut buf = vec![0u8; 2000];
                    while let Ok((n, source)) = s.recv_from(&mut buf).await {
                        let d = Datagram { data: buf[..n].to_vec(), source, destination, at: Instant::now() };
                        if tx.send(d).await.is_err() {
                            return;
                        }
                    }
                })
            })
            .collect();

        let mut st = Loop {
            muted: false,
            held: false,
            connected: false,
            ever_connected: false,
            opus_pt: None,
            rtp_time: 0,
            deadline: None,
            events,
            shared,
        };
        let result = self.run_loop(&mut cmds, &mut net_rx, &mut st).await;
        for r in readers {
            r.abort();
        }
        self.rtc.disconnect();
        let end = match result {
            Ok(()) => MediaState::Closed,
            Err(e) => {
                eprintln!("media: {e:#}");
                MediaState::Failed
            }
        };
        st.set_state(end);
    }

    async fn run_loop(
        &mut self,
        cmds: &mut mpsc::UnboundedReceiver<Command>,
        net: &mut mpsc::Receiver<Datagram>,
        st: &mut Loop,
    ) -> Result<()> {
        loop {
            let timeout = self.drain(st).await?;
            if !self.rtc.is_alive() {
                // Closed from the far end: give the host's call.ended time to arrive first.
                if st.connected || st.deadline.is_none() {
                    st.connected = false;
                    st.set_state(MediaState::Disconnected);
                }
                let until = Instant::now() + DISCONNECTED_TIMEOUT;
                loop {
                    tokio::select! {
                        cmd = cmds.recv() => match cmd {
                            None | Some(Command::Close) => return Ok(()),
                            _ => {}
                        },
                        _ = tokio::time::sleep_until(until.into()) => bail!("peer connection closed by the far end"),
                    }
                }
            }
            let wake = st.deadline.map_or(timeout, |d| d.min(timeout));
            tokio::select! {
                cmd = cmds.recv() => match cmd {
                    None | Some(Command::Close) => return Ok(()),
                    Some(Command::Mute(m)) => st.muted = m,
                    Some(Command::Hold(h)) => st.held = h,
                    Some(Command::Accept(sdp)) => {
                        let applied = SdpAnswer::from_sdp_string(&sdp)
                            .map_err(|e| anyhow!("bad answer: {}", e.to_string().lines().next().unwrap_or("unparsable SDP")))
                            .and_then(|answer| {
                                let pending = self.pending.take().ok_or_else(|| anyhow!("answer already applied"))?;
                                self.rtc.sdp_api().accept_answer(pending, answer).map_err(|e| anyhow!("answer rejected: {e}"))
                            });
                        match applied {
                            Ok(()) => {
                                st.set_state(MediaState::Connecting);
                                st.deadline = Some(Instant::now() + CONNECT_TIMEOUT);
                            }
                            Err(e) => {
                                let _ = st.events.send(PeerEvent::AcceptFailed(format!("{e:#}")));
                                return Ok(());
                            }
                        }
                    }
                },
                Some(d) = net.recv() => {
                    if let Ok(r) = Receive::new(Protocol::Udp, d.source, d.destination, &d.data) {
                        self.rtc.handle_input(Input::Receive(d.at, r)).context("input")?;
                    }
                }
                Some(frame) = self.audio.mic.recv() => self.send_frame(frame, st)?,
                _ = tokio::time::sleep_until(wake.into()) => {
                    let now = Instant::now();
                    if st.deadline.is_some_and(|d| d <= now) {
                        bail!(if st.ever_connected { "media disconnected too long" } else { "media did not connect" });
                    }
                    self.rtc.handle_input(Input::Timeout(now)).context("timeout")?;
                }
            }
        }
    }

    fn send_frame(&mut self, frame: Vec<f32>, st: &mut Loop) -> Result<()> {
        // The mic stays shut until media is connected; muted sends silence, like a disabled track.
        if !st.connected {
            return Ok(());
        }
        let Some(pt) = st.opus_pt.or_else(|| self.opus_pt()) else { return Ok(()) };
        st.opus_pt = Some(pt);
        let pcm = if st.muted || st.held { vec![0.0; SEND_FRAME] } else { frame };
        let mut out = [0u8; 1500];
        let n = self.encoder.encode_float(&pcm, &mut out)?;
        let Some(writer) = self.rtc.writer(self.mid) else { return Ok(()) };
        writer.write(pt, Instant::now(), MediaTime::new(st.rtp_time, Frequency::FORTY_EIGHT_KHZ), out[..n].to_vec())?;
        st.rtp_time += SEND_FRAME as u64;
        let mut sh = st.shared.lock().unwrap();
        sh.levels.out_energy += audio::energy(&pcm);
        sh.levels.out_bytes += n as u64;
        Ok(())
    }

    fn opus_pt(&mut self) -> Option<Pt> {
        let writer = self.rtc.writer(self.mid)?;
        writer.payload_params().find(|p| p.spec().codec == Codec::Opus).map(|p| p.pt())
    }

    /// Drains `poll_output` until the next timeout (str0m's single-mutation rule).
    async fn drain(&mut self, st: &mut Loop) -> Result<Instant> {
        loop {
            match self.rtc.poll_output().context("poll")? {
                Output::Timeout(t) => return Ok(t),
                Output::Transmit(t) => {
                    if let Some(s) = self.sockets.iter().find(|s| s.local_addr().is_ok_and(|a| a == t.source)) {
                        let _ = s.send_to(&t.contents, t.destination).await;
                    }
                }
                Output::Event(e) => self.on_event(e, st),
            }
        }
    }

    fn on_event(&mut self, e: Event, st: &mut Loop) {
        match e {
            Event::Connected => {
                st.connected = true;
                st.ever_connected = true;
                st.deadline = None;
                st.set_state(MediaState::Connected);
            }
            Event::IceConnectionStateChange(IceConnectionState::Disconnected) if st.connected => {
                st.connected = false;
                st.deadline = Some(Instant::now() + DISCONNECTED_TIMEOUT);
                st.set_state(MediaState::Disconnected);
            }
            Event::IceConnectionStateChange(IceConnectionState::Connected | IceConnectionState::Completed)
                if st.ever_connected && !st.connected =>
            {
                st.connected = true;
                st.deadline = None;
                st.set_state(MediaState::Connected);
            }
            Event::MediaData(data) => {
                let mut pcm = vec![0.0f32; 5760];
                if let Ok(n) = self.decoder.decode_float(&data.data, &mut pcm, false) {
                    pcm.truncate(n);
                    let mut sh = st.shared.lock().unwrap();
                    sh.levels.in_energy += audio::energy(&pcm);
                    sh.levels.in_bytes += data.data.len() as u64;
                    drop(sh);
                    if !st.held {
                        let _ = self.audio.play.send(pcm);
                    }
                }
            }
            Event::ChannelData(_) => st.shared.lock().unwrap().levels.data_events += 1,
            // The remote end closed DTLS/SCTP. The host's call.ended usually follows; if not,
            // the disconnected timer fails the peer.
            Event::Closed if st.connected => {
                st.connected = false;
                st.deadline = Some(Instant::now() + DISCONNECTED_TIMEOUT);
                st.set_state(MediaState::Disconnected);
            }
            _ => {}
        }
    }
}

struct Loop {
    muted: bool,
    held: bool,
    connected: bool,
    ever_connected: bool,
    opus_pt: Option<Pt>,
    rtp_time: u64,
    /// Fail the peer at this instant (connect or disconnected timeout).
    deadline: Option<Instant>,
    events: mpsc::UnboundedSender<PeerEvent>,
    shared: Arc<Mutex<Shared>>,
}

impl Loop {
    fn set_state(&mut self, s: MediaState) {
        self.shared.lock().unwrap().state = Some(match s {
            MediaState::Connecting => "connecting",
            MediaState::Connected => "connected",
            MediaState::Disconnected => "disconnected",
            MediaState::Failed => "failed",
            MediaState::Closed => "closed",
        });
        let _ = self.events.send(PeerEvent::State(s));
    }
}
