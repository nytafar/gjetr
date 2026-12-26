//! The host's side of a call, without a voice service: it answers an offer, plays a tone, and measures what comes.
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use str0m::change::SdpOffer;
use str0m::channel::ChannelId;
use str0m::format::Codec;
use str0m::media::{Frequency, MediaTime, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event as RtcEvent, Input, Output, Rtc};

#[derive(Default, Debug)]
pub struct Heard {
    pub connected: bool,
    pub channels: Vec<String>,
    pub bytes: usize,
    /// Decoded loudness of what came from the client, last second.
    pub loud: Vec<f32>,
}

fn candidate_ip(sdp: &str) -> Option<std::net::IpAddr> {
    sdp.lines().find(|l| l.starts_with("a=candidate:"))?.split_whitespace().nth(4)?.parse().ok()
}

/// On a thread until `stop`: answers the offer, sends a tone and two provider events.
pub fn answerer(offer: &str, heard: Arc<Mutex<Heard>>, stop: Arc<AtomicBool>) -> String {
    let ip = candidate_ip(offer).expect("a candidate in the offer");
    let sock = UdpSocket::bind(SocketAddr::new(ip, 0)).unwrap();
    sock.set_read_timeout(Some(Duration::from_millis(5))).unwrap();
    let local = sock.local_addr().unwrap();
    let mut rtc = Rtc::builder().clear_codecs().enable_opus(true, false).build(Instant::now());
    rtc.add_local_candidate(Candidate::host(local, "udp").unwrap());
    let answer = rtc.sdp_api().accept_offer(SdpOffer::from_sdp_string(offer).unwrap()).unwrap().to_sdp_string();
    thread::spawn(move || {
        let mut enc = opus::Encoder::new(48_000, opus::Channels::Mono, opus::Application::Voip).unwrap();
        let mut dec = opus::Decoder::new(48_000, opus::Channels::Mono).unwrap();
        let (mut buf, mut next, mut rtp, mut phase) = (vec![0u8; 2000], Instant::now(), 0u64, 0f32);
        let (mut mid, mut channel): (Option<Mid>, Option<ChannelId>) = (None, None);
        let mut told = false;
        while !stop.load(Ordering::Relaxed) {
            let timeout = loop {
                match rtc.poll_output().unwrap() {
                    Output::Timeout(t) => break t,
                    Output::Transmit(t) => drop(sock.send_to(&t.contents, t.destination)),
                    Output::Event(RtcEvent::Connected) => heard.lock().unwrap().connected = true,
                    Output::Event(RtcEvent::MediaAdded(m)) => mid = Some(m.mid),
                    Output::Event(RtcEvent::ChannelOpen(id, label)) => {
                        channel = Some(id);
                        heard.lock().unwrap().channels.push(label);
                    }
                    Output::Event(RtcEvent::MediaData(d)) => {
                        let mut pcm = vec![0f32; 5760];
                        let n = dec.decode_float(&d.data, &mut pcm, false).unwrap_or(0);
                        let rms = (pcm[..n].iter().map(|s| s * s).sum::<f32>() / n.max(1) as f32).sqrt();
                        let mut h = heard.lock().unwrap();
                        h.bytes += d.data.len();
                        h.loud.push(rms);
                        let over = h.loud.len().saturating_sub(50);
                        h.loud.drain(..over);
                    }
                    Output::Event(_) => {}
                }
            };
            if let (Some(id), false) = (channel, told)
                && let Some(mut c) = rtc.channel(id)
            {
                told = true;
                let _ = c.write(false, br#"{"type":"response.audio_transcript.delta","delta":"not this"}"#);
                let _ = c.write(false, br#"{"type":"turn.created","turn":{"role":"assistant"}}"#);
            }
            if let Ok((n, source)) = sock.recv_from(&mut buf) {
                if let Ok(r) = Receive::new(Protocol::Udp, source, local, &buf[..n]) {
                    rtc.handle_input(Input::Receive(Instant::now(), r)).unwrap();
                }
                continue;
            }
            let now = Instant::now();
            if now >= next && heard.lock().unwrap().connected {
                next = now + Duration::from_millis(20);
                if let Some(w) = mid.and_then(|m| rtc.writer(m)) {
                    let pcm: Vec<f32> = (0..960)
                        .map(|_| {
                            phase += 440.0 * std::f32::consts::TAU / 48_000.0;
                            0.3 * phase.sin()
                        })
                        .collect();
                    let mut out = [0u8; 1500];
                    let n = enc.encode_float(&pcm, &mut out).unwrap();
                    let pt = w.payload_params().find(|p| p.spec().codec == Codec::Opus).map(|p| p.pt()).unwrap();
                    w.write(pt, now, MediaTime::new(rtp, Frequency::FORTY_EIGHT_KHZ), out[..n].to_vec()).unwrap();
                    rtp += 960;
                }
            }
            if now >= timeout {
                rtc.handle_input(Input::Timeout(now)).unwrap();
            }
        }
    });
    answer
}
