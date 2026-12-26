//! A call without the quota or a microphone: the core's call and this crate's media, a WAV file as the
//! microphone, against a str0m answerer on this machine that plays a tone and sends provider events. Proves
//! the offer (the data channel before it, every candidate in it), ICE and DTLS, Opus both ways, traces, levels,
//! and that the microphone sends nothing but silence while muted. Needs a non-loopback IPv4 address.
mod answerer;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use answerer::{Heard, answerer};
use gjetr_call::{Event, Levels, Media, Sound};
use gjetr_core::call::{Call, CallOut, Media as Order, Stage};
use serde_json::{Value, json};

/// The shell's part: the core's call and the media, and what went to the host.
struct Shell {
    call: Call,
    media: Media,
    events: std::sync::mpsc::Receiver<()>,
    start: Instant,
    sent: Vec<(&'static str, Value)>,
    orders: Vec<Order>,
    traces: Vec<String>,
    levels: Vec<Levels>,
}

impl Shell {
    fn now(&self) -> u64 {
        1_000_000 + self.start.elapsed().as_millis() as u64
    }

    fn settle(&mut self) {
        for o in std::mem::take(&mut self.call.out) {
            if let CallOut::Media(m) = o {
                self.orders.push(m.clone());
                self.media.apply(m);
            }
        }
        for (t, b) in std::mem::take(&mut self.call.send) {
            if b.get("trace").is_some() {
                self.traces.push(b["trace"].as_str().unwrap().into());
            }
            self.sent.push((t, b));
        }
    }

    /// Runs events until `done` says so, or panics after `secs`.
    fn until(&mut self, secs: u64, what: &str, done: impl Fn(&Shell) -> bool) {
        let end = Instant::now() + Duration::from_secs(secs);
        while !done(self) {
            // Not only on events: the call has its own times (the retry after an offer without candidates).
            let wait = end.saturating_duration_since(Instant::now()).min(Duration::from_millis(100));
            match self.events.recv_timeout(wait) {
                Ok(()) | Err(RecvTimeoutError::Timeout) if Instant::now() < end => {}
                _ => panic!("{what}: not within {secs} s; sent {:?}", self.sent.iter().map(|s| s.0).collect::<Vec<_>>()),
            }
            while let Some(e) = self.media.poll() {
                let now = self.now();
                match e {
                    Event::Call(peer, m) => self.call.media(now, peer, m),
                    Event::Spoken => self.call.spoken(now),
                    Event::Levels(l) => self.levels.push(l),
                    Event::Devices(_) => {}
                }
            }
            let now = self.now();
            self.call.tick(now);
            self.settle();
        }
    }
}

#[test]
fn a_call_carries_opus_both_ways() {
    let wav = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../e2e/audio/hello.wav");
    let (wake, events) = channel();
    let wake = Mutex::new(wake);
    let media = Media::new(Sound::Wav(wav), move || {
        let _ = wake.lock().unwrap().send(());
    });
    let mut s =
        Shell { call: Call::new(1), media, events, start: Instant::now(), sent: vec![], orders: vec![], traces: vec![], levels: vec![] };
    let welcome = json!({
        "host": {"id": "h1", "name": "desktop", "version": "0"}, "mediaPlan": {"kind": "webrtc", "dataChannels": ["oai-events"]},
        "limits": {"linkGraceMs": 30_000}, "snapshot": {"lines": [], "calls": []}, "caps": ["calls", "park"],
    });
    let now = s.now();
    s.call.welcome(now, welcome.as_object().unwrap());
    s.call.dial(now, "cos");
    s.settle();

    s.until(10, "the offer", |s| !s.sent.is_empty() || s.call.view().call.is_none());
    if let Some(e) = s.call.view().error.filter(|e| e.message.contains("no network address")) {
        eprintln!("skipped: {}", e.message);
        return;
    }
    let (t, start) = s.sent.remove(0);
    assert_eq!(t, "call.start");
    let offer = start["media"]["sdp"].as_str().unwrap().to_owned();
    assert!(offer.contains("a=candidate:"), "every candidate in the offer");
    assert!(offer.contains("m=application"), "the plan's data channel is in the offer");
    assert!(offer.to_lowercase().contains("opus/48000"));

    let heard = Arc::new(Mutex::new(Heard::default()));
    let stop = Arc::new(AtomicBool::new(false));
    let answer = answerer(&offer, heard.clone(), stop.clone());
    let now = s.now();
    let id = start["callId"].clone();
    s.call.message(now, "call.accepted", json!({"callId": id, "media": {"kind": "webrtc", "sdp": answer}}).as_object().unwrap());
    s.settle();

    s.until(10, "connected", |s| s.call.view().call.is_some_and(|c| c.stage == Stage::Active));
    assert_eq!(s.sent.remove(0), ("call.state", json!({"callId": id, "media": "connected"})));
    assert!(s.orders.contains(&Order::Mic(true)));
    s.until(5, "the trace", |s| !s.traces.is_empty());
    s.until(5, "the tone and the voice", |s| {
        let h = heard.lock().unwrap();
        s.levels.iter().any(|l| l.output > 0.05) && h.loud.iter().any(|l| *l > 0.01)
    });
    {
        let h = heard.lock().unwrap();
        assert_eq!(h.channels, ["oai-events"]);
        assert!(h.bytes > 0);
    }
    assert_eq!(s.traces, ["turn.created assistant"], "only the traced types");
    assert!(s.levels.iter().any(|l| l.input > 0.0), "the WAV went out: {:?}", s.levels);

    // Muted, the host hears silence: packets on, voice off.
    let now = s.now();
    s.call.mute(now, true);
    s.settle();
    let before = heard.lock().unwrap().bytes;
    s.until(5, "silence", |_| {
        let h = heard.lock().unwrap();
        h.bytes > before + 2_000 && h.loud.iter().rev().take(10).all(|l| *l < 0.001)
    });
    s.levels.clear();
    s.until(2, "levels", |s| s.levels.len() >= 2);
    assert!(s.levels.iter().all(|l| l.input == 0.0), "{:?}", s.levels);

    // Back from hold the microphone opens again, as after mute.
    let voice = |what: &'static str, s: &mut Shell, heard: &Arc<Mutex<Heard>>| {
        heard.lock().unwrap().loud.clear();
        s.until(5, what, |_| heard.lock().unwrap().loud.iter().any(|l| *l > 0.01));
    };
    let now = s.now();
    s.call.mute(now, false);
    s.settle();
    voice("the voice after mute", &mut s, &heard);
    let now = s.now();
    s.call.hold(now, true);
    s.settle();
    heard.lock().unwrap().loud.clear();
    s.until(5, "silence on hold", |_| {
        let h = heard.lock().unwrap();
        h.loud.len() >= 20 && h.loud.iter().rev().take(10).all(|l| *l < 0.001)
    });
    let now = s.now();
    s.call.hold(now, false);
    s.settle();
    voice("the voice after hold", &mut s, &heard);

    // Parked, the one who talks (the WAV) brings the voice back, and is heard there.
    stop.store(true, Ordering::Relaxed);
    let now = s.now();
    s.call.listens(now, true);
    s.sent.clear();
    s.call.message(now, "call.parked", json!({"callId": id}).as_object().unwrap());
    s.settle();
    assert_eq!(s.orders.last(), Some(&Order::Listen(true)));
    s.until(15, "someone talks", |s| s.sent.iter().any(|(t, _)| *t == "call.resume"));
    let resume = s.sent.iter().find(|(t, _)| *t == "call.resume").unwrap().1.clone();
    assert_eq!(resume["why"], "speech");
    let heard = Arc::new(Mutex::new(Heard::default()));
    let stop = Arc::new(AtomicBool::new(false));
    let answer = answerer(resume["media"]["sdp"].as_str().unwrap(), heard.clone(), stop.clone());
    let now = s.now();
    s.call.message(now, "call.resumed", json!({"callId": id, "media": {"kind": "webrtc", "sdp": answer}}).as_object().unwrap());
    s.settle();
    s.until(10, "the voice is back", |s| s.call.view().call.is_some_and(|c| c.stage == Stage::Active));
    voice("what was said", &mut s, &heard);
    assert_eq!(s.orders.last(), Some(&Order::Listen(false)));

    let now = s.now();
    s.call.hang_up(now);
    s.settle();
    assert!(s.sent.iter().any(|(t, _)| *t == "call.end"));
    assert_eq!(s.orders.last(), Some(&Order::Close(gjetr_core::call::Peer(2))));
    stop.store(true, Ordering::Relaxed);
}
