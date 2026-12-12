//! Media without the quota: the client's `Peer` (WAV mic) against a str0m answerer on this
//! machine. Proves the offer (data channel before the offer, full ICE gathering), ICE + DTLS,
//! Opus both ways and the `levels` counters. Needs a non-loopback IPv4 interface.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gjetr_live_local::audio::Source;
use gjetr_live_local::peer::{Peer, PeerEvent, Shared};
use gjetr_live_local::protocol::{MediaKind as PlanKind, MediaPlan, MediaState};
use str0m::change::SdpOffer;
use str0m::format::Codec;
use str0m::media::{Frequency, MediaTime};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, Input, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

#[derive(Default, Debug)]
struct Answerer {
    connected: bool,
    channels: Vec<String>,
    rx_bytes: usize,
}

fn candidate_ip(sdp: &str) -> Option<std::net::IpAddr> {
    let line = sdp.lines().find(|l| l.starts_with("a=candidate:"))?;
    line.split_whitespace().nth(4)?.parse().ok()
}

#[tokio::test(flavor = "multi_thread")]
async fn peer_connects_and_carries_opus_both_ways() {
    let wav = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../e2e/audio/hello.wav");
    let plan = MediaPlan { kind: PlanKind::Webrtc, data_channels: vec!["oai-events".into()] };
    let shared = Arc::new(Mutex::new(Shared::default()));
    let (tx, mut events) = mpsc::unbounded_channel();
    let peer = Peer::start(plan, Source::Wav(wav), tx, shared.clone());

    let offer = match tokio::time::timeout(Duration::from_secs(10), events.recv()).await.unwrap().unwrap() {
        PeerEvent::Offer(Ok(sdp)) => sdp,
        PeerEvent::Offer(Err(e)) if e.contains("no network interface") => {
            eprintln!("skipped: {e}");
            return;
        }
        other => panic!("expected an offer, got {other:?}"),
    };
    assert!(offer.contains("a=candidate:"), "full ICE gathering before the offer");
    assert!(offer.contains("m=application"), "the plan's data channel is in the offer");
    assert!(offer.to_lowercase().contains("opus/48000"));

    // The answering side: str0m on the same interface, sending a tone back.
    let ip = candidate_ip(&offer).expect("candidate ip");
    let sock = UdpSocket::bind(SocketAddr::new(ip, 0)).await.unwrap();
    let local = sock.local_addr().unwrap();
    let mut rtc = Rtc::builder().clear_codecs().enable_opus(true, false).build(Instant::now());
    rtc.add_local_candidate(Candidate::host(local, "udp").unwrap());
    let answer = rtc.sdp_api().accept_offer(SdpOffer::from_sdp_string(&offer).unwrap()).unwrap();
    peer.accept(answer.to_sdp_string());

    let state = Arc::new(Mutex::new(Answerer::default()));
    let st = state.clone();
    let answerer = tokio::spawn(async move {
        let mut enc = opus::Encoder::new(48_000, opus::Channels::Mono, opus::Application::Voip).unwrap();
        let mut buf = vec![0u8; 2000];
        let mut next_frame = Instant::now();
        let mut rtp = 0u64;
        let mut phase = 0f32;
        let mut mid = None;
        loop {
            let timeout = loop {
                match rtc.poll_output().unwrap() {
                    Output::Timeout(t) => break t,
                    Output::Transmit(t) => {
                        sock.send_to(&t.contents, t.destination).await.unwrap();
                    }
                    Output::Event(Event::Connected) => st.lock().unwrap().connected = true,
                    Output::Event(Event::MediaAdded(m)) => mid = Some(m.mid),
                    Output::Event(Event::ChannelOpen(_, label)) => st.lock().unwrap().channels.push(label),
                    Output::Event(Event::MediaData(d)) => st.lock().unwrap().rx_bytes += d.data.len(),
                    Output::Event(_) => {}
                }
            };
            let wake = timeout.min(next_frame);
            tokio::select! {
                r = sock.recv_from(&mut buf) => {
                    let (n, source) = r.unwrap();
                    if let Ok(recv) = Receive::new(Protocol::Udp, source, local, &buf[..n]) {
                        rtc.handle_input(Input::Receive(Instant::now(), recv)).unwrap();
                    }
                }
                _ = tokio::time::sleep_until(wake.into()) => {
                    let now = Instant::now();
                    if now >= next_frame {
                        next_frame = now + Duration::from_millis(20);
                        let connected = st.lock().unwrap().connected;
                        if let (true, Some(mid)) = (connected, mid) {
                            let pcm: Vec<f32> = (0..960).map(|_| { phase += 440.0 * std::f32::consts::TAU / 48_000.0; 0.3 * phase.sin() }).collect();
                            let mut out = [0u8; 1500];
                            let n = enc.encode_float(&pcm, &mut out).unwrap();
                            if let Some(w) = rtc.writer(mid) {
                                let pt = w.payload_params().find(|p| p.spec().codec == Codec::Opus).map(|p| p.pt()).unwrap();
                                w.write(pt, now, MediaTime::new(rtp, Frequency::FORTY_EIGHT_KHZ), out[..n].to_vec()).unwrap();
                                rtp += 960;
                            }
                            continue;
                        }
                    }
                    rtc.handle_input(Input::Timeout(now)).unwrap();
                }
            }
        }
    });

    let mut seen = vec![];
    let deadline = Instant::now() + Duration::from_secs(10);
    while !seen.contains(&MediaState::Connected) {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, events.recv()).await {
            Ok(Some(PeerEvent::State(s))) => seen.push(s),
            Ok(other) => panic!("unexpected {other:?}"),
            Err(_) => panic!("no connected within 10 s; states {seen:?}"),
        }
    }
    assert_eq!(seen, vec![MediaState::Connecting, MediaState::Connected]);

    tokio::time::sleep(Duration::from_millis(1500)).await;
    let levels = shared.lock().unwrap().levels;
    {
        let a = state.lock().unwrap();
        eprintln!("levels {levels:?}, answerer {a:?}");
        assert!(levels.in_bytes > 0 && levels.in_energy > 0.0, "remote audio received: {levels:?}");
        assert!(levels.out_bytes > 0 && levels.out_energy > 0.0, "mic sent: {levels:?}");
        assert!(a.rx_bytes > 0, "the answerer got our Opus");
        assert_eq!(a.channels, vec!["oai-events".to_owned()]);
    }

    peer.close();
    let closed = tokio::time::timeout(Duration::from_secs(5), events.recv()).await.unwrap();
    assert_eq!(closed, Some(PeerEvent::State(MediaState::Closed)));
    answerer.abort();
}
