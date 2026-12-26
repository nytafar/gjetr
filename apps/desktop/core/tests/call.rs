//! The call's rules: every client scenario, then what the scenarios do not reach (park, the media's orders).
//!
//! The scenarios speak of the link too. That is the core's (tests/core.rs), so a small link stands in for it
//! here: hello on each connection, 1 s, 2 s, 5 s … between tries, the lines, and `v` and `t` around bodies.
use std::collections::VecDeque;
use std::path::PathBuf;

use gjetr_core::Ms;
use gjetr_core::call::*;
use serde_json::{Map, Value, json};

const RETRY: [Ms; 4] = [1_000, 2_000, 5_000, 5_000];
const OFFER: &str = "v=0 fake-offer";

#[derive(PartialEq, Debug, Clone, Copy)]
enum LinkState {
    Down,
    Connecting,
    Up,
}

struct Run {
    call: Call,
    now: Ms,
    wake: Option<Ms>,
    /// Connects succeed.
    reachable: bool,
    link: LinkState,
    attempt: usize,
    retry: Option<Ms>,
    lines: Value,
    host: Value,
    /// What the host got, as v1.
    sent: VecDeque<Value>,
    media: Vec<Media>,
    newest: Option<Peer>,
    /// The fake peer answers its offer at once; off to hold it back.
    offers: bool,
}

impl Run {
    fn new() -> Run {
        let mut r = Run {
            call: Call::new(7),
            now: 1_000_000,
            wake: None,
            reachable: true,
            link: LinkState::Down,
            attempt: 0,
            retry: None,
            lines: json!([]),
            host: Value::Null,
            sent: VecDeque::new(),
            media: vec![],
            newest: None,
            offers: true,
        };
        r.connect();
        r
    }

    fn connect(&mut self) {
        if self.reachable {
            self.link = LinkState::Connecting;
            self.sent.push_back(json!({"v": 1, "t": "hello", "protocols": [1], "app": {"name": "test", "version": "0"}}));
        } else {
            self.lost();
        }
    }

    fn lost(&mut self) {
        self.link = LinkState::Down;
        self.retry = Some(self.now + RETRY[self.attempt.min(RETRY.len() - 1)]);
        self.attempt += 1;
    }

    /// Everything that follows at once: the fake peer's offer, the call's sends.
    fn settle(&mut self) {
        loop {
            let out = std::mem::take(&mut self.call.out);
            let sends = std::mem::take(&mut self.call.send);
            if out.is_empty() && sends.is_empty() {
                return;
            }
            for (t, mut body) in sends {
                body.as_object_mut().unwrap().insert("t".into(), t.into());
                body["v"] = 1.into();
                self.sent.push_back(body);
            }
            for o in out {
                let CallOut::Media(m) = o else { continue };
                if let Media::Offer { peer, .. } = &m {
                    self.newest = Some(*peer);
                    if self.offers {
                        self.call.media(self.now, *peer, MediaIn::Offer(Ok(OFFER.into())));
                    }
                }
                self.media.push(m);
            }
        }
    }

    fn advance(&mut self, ms: Ms) {
        let until = self.now + ms;
        loop {
            let next = [self.retry, self.wake].into_iter().flatten().filter(|at| *at <= until).min();
            let Some(at) = next else { break };
            self.now = at.max(self.now);
            if self.retry.is_some_and(|r| r <= self.now) {
                self.retry = None;
                self.connect();
            }
            self.tick();
        }
        self.now = until;
        self.tick();
    }

    fn tick(&mut self) {
        self.wake = self.call.tick(self.now);
        self.settle();
    }

    fn host_says(&mut self, m: &Value) {
        let mut b = m.as_object().unwrap().clone();
        let t = b.remove("t").unwrap();
        b.remove("v");
        match t.as_str().unwrap() {
            "welcome" => {
                self.link = LinkState::Up;
                self.attempt = 0;
                self.lines = b["snapshot"]["lines"].clone();
                self.host = b["host"].clone();
                self.call.welcome(self.now, &b);
            }
            "lines" => self.lines = b["lines"].clone(),
            t => drop(self.call.message(self.now, t, &b)),
        }
        self.settle();
    }

    fn down(&mut self) {
        self.reachable = false;
        self.lost();
        self.call.down(self.now);
        self.settle();
    }

    /// `ClientState` as the scenarios name it.
    fn state(&self) -> Value {
        let v = self.call.view();
        let call = v.call.map(|c| json!({"callId": c.id, "lineId": c.line, "phase": c.stage.name(), "muted": c.muted, "held": c.held}));
        let role = |you: bool| if you { "user" } else { "assistant" };
        let captions: Vec<_> =
            v.captions.iter().map(|k| json!({"lineId": k.line, "role": role(k.you), "text": k.text, "final": k.done})).collect();
        let attention: Vec<_> =
            v.attention.iter().map(|a| json!({"lineId": a.line, "text": a.text, "delegationId": a.delegation})).collect();
        let link = match self.link {
            LinkState::Down => "down",
            LinkState::Connecting => "connecting",
            LinkState::Up => "up",
        };
        json!({
            "link": link, "host": self.host, "lines": self.lines, "call": call, "captions": captions, "attention": attention,
            "lastError": v.error.map(|e| json!({"code": e.code, "message": e.message})),
        })
    }
}

/// `want` in `got`, as the scenarios' README says; `$callId` binds once, `$any` is anything.
fn matches(want: &Value, got: &Value, bound: &mut Option<String>, subset: bool) -> bool {
    match (want, got) {
        (Value::String(w), _) if w == "$any" => true,
        (Value::String(w), Value::String(g)) if w == "$callId" => bound.get_or_insert_with(|| g.clone()) == g,
        (Value::String(w), Value::String(g)) if w == "$offer" => g == OFFER,
        (Value::Object(w), Value::Object(g)) => {
            (subset || w.len() == g.len()) && w.iter().all(|(k, wv)| g.get(k).is_some_and(|gv| matches(wv, gv, bound, subset)))
        }
        (Value::Array(w), Value::Array(g)) => w.len() == g.len() && w.iter().zip(g).all(|(a, b)| matches(a, b, bound, subset)),
        _ => want == got,
    }
}

fn bind(v: &Value, bound: &Option<String>) -> Value {
    match v {
        Value::String(s) if s == "$callId" => bound.clone().expect("a call id before it is used").into(),
        Value::Object(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), bind(v, bound))).collect::<Map<_, _>>()),
        Value::Array(a) => a.iter().map(|v| bind(v, bound)).collect(),
        v => v.clone(),
    }
}

fn scenario(name: &str, text: &str) {
    let mut r = Run::new();
    let mut bound = None;
    for (n, line) in text.lines().filter(|l| !l.trim().is_empty()).enumerate() {
        let step: Value = serde_json::from_str(line).unwrap();
        let at = format!("{name}:{}", n + 1);
        if let Some(want) = step.get("out") {
            let got = r.sent.pop_front().unwrap_or_else(|| panic!("{at}: nothing was sent, wanted {want}"));
            assert!(matches(want, &got, &mut bound, false), "{at}: sent {got}, wanted {want}");
        } else if let Some(m) = step.get("in") {
            r.host_says(&bind(m, &bound));
        } else if let Some(want) = step.get("state") {
            let got = r.state();
            assert!(matches(want, &got, &mut bound, true), "{at}: state {got}, wanted {want}");
        } else if let Some(d) = step.get("do") {
            let now = r.now;
            let (what, arg) = d.as_object().unwrap().iter().next().unwrap();
            match (what.as_str(), arg) {
                ("dial", line) => drop(r.call.dial(now, line.as_str().unwrap())),
                ("hangUp", _) => r.call.hang_up(now),
                ("mute", on) => r.call.mute(now, on == true),
                ("hold", on) => r.call.hold(now, on == true),
                ("sendText", a) => drop(r.call.send_text(now, a["line"].as_str().unwrap(), a["text"].as_str().unwrap())),
                ("markHeard", a) => {
                    let ids: Vec<&str> = a["delegationIds"].as_array().unwrap().iter().map(|i| i.as_str().unwrap()).collect();
                    r.call.heard(a["line"].as_str().unwrap(), &ids);
                }
                ("media", s) => {
                    let s = match s.as_str().unwrap() {
                        "connecting" => MediaState::Connecting,
                        "connected" => MediaState::Connected,
                        "disconnected" => MediaState::Disconnected,
                        "failed" => MediaState::Failed,
                        _ => MediaState::Closed,
                    };
                    r.call.media(now, r.newest.unwrap(), MediaIn::State(s));
                }
                ("link", s) if s == "down" => r.down(),
                ("link", _) => r.reachable = true,
                ("advance", ms) => r.advance(ms.as_u64().unwrap()),
                (other, _) => panic!("{at}: no step {other}"),
            }
            r.settle();
        } else {
            panic!("{at}: what step is this?");
        }
    }
    assert!(r.sent.is_empty(), "{name}: sent and not expected: {:?}", r.sent);
}

#[test]
fn every_client_scenario() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/client-scenarios");
    let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
    names.retain(|n| n.ends_with(".jsonl"));
    names.sort();
    assert_eq!(names.len(), 15, "{names:?}");
    for name in names {
        scenario(&name, &std::fs::read_to_string(dir.join(&name)).unwrap());
    }
}

// ---------- beyond the scenarios ----------

fn welcome(calls: Value) -> Map<String, Value> {
    let w = json!({
        "host": {"id": "h1", "name": "desktop", "version": "0"}, "mediaPlan": {"kind": "webrtc", "dataChannels": ["oai-events"]},
        "limits": {"linkGraceMs": 10_000}, "snapshot": {"lines": [], "calls": calls}, "caps": ["calls", "park"],
    });
    w.as_object().unwrap().clone()
}

fn body(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

/// A call through to active, with the media's orders kept apart.
fn active() -> (Run, String, Peer) {
    let mut r = Run::new();
    r.call.welcome(r.now, &welcome(json!([])));
    r.link = LinkState::Up;
    r.sent.clear();
    r.call.dial(r.now, "cos");
    r.settle();
    let start = r.sent.pop_front().unwrap();
    assert_eq!(start["t"], "call.start");
    let id = start["callId"].as_str().unwrap().to_owned();
    r.call.message(r.now, "call.accepted", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "v=0 answer"}})));
    let peer = r.newest.unwrap();
    r.call.media(r.now, peer, MediaIn::State(MediaState::Connected));
    r.settle();
    r.sent.clear();
    (r, id, peer)
}

fn orders(r: &mut Run) -> Vec<Media> {
    std::mem::take(&mut r.media)
}

#[test]
fn the_media_is_told_what_to_do() {
    let mut r = Run::new();
    r.call.welcome(r.now, &welcome(json!([])));
    r.call.dial(r.now, "cos");
    r.settle();
    let peer = r.newest.unwrap();
    assert_eq!(orders(&mut r), [Media::Offer { peer, channels: vec!["oai-events".into()] }, Media::Playback(true)]);
    let id = r.call.view().call.unwrap().id.clone();
    r.call.message(r.now, "call.accepted", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "v=0 answer"}})));
    r.settle();
    assert_eq!(orders(&mut r), [Media::Answer { peer, sdp: "v=0 answer".into() }]);
    r.call.media(r.now, peer, MediaIn::State(MediaState::Connected));
    r.settle();
    assert_eq!(orders(&mut r), [Media::Mic(true)], "the microphone opens once the sound is connected");
    r.call.mute(r.now, true);
    r.settle();
    assert_eq!(orders(&mut r), [Media::Mic(false)]);
    r.call.hold(r.now, true);
    r.settle();
    assert_eq!(orders(&mut r), [Media::Playback(false), Media::Music(true)], "hold pauses playback too");
    r.call.mute(r.now, false);
    r.settle();
    assert_eq!(orders(&mut r), [], "on hold the microphone stays shut whatever mute says");
    r.call.hold(r.now, false);
    r.settle();
    assert_eq!(orders(&mut r), [Media::Mic(true), Media::Playback(true), Media::Music(false)]);
    r.call.hang_up(r.now);
    r.settle();
    assert_eq!(orders(&mut r), [Media::Close(peer)]);
}

#[test]
fn park_wake_and_resume() {
    let (mut r, id, peer) = active();
    orders(&mut r);
    r.call.message(r.now, "call.parked", &body(json!({"callId": id})));
    r.settle();
    assert_eq!(r.call.view().call.unwrap().stage, Stage::Parked);
    assert_eq!(r.call.view().phase, Phase::Parked);
    assert_eq!(orders(&mut r), [Media::Close(peer), Media::Tone { up: false }, Media::Music(true)]);
    assert!(r.sent.is_empty(), "the peer goes without a word to the host");
    // The old peer's last words are not the call's.
    r.call.media(r.now, peer, MediaIn::State(MediaState::Closed));
    r.settle();
    assert!(r.sent.is_empty() && r.call.view().call.is_some());

    r.call.message(r.now, "call.wake", &body(json!({"callId": id})));
    r.settle();
    let fresh = r.newest.unwrap();
    assert_ne!(fresh, peer);
    let resume = r.sent.pop_front().unwrap();
    assert_eq!(resume, json!({"v": 1, "t": "call.resume", "callId": id, "media": {"kind": "webrtc", "sdp": OFFER}, "why": "wake"}));
    assert_eq!(r.call.view().call.unwrap().stage, Stage::Resuming);
    assert_eq!(
        orders(&mut r),
        [Media::Offer { peer: fresh, channels: vec!["oai-events".into()] }, Media::Playback(true), Media::Music(false)]
    );
    r.call.message(r.now, "call.resumed", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "v=0 again"}})));
    r.call.message(r.now, "call.resumed", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "v=0 again"}})));
    r.settle();
    assert_eq!(orders(&mut r), [Media::Answer { peer: fresh, sdp: "v=0 again".into() }], "a repeat is ignored");
    r.call.media(r.now, fresh, MediaIn::State(MediaState::Connected));
    r.settle();
    assert_eq!(r.call.view().call.unwrap().stage, Stage::Active);
    assert_eq!(orders(&mut r), [Media::Tone { up: true }, Media::Mic(true)]);
}

#[test]
fn resume_waits_for_hold_and_a_failed_one_parks_again() {
    let (mut r, id, _) = active();
    r.call.message(r.now, "call.parked", &body(json!({"callId": id})));
    r.call.hold(r.now, true);
    r.settle();
    r.sent.clear();
    assert!(!r.call.resume(r.now, Why::Tap), "not while held");
    r.call.hold(r.now, false);
    r.settle();
    r.sent.clear();
    r.offers = false;
    assert!(r.call.resume(r.now, Why::Tap));
    r.settle();
    let peer = r.newest.unwrap();
    r.call.media(r.now, peer, MediaIn::Offer(Err(NoOffer::Failed("no microphone".into()))));
    r.settle();
    let v = r.call.view();
    assert_eq!(v.call.unwrap().stage, Stage::Parked);
    assert_eq!(v.error.unwrap().code, "resume-failed");
    assert_eq!(v.error.unwrap().sentence(), "Could not bring the voice back: no microphone.");
    assert!(r.sent.is_empty());
    r.call.hang_up(r.now);
    assert_eq!(r.call.view().error, None, "a failed resume is not why the call ended");
}

#[test]
fn an_offer_without_candidates_is_tried_once_more() {
    let mut r = Run::new();
    r.offers = false;
    r.call.welcome(r.now, &welcome(json!([])));
    r.call.dial(r.now, "cos");
    r.tick();
    let first = r.newest.unwrap();
    r.call.media(r.now, first, MediaIn::Offer(Err(NoOffer::NoCandidates)));
    r.settle();
    assert_eq!(r.wake, Some(r.now + 25_000));
    r.tick();
    assert_eq!(r.wake, Some(r.now + 500));
    r.advance(500);
    let second = r.newest.unwrap();
    assert_ne!(first, second);
    r.call.media(r.now, second, MediaIn::Offer(Err(NoOffer::NoCandidates)));
    r.settle();
    let v = r.call.view();
    assert!(v.call.is_none());
    assert_eq!(v.error.unwrap().code, "bad-media");
    assert_eq!(r.sent.len(), 1, "only the hello: no call.start");
}

#[test]
fn an_offer_that_never_comes_ends_the_call() {
    let mut r = Run::new();
    r.offers = false;
    r.call.welcome(r.now, &welcome(json!([])));
    r.call.dial(r.now, "cos");
    r.tick();
    r.advance(25_000);
    assert_eq!(r.call.view().error.unwrap().message, "timed out preparing the media offer");
}

#[test]
fn the_link_going_while_the_offer_is_made_ends_the_start() {
    let mut r = Run::new();
    r.offers = false;
    r.call.welcome(r.now, &welcome(json!([])));
    r.call.dial(r.now, "cos");
    r.settle();
    r.down();
    let v = r.call.view();
    assert!(v.call.is_none());
    assert_eq!(v.error.unwrap().sentence(), "The host went away while the call was being set up.");
}

#[test]
fn the_grace_is_the_welcomes() {
    let (mut r, _, _) = active();
    r.down();
    r.advance(9_999);
    assert!(r.call.view().call.is_some());
    r.advance(1);
    assert_eq!(r.call.view().error.unwrap().code, "link-lost");
}

#[test]
fn an_answer_that_cannot_be_taken() {
    let (mut r, id, peer) = active();
    r.call.media(r.now, peer, MediaIn::Refused("bad answer".into()));
    r.settle();
    assert_eq!(r.sent.pop_front().unwrap(), json!({"v": 1, "t": "call.state", "callId": id, "media": "failed"}));
    assert_eq!(r.call.view().error.unwrap().sentence(), "The call's sound could not be set up: bad answer.");
}

#[test]
fn traces_go_to_the_host_cut_short() {
    let (mut r, id, peer) = active();
    r.call.media(r.now, peer, MediaIn::Trace("turn.created assistant".into()));
    r.call.media(r.now, peer, MediaIn::Trace("x".repeat(100)));
    r.settle();
    assert_eq!(r.sent.pop_front().unwrap(), json!({"v": 1, "t": "call.state", "callId": id, "trace": "turn.created assistant"}));
    assert_eq!(r.sent.pop_front().unwrap()["trace"].as_str().unwrap().len(), 64);
}

#[test]
fn a_device_in_trouble_is_said_and_the_call_goes_on() {
    let (mut r, _, peer) = active();
    r.call.media(r.now, peer, MediaIn::Trouble("The microphone went away.".into()));
    let v = r.call.view();
    assert!(v.call.is_some());
    assert_eq!(v.error.unwrap().sentence(), "The microphone went away.");
}

#[test]
fn music_while_the_agent_works_waits_for_quiet() {
    let (mut r, id, _) = active();
    let ev = |e: Value| body(json!({"at": "", "lineId": "cos", "callId": id, "event": e}));
    r.call.message(r.now, "event", &ev(json!({"type": "transcript", "role": "user", "text": "Count the files", "final": true})));
    r.call.message(r.now, "event", &ev(json!({"type": "delegation", "delegationId": "d1", "state": "working"})));
    r.tick();
    assert_eq!(r.media.iter().filter(|m| matches!(m, Media::Music(_))).count(), 0);
    assert_eq!(r.wake, Some(r.now + 4_000));
    r.advance(4_000);
    assert_eq!(orders(&mut r).last(), Some(&Media::Music(true)));
    r.call.message(r.now, "event", &ev(json!({"type": "delegation", "delegationId": "d1", "state": "done"})));
    r.settle();
    assert_eq!(orders(&mut r), [Media::Music(false)]);
    // The host can say no for this call.
    r.call.message(r.now, "call.accepted", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "x"}})));
    r.settle();
    assert_eq!(orders(&mut r), [], "a late accepted changes nothing");
}

#[test]
fn the_panels_voice() {
    let (mut r, id, _) = active();
    assert_eq!(
        r.call.voice(r.now + 192_000, Some("echo")),
        json!({"lineId": "cos", "state": "listening", "time": "3:12", "elsewhere": true, "caption": null})
    );
    let ev = |e: Value| body(json!({"at": "", "lineId": "cos", "callId": id, "event": e}));
    r.call.message(r.now, "event", &ev(json!({"type": "transcript", "role": "assistant", "text": "Sent.", "final": false})));
    let v = r.call.voice(r.now + 3_600_000, Some("cos"));
    assert_eq!(
        v,
        json!({"lineId": "cos", "state": "speaking", "time": "1:00:00", "elsewhere": false, "caption": {"you": false, "text": "Sent."}})
    );
    r.call.mute(r.now, true);
    assert_eq!(r.call.voice(r.now, None)["state"], "muted");
    r.call.message(r.now, "call.parked", &body(json!({"callId": id})));
    assert_eq!(r.call.voice(r.now, None)["time"], Value::Null, "the time says nothing while parked");
    r.call.hang_up(r.now);
    assert_eq!(r.call.voice(r.now, None), Value::Null);
    assert_eq!(r.call.view().phase, Phase::Ended);
}

#[test]
fn the_view_is_said_to_change_only_when_it_does() {
    let (mut r, _, _) = active();
    r.call.out.clear();
    r.call.tick(r.now + 1);
    assert!(r.call.out.is_empty());
    r.call.mute(r.now, true);
    assert_eq!(r.call.out, [CallOut::Media(Media::Mic(false)), CallOut::View]);
}

#[test]
fn dialling_without_a_host() {
    let mut r = Run::new();
    assert!(!r.call.dial(r.now, "cos"));
    assert_eq!(r.call.view().error.unwrap().sentence(), "The host is not connected.");
}

#[test]
fn call_ids_differ_between_apps() {
    let mut a = Call::new(1);
    let mut b = Call::new(2);
    for c in [&mut a, &mut b] {
        c.welcome(5, &welcome(json!([])));
        c.dial(5, "cos");
    }
    assert_ne!(a.view().call.unwrap().id, b.view().call.unwrap().id);
}

fn parked() -> (Run, String) {
    let (mut r, id, _) = active();
    r.call.listens(r.now, true);
    r.call.message(r.now, "call.parked", &body(json!({"callId": id})));
    r.settle();
    r.sent.clear();
    (r, id)
}

#[test]
fn someone_who_talks_wakes_a_parked_call() {
    let (mut r, id) = parked();
    assert!(orders(&mut r).ends_with(&[Media::Tone { up: false }, Media::Music(true), Media::Listen(true)]));
    r.call.spoken(r.now);
    r.settle();
    assert_eq!(r.sent.pop_front().unwrap()["why"], "speech");
    let peer = r.newest.unwrap();
    assert!(!orders(&mut r).contains(&Media::Listen(false)), "it goes on listening until the peer does");
    r.call.message(r.now, "call.resumed", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "x"}})));
    r.call.media(r.now, peer, MediaIn::State(MediaState::Connected));
    r.settle();
    let after = orders(&mut r);
    let at = |m: &Media| after.iter().position(|x| x == m);
    assert!(at(&Media::Mic(true)).unwrap() < at(&Media::Listen(false)).unwrap(), "the peer's microphone takes what was heard: {after:?}");
    assert_eq!(at(&Media::Tone { up: true }), None, "no tone over someone who talks");
}

#[test]
fn a_tap_wakes_with_a_tone_and_shuts_the_listening() {
    let (mut r, id) = parked();
    assert!(orders(&mut r).contains(&Media::Tone { up: false }));
    r.call.resume(r.now, Why::Tap);
    r.settle();
    assert!(orders(&mut r).contains(&Media::Listen(false)));
    let peer = r.newest.unwrap();
    r.call.message(r.now, "call.resumed", &body(json!({"callId": id, "media": {"kind": "webrtc", "sdp": "x"}})));
    r.call.media(r.now, peer, MediaIn::State(MediaState::Connected));
    r.settle();
    assert!(orders(&mut r).contains(&Media::Tone { up: true }));
}

#[test]
fn it_listens_only_when_it_may() {
    let listens =
        |r: &mut Run| orders(r).into_iter().filter_map(|m| if let Media::Listen(on) = m { Some(on) } else { None }).collect::<Vec<_>>();
    let (mut r, _) = parked();
    assert_eq!(listens(&mut r), [true]);
    r.call.mute(r.now, true);
    r.settle();
    assert_eq!(listens(&mut r), [false]);
    r.call.spoken(r.now);
    r.settle();
    assert_eq!(r.call.view().call.unwrap().stage, Stage::Parked, "muted: what it heard before does not count");
    r.call.mute(r.now, false);
    r.call.hold(r.now, true);
    r.settle();
    assert_eq!(listens(&mut r), [true, false]);
    r.call.hold(r.now, false);
    // The link goes: there is no one to bring the voice back from.
    r.call.down(r.now);
    r.settle();
    assert_eq!(listens(&mut r), [true, false]);
    r.call.hang_up(r.now);
    r.settle();
    assert!(listens(&mut r).is_empty());

    let (mut r, _) = parked();
    r.call.listens(r.now, false);
    r.settle();
    assert_eq!(listens(&mut r), [true, false], "the setting");
    let (mut r, _) = parked();
    r.call.hang_up(r.now);
    r.settle();
    assert_eq!(listens(&mut r), [true, false], "a call that ended leaves no microphone open");
}

#[test]
fn muted_while_the_voice_comes_back_nothing_said_is_kept() {
    let (mut r, _) = parked();
    r.call.spoken(r.now);
    r.settle();
    orders(&mut r);
    r.call.mute(r.now, true);
    r.settle();
    assert!(orders(&mut r).contains(&Media::Listen(false)));
}

#[test]
fn it_listens_afresh_when_the_voice_did_not_come_back() {
    let (mut r, _) = parked();
    r.offers = false;
    orders(&mut r);
    r.call.spoken(r.now);
    r.settle();
    r.call.media(r.now, r.newest.unwrap(), MediaIn::Offer(Err(NoOffer::Failed("no network".into()))));
    r.settle();
    assert_eq!(r.call.view().call.unwrap().stage, Stage::Parked);
    assert!(orders(&mut r).contains(&Media::Listen(true)));
}
