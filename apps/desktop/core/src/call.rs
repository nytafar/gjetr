//! A call with a line of the host (design 02, 4.8; park is design 06), after CallClient.kt, held to
//! fixtures/client-scenarios.
//!
//! The link is someone else's: this part is told of each welcome, each message and the link going, and keeps
//! the call through a short loss. The sound is someone else's too: it says what the media is to do
//! ([`Media`]) and is told what it did ([`MediaIn`]), each about one [`Peer`], so a peer let go (parked,
//! hung up, a failed offer) cannot speak for the call. What goes to the host is v1's bodies without `v` and
//! `t`, as protocol 3 carries them.
use std::collections::BTreeSet;

use serde_json::{Map, Value, json};

use crate::Ms;

const GRACE: Ms = 30_000;
const MAX_CAPTIONS: usize = 20;
const MAX_ATTENTION: usize = 20;
/// The host may take this long to answer an offer: it has a voice service to wake.
const ANSWER_WAIT: Ms = 45_000;
/// Gathering may take this long (Android waits as long).
const OFFER_WAIT: Ms = 25_000;
const EMPTY_RETRY: Ms = 500;
/// While the agent works, the music waits this long after the last words.
const WORK_QUIET: Ms = 4_000;
const MAX_SDP: usize = 64 * 1024;
const MAX_TRACE: usize = 64;
const OFFER_LINK_LOST: &str = "lost the host while preparing the call";
const RESUME_FAILED: &str = "resume-failed";

/// One media peer: one per offer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Peer(pub u32);

/// Where the call is, as the host's protocol has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// The offer is being made, or is with the host.
    Starting,
    Connecting,
    Active,
    /// The host stopped the voice while work runs; the call goes on without a peer.
    Parked,
    /// A fresh offer is on its way back to the host.
    Resuming,
}

impl Stage {
    pub fn name(self) -> &'static str {
        match self {
            Stage::Starting => "starting",
            Stage::Connecting => "connecting",
            Stage::Active => "active",
            Stage::Parked => "parked",
            Stage::Resuming => "resuming",
        }
    }
}

/// What a voice strip says (bridge.ts `VoiceState`, and `ended`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Ringing,
    Listening,
    Speaking,
    Muted,
    Hold,
    Parked,
    Ended,
}

impl Phase {
    pub fn name(self) -> &'static str {
        match self {
            Phase::Ringing => "ringing",
            Phase::Listening => "listening",
            Phase::Speaking => "speaking",
            Phase::Muted => "muted",
            Phase::Hold => "hold",
            Phase::Parked => "parked",
            Phase::Ended => "ended",
        }
    }
}

/// What brings a parked call's voice back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// Someone started to talk.
    Speech,
    Tap,
    /// The host has something to say (`call.wake`).
    Wake,
}

impl Why {
    fn name(self) -> &'static str {
        match self {
            Why::Speech => "speech",
            Why::Tap => "tap",
            Why::Wake => "wake",
        }
    }
}

/// A peer connection's state, as `call.state{media}` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaState {
    Connecting,
    Connected,
    Disconnected,
    Failed,
    Closed,
}

impl MediaState {
    pub fn name(self) -> &'static str {
        match self {
            MediaState::Connecting => "connecting",
            MediaState::Connected => "connected",
            MediaState::Disconnected => "disconnected",
            MediaState::Failed => "failed",
            MediaState::Closed => "closed",
        }
    }
}

/// What the media is to do, in order. There is one peer at a time; the microphone and playback are the
/// current peer's, and a new peer starts with both off.
#[derive(Debug, Clone, PartialEq)]
pub enum Media {
    /// A new peer: Opus at 48 kHz and these data channels (ordered) made before the offer, then one offer
    /// with all its candidates. Answer with [`MediaIn::Offer`].
    Offer {
        peer: Peer,
        channels: Vec<String>,
    },
    Answer {
        peer: Peer,
        sdp: String,
    },
    /// Let it go; nothing more is heard from it.
    Close(Peer),
    Mic(bool),
    Playback(bool),
    /// Whether waiting music may play: on hold, parked, or while the agent works and nobody speaks.
    Music(bool),
    /// The microphone while there is no peer: on, or on again from nothing, it waits for someone to talk and says
    /// so once ([`Call::spoken`]). What was said from then on belongs to the peer whose microphone opens next, before
    /// this goes off. Off, it is shut and what it held is gone.
    Listen(bool),
    /// A short tone: up when the voice listens again, down when it goes.
    Tone {
        up: bool,
    },
}

/// Why there is no offer.
#[derive(Debug, Clone, PartialEq)]
pub enum NoOffer {
    /// Gathering found no address. Tried once more, as Android does.
    NoCandidates,
    /// A sentence.
    Failed(String),
}

/// What happened at a peer.
#[derive(Debug, Clone, PartialEq)]
pub enum MediaIn {
    Offer(Result<String, NoOffer>),
    /// The host's answer could not be taken: a sentence.
    Refused(String),
    State(MediaState),
    /// An event type from the data channel (`turn.created assistant`), for the host's journal.
    Trace(String),
    /// A device that went away or could not be opened: a sentence. The call goes on.
    Trouble(String),
}

#[derive(Debug, PartialEq)]
pub enum CallOut {
    Media(Media),
    /// [`Call::view`] is not what it was.
    View,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Caption {
    pub line: String,
    /// The reader said it; else the line did.
    pub you: bool,
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Attention {
    pub line: String,
    pub text: String,
    pub delegation: Option<String>,
}

/// The last thing that went wrong: `code` and `message` as the host or the rules name them.
#[derive(Debug, Clone, PartialEq)]
pub struct Problem {
    pub code: String,
    pub message: String,
}

impl Problem {
    fn new(code: &str, message: &str) -> Problem {
        Problem { code: code.into(), message: message.into() }
    }

    /// For a person to read.
    pub fn sentence(&self) -> String {
        let fixed = match self.code.as_str() {
            "link-lost" if self.message == OFFER_LINK_LOST => "The host went away while the call was being set up.",
            "link-lost" => "The call ended: the host was out of reach for too long.",
            "call-gone" => "The call ended while the host was out of reach.",
            "media-failed" => "The call's sound connection failed.",
            "taken-over" => "The call went over to another device.",
            "provider-closed" => "The voice service closed the call.",
            "not-connected" => "The host is not connected.",
            _ => "",
        };
        if !fixed.is_empty() {
            return fixed.into();
        }
        let text = if self.message.is_empty() { self.code.replace('-', " ") } else { self.message.clone() };
        let text = if self.code == "bad-media" { format!("The call's sound could not be set up: {text}") } else { text };
        let mut chars = text.chars();
        let mut s: String = chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default();
        if !s.ends_with(['.', '!', '?']) {
            s.push('.');
        }
        s
    }
}

/// The call there is.
#[derive(Debug, Clone)]
pub struct Current {
    pub id: String,
    pub line: String,
    pub stage: Stage,
    pub muted: bool,
    pub held: bool,
    /// When the sound first connected; the call's time counts from it.
    pub since: Option<Ms>,
    /// The host's say on waiting music while the agent works; none: the reader's setting.
    pub work_music: Option<bool>,
    /// Handoffs on the line not answered yet.
    working: BTreeSet<String>,
    spoke: Option<Ms>,
    peer: Option<Peer>,
    /// The peer's last state, as reported; a new peer counts as connecting.
    state: MediaState,
    offer: Option<Offering>,
    /// The offer is with the host, which is to answer by then.
    answer_by: Option<Ms>,
    /// What brought the voice back, until it is there.
    back: Option<Why>,
}

#[derive(Debug, Clone)]
struct Offering {
    why: Option<Why>,
    until: Ms,
    retried: bool,
    /// A new peer is due then (no candidates the first time).
    again: Option<Ms>,
}

/// What the call view draws.
pub struct View<'a> {
    pub call: Option<&'a Current>,
    pub phase: Phase,
    pub captions: &'a [Caption],
    pub attention: &'a [Attention],
    pub error: Option<&'a Problem>,
}

#[derive(Default, PartialEq, Clone, Copy)]
struct Told {
    mic: bool,
    playback: bool,
    music: bool,
    listen: bool,
}

pub struct Call {
    seed: u64,
    count: u64,
    peers: u32,
    up: bool,
    grace: Ms,
    lost: Option<Ms>,
    channels: Option<Vec<String>>,
    call: Option<Current>,
    captions: Vec<Caption>,
    attention: Vec<Attention>,
    error: Option<Problem>,
    music: (bool, bool),
    /// Whether talking wakes a parked call.
    listens: bool,
    told: Told,
    /// What the view was when it was last said to have changed.
    drawn: String,
    /// To the host: type and body.
    pub send: Vec<(&'static str, Value)>,
    pub out: Vec<CallOut>,
}

impl Call {
    /// `seed` makes the call ids this app's: the host remembers ended ones, and answers a used one with
    /// `call.ended`.
    pub fn new(seed: u64) -> Call {
        Call {
            seed,
            count: 0,
            peers: 0,
            up: false,
            grace: GRACE,
            lost: None,
            channels: None,
            call: None,
            captions: vec![],
            attention: vec![],
            error: None,
            music: (true, true),
            listens: false,
            told: Told::default(),
            drawn: String::new(),
            send: vec![],
            out: vec![],
        }
    }

    pub fn view(&self) -> View<'_> {
        View {
            call: self.call.as_ref(),
            phase: self.phase(),
            captions: &self.captions,
            attention: &self.attention,
            error: self.error.as_ref(),
        }
    }

    fn phase(&self) -> Phase {
        let Some(c) = &self.call else { return Phase::Ended };
        let speaking = self.captions.iter().rev().find(|k| k.line == c.line).is_some_and(|k| !k.you && !k.done);
        match c.stage {
            Stage::Starting | Stage::Connecting => Phase::Ringing,
            _ if c.held => Phase::Hold,
            Stage::Parked | Stage::Resuming => Phase::Parked,
            _ if c.muted => Phase::Muted,
            _ if speaking => Phase::Speaking,
            _ => Phase::Listening,
        }
    }

    /// The panels' `voice` (bridge.ts `PanelVoice`), or null. `middle`: the line the middle shows, if one.
    pub fn voice(&self, now: Ms, middle: Option<&str>) -> Value {
        let Some(c) = &self.call else { return Value::Null };
        let phase = self.phase();
        let time = c.since.filter(|_| !matches!(phase, Phase::Ringing | Phase::Parked)).map(|at| {
            let s = now.saturating_sub(at) / 1000;
            if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) }
        });
        let caption = self.captions.iter().rev().find(|k| k.line == c.line).map(|k| json!({"you": k.you, "text": k.text}));
        json!({"lineId": c.line, "state": phase.name(), "time": time, "elsewhere": middle != Some(c.line.as_str()), "caption": caption})
    }

    /// The reader's waiting music: at all, and also while the agent works (when the host does not say).
    pub fn music(&mut self, now: Ms, on: bool, while_working: bool) {
        self.music = (on, while_working);
        self.settle(now);
    }

    /// Whether someone who starts to talk brings a parked call's voice back. It takes an open microphone.
    pub fn listens(&mut self, now: Ms, on: bool) {
        self.listens = on;
        self.settle(now);
    }

    // ---------- the link ----------

    /// The link is up: the welcome's body.
    pub fn welcome(&mut self, now: Ms, b: &Map<String, Value>) {
        self.up = true;
        self.lost = None;
        self.grace = b.get("limits").and_then(|l| l["linkGraceMs"].as_u64()).unwrap_or(GRACE);
        let plan = b.get("mediaPlan").filter(|p| p["kind"] == "webrtc");
        let names = |p: &Value| p["dataChannels"].as_array().map(|a| a.iter().filter_map(|n| n.as_str().map(str::to_owned)).collect());
        self.channels = plan.and_then(names);
        let calls = b.get("snapshot").and_then(|s| s["calls"].as_array());
        if let Some(c) = &mut self.call {
            // What finished while the link was down was missed: music must not play on for it.
            c.working.clear();
            let there = calls.is_some_and(|all| all.iter().any(|x| x["callId"] == c.id.as_str()));
            // One the host has not been told of yet is not for it to know.
            if !(c.stage == Stage::Starting && c.answer_by.is_none()) && !there {
                self.end(Some(Problem::new("call-gone", "the call ended while the link was down")));
            }
        }
        self.settle(now);
    }

    pub fn down(&mut self, now: Ms) {
        self.up = false;
        let Some(c) = &self.call else { return };
        if c.offer.is_some() {
            self.failed_offer("link-lost", OFFER_LINK_LOST);
        }
        if self.call.is_some() && self.lost.is_none() {
            self.lost = Some(now + self.grace);
        }
        self.settle(now);
    }

    pub fn tick(&mut self, now: Ms) -> Option<Ms> {
        if self.lost.is_some_and(|at| now >= at) {
            self.lost = None;
            if self.call.is_some() {
                self.end(Some(Problem::new("link-lost", "lost the host")));
            }
        }
        let offer = self.call.as_ref().and_then(|c| c.offer.as_ref()).map(|o| (o.until, o.again));
        match offer {
            Some((until, _)) if now >= until => self.failed_offer("bad-media", "timed out preparing the media offer"),
            Some((_, Some(at))) if now >= at => self.make_offer(),
            _ => {}
        }
        if self.call.as_ref().and_then(|c| c.answer_by).is_some_and(|at| now >= at) {
            self.unanswered();
        }
        self.settle(now);
        let c = self.call.as_ref();
        let answer = c.and_then(|c| c.answer_by);
        let offer = c.and_then(|c| c.offer.as_ref()).map(|o| o.again.map_or(o.until, |at| at.min(o.until)));
        let quiet = c.filter(|c| !c.working.is_empty()).and_then(|c| c.spoke).map(|at| at + WORK_QUIET).filter(|at| *at > now);
        [self.lost, offer, answer, quiet].into_iter().flatten().min()
    }

    /// A message from the host. False when it is not the call's.
    pub fn message(&mut self, now: Ms, t: &str, b: &Map<String, Value>) -> bool {
        let text = |name: &str| b.get(name).and_then(Value::as_str);
        let mine = self.call.as_ref().is_some_and(|c| text("callId") == Some(c.id.as_str()));
        let sdp = || b.get("media").and_then(|m| m["sdp"].as_str()).map(str::to_owned);
        match t {
            "call.accepted" | "call.resumed" => {
                let from = if t == "call.accepted" { Stage::Starting } else { Stage::Resuming };
                let c = self.call.as_mut().filter(|c| mine && c.stage == from && c.offer.is_none());
                // A repeat, or about a call or peer that is gone.
                let (Some(c), Some(sdp)) = (c, sdp()) else { return true };
                let Some(peer) = c.peer else { return true };
                (c.stage, c.answer_by) = (Stage::Connecting, None);
                if t == "call.accepted" {
                    c.work_music = b.get("workMusic").and_then(Value::as_bool);
                }
                self.media_do(Media::Answer { peer, sdp });
            }
            "call.rejected" if mine => {
                self.end(Some(Problem::new(text("code").unwrap_or("error"), text("message").unwrap_or_default())));
            }
            "call.ended" if mine => {
                let reason = text("reason").unwrap_or("error");
                let error = (reason != "hangup").then(|| Problem::new(reason, text("message").unwrap_or(reason)));
                self.end(error);
            }
            "call.parked" if mine => {
                let c = self.call.as_mut().expect("mine");
                if matches!(c.stage, Stage::Active | Stage::Connecting) {
                    // The peer goes without a word to the host: its states are not about the call any more.
                    self.close_peer();
                    let c = self.call.as_mut().expect("mine");
                    (c.stage, c.back) = (Stage::Parked, None);
                    self.media_do(Media::Tone { up: false });
                }
            }
            "call.wake" if mine => drop(self.resume(now, Why::Wake)),
            "call.rejected" | "call.ended" | "call.parked" | "call.wake" => {}
            "event" => self.event(now, b),
            // One that answers a request is the request's.
            "error" if !b.contains_key("reqId") => {
                self.error = Some(Problem::new(text("code").unwrap_or("error"), text("message").unwrap_or_default()));
            }
            _ => return false,
        }
        self.settle(now);
        true
    }

    fn event(&mut self, now: Ms, b: &Map<String, Value>) {
        let (Some(line), Some(e)) = (b.get("lineId").and_then(Value::as_str), b.get("event")) else { return };
        let text = e["text"].as_str().unwrap_or_default().to_owned();
        match e["type"].as_str() {
            Some("transcript") => {
                let you = e["role"] == "user";
                let caption = Caption { line: line.into(), you, text, done: e["final"] == true };
                // A partial is replaced in place by the next of the same role and line, also when the other
                // role spoke in between: the voice often answers before the reader's words are final.
                match self.captions.iter().rposition(|k| !k.done && k.you == you && k.line == line) {
                    Some(i) => self.captions[i] = caption,
                    None => self.captions.push(caption),
                }
                let over = self.captions.len().saturating_sub(MAX_CAPTIONS);
                self.captions.drain(..over);
                if let Some(c) = self.call.as_mut().filter(|c| c.line == line) {
                    c.spoke = Some(now);
                }
            }
            Some("attention") => {
                let delegation = e["delegationId"].as_str().map(str::to_owned);
                self.attention.push(Attention { line: line.into(), text, delegation });
                let over = self.attention.len().saturating_sub(MAX_ATTENTION);
                self.attention.drain(..over);
            }
            Some("delegation") => {
                let (Some(c), Some(id)) = (self.call.as_mut().filter(|c| c.line == line), e["delegationId"].as_str()) else { return };
                if matches!(e["state"].as_str(), Some("sent" | "working")) {
                    c.working.insert(id.into());
                } else {
                    c.working.remove(id);
                }
            }
            _ => {}
        }
    }

    // ---------- the reader ----------

    /// Calls `line`, after hanging up a call there is. False when there is no host to call.
    pub fn dial(&mut self, now: Ms, line: &str) -> bool {
        if !self.up || self.channels.is_none() {
            self.error = Some(Problem::new("not-connected", "not connected to the host"));
            self.settle(now);
            return false;
        }
        if self.call.is_some() {
            self.hang_up(now);
        }
        self.count += 1;
        let id = format!("c-{:x}-{now:x}-{}", self.seed, self.count);
        self.call = Some(Current {
            id,
            line: line.into(),
            stage: Stage::Starting,
            muted: false,
            held: false,
            since: None,
            work_music: None,
            answer_by: None,
            back: None,
            working: BTreeSet::new(),
            spoke: None,
            peer: None,
            state: MediaState::Connecting,
            offer: None,
        });
        self.error = None;
        self.offer(now, None);
        self.settle(now);
        true
    }

    pub fn hang_up(&mut self, now: Ms) {
        let Some(c) = &self.call else { return };
        let body = json!({"callId": c.id});
        self.put("call.end", body);
        // A resume that failed earlier is not why this call ends.
        self.error = self.error.take().filter(|e| e.code != RESUME_FAILED);
        self.end(None);
        self.settle(now);
    }

    pub fn mute(&mut self, now: Ms, on: bool) {
        let Some(c) = self.call.as_mut() else { return };
        c.muted = on;
        let body = json!({"callId": c.id, "muted": on});
        self.put("call.state", body);
        self.settle(now);
    }

    /// On hold the microphone and playback are off, whatever mute says; mute applies again after.
    pub fn hold(&mut self, now: Ms, on: bool) {
        let Some(c) = self.call.as_mut().filter(|c| c.held != on) else { return };
        c.held = on;
        let body = json!({"callId": c.id, "held": on});
        self.put("call.state", body);
        self.settle(now);
    }

    /// Brings a parked call's voice back. False unless it is parked, off hold and the host is there.
    pub fn resume(&mut self, now: Ms, why: Why) -> bool {
        let ok = self.call.as_ref().is_some_and(|c| c.stage == Stage::Parked && !c.held) && self.up && self.channels.is_some();
        if ok {
            let c = self.call.as_mut().expect("parked");
            (c.stage, c.back) = (Stage::Resuming, Some(why));
            self.offer(now, Some(why));
            self.settle(now);
        }
        ok
    }

    /// Someone started to talk to the parked call ([`Media::Listen`]).
    pub fn spoken(&mut self, now: Ms) {
        if self.told.listen && !self.resume(now, Why::Speech) && self.call.as_ref().is_some_and(|c| c.stage == Stage::Parked) {
            self.media_do(Media::Listen(true));
        }
    }

    /// What was said and what went wrong, with another host.
    pub fn forget(&mut self) {
        self.captions.clear();
        self.attention.clear();
        self.error = None;
    }

    /// Text to a line, as a spoken handoff would be (`line.send`). False without a host.
    pub fn send_text(&mut self, now: Ms, line: &str, text: &str) -> bool {
        if !self.up || text.is_empty() {
            return false;
        }
        self.count += 1;
        let id = format!("d-{:x}-{now:x}-{}", self.seed, self.count);
        self.put("line.send", json!({"lineId": line, "delegationId": id, "text": text}));
        true
    }

    /// The reader has read these results. `unheard` changes with the host's next `lines`, not here.
    pub fn heard(&mut self, line: &str, delegations: &[&str]) -> bool {
        if self.up {
            self.put("line.heard", json!({"lineId": line, "delegationIds": delegations}));
        }
        self.up
    }

    // ---------- the media ----------

    pub fn media(&mut self, now: Ms, peer: Peer, event: MediaIn) {
        let Some(c) = self.call.as_mut().filter(|c| c.peer == Some(peer)) else { return };
        let id = c.id.clone();
        match (event, c.offer.as_mut()) {
            (MediaIn::Offer(Ok(sdp)), Some(o)) => {
                if sdp.len() > MAX_SDP {
                    self.failed_offer("bad-media", "the offer is larger than 64 KiB");
                } else if o.why.is_some() && c.held {
                    self.park_again(None);
                } else {
                    let media = json!({"kind": "webrtc", "sdp": sdp});
                    let (t, body) = match o.why {
                        None => ("call.start", json!({"callId": id, "lineId": c.line, "media": media})),
                        Some(why) => ("call.resume", json!({"callId": id, "media": media, "why": why.name()})),
                    };
                    (c.offer, c.answer_by) = (None, Some(now + ANSWER_WAIT));
                    self.put(t, body);
                    self.error = self.error.take().filter(|e| e.code != RESUME_FAILED);
                }
            }
            (MediaIn::Offer(Err(NoOffer::NoCandidates)), Some(o)) if !o.retried => {
                (o.retried, o.again) = (true, Some(now + EMPTY_RETRY));
                self.close_peer();
            }
            (MediaIn::Offer(Err(NoOffer::NoCandidates)), Some(_)) => {
                self.failed_offer("bad-media", "found no network address for the call")
            }
            (MediaIn::Offer(Err(NoOffer::Failed(why))), Some(_)) => self.failed_offer("bad-media", &why),
            (MediaIn::Refused(why), None) => {
                self.put("call.state", json!({"callId": id, "media": "failed"}));
                self.end(Some(Problem::new("bad-media", &why)));
            }
            (MediaIn::State(s), None) if s != c.state => {
                c.state = s;
                if s == MediaState::Connected {
                    c.stage = Stage::Active;
                    c.since.get_or_insert(now);
                }
                // Someone who is talking already needs no tone, and the voice would hear it.
                let tone = s == MediaState::Connected && c.back.take().is_some_and(|why| why != Why::Speech);
                self.put("call.state", json!({"callId": id, "media": s.name()}));
                if tone {
                    self.media_do(Media::Tone { up: true });
                }
                if s == MediaState::Failed {
                    self.end(Some(Problem::new("media-failed", "media connection failed")));
                }
            }
            (MediaIn::Trace(kind), None) => {
                let kind: String = kind.chars().take(MAX_TRACE).collect();
                self.put("call.state", json!({"callId": id, "trace": kind}));
            }
            (MediaIn::Trouble(why), _) => self.error = Some(Problem::new("device", &why)),
            // Before the offer is out, or after: not for the host.
            _ => {}
        }
        self.settle(now);
    }

    fn offer(&mut self, now: Ms, why: Option<Why>) {
        let c = self.call.as_mut().expect("a call to offer for");
        c.offer = Some(Offering { why, until: now + OFFER_WAIT, retried: false, again: None });
        self.make_offer();
    }

    fn make_offer(&mut self) {
        self.close_peer();
        self.peers += 1;
        let peer = Peer(self.peers);
        let c = self.call.as_mut().expect("a call to offer for");
        (c.peer, c.state) = (Some(peer), MediaState::Connecting);
        if let Some(o) = c.offer.as_mut() {
            o.again = None;
        }
        let channels = self.channels.clone().unwrap_or_default();
        self.media_do(Media::Offer { peer, channels });
    }

    fn failed_offer(&mut self, code: &str, why: &str) {
        match self.call.as_ref().map(|c| c.stage) {
            Some(Stage::Resuming) => self.park_again(Some(why)),
            Some(_) => self.end(Some(Problem::new(code, why))),
            None => {}
        }
    }

    /// A resume that never reached the host: its peer goes and the call stays parked, as the host's is.
    /// The offer went, and nothing came back.
    fn unanswered(&mut self) {
        let Some(c) = &self.call else { return };
        if c.stage == Stage::Resuming {
            return self.park_again(Some("the host did not answer"));
        }
        let body = json!({"callId": c.id});
        self.put("call.end", body);
        self.end(Some(Problem::new("no-answer", "the host did not answer the call")));
    }

    fn park_again(&mut self, why: Option<&str>) {
        self.close_peer();
        let c = self.call.as_mut().expect("resuming");
        (c.stage, c.offer, c.answer_by) = (Stage::Parked, None, None);
        // What it heard went nowhere: it waits for the next words.
        if c.back.take() == Some(Why::Speech) && self.told.listen {
            self.media_do(Media::Listen(true));
        }
        if let Some(why) = why {
            self.error = Some(Problem::new(RESUME_FAILED, &format!("could not bring the voice back: {why}")));
        }
    }

    fn close_peer(&mut self) {
        if let Some(peer) = self.call.as_mut().and_then(|c| c.peer.take()) {
            self.media_do(Media::Close(peer));
            (self.told.mic, self.told.playback) = (false, false);
        }
    }

    fn end(&mut self, error: Option<Problem>) {
        self.close_peer();
        self.call = None;
        if error.is_some() {
            self.error = error;
        }
    }

    // ---------- out ----------

    fn put(&mut self, t: &'static str, body: Value) {
        if self.up {
            self.send.push((t, body));
        }
    }

    fn media_do(&mut self, m: Media) {
        self.out.push(CallOut::Media(m));
    }

    /// Tells the media what follows from the call now, and that the view changed.
    fn settle(&mut self, now: Ms) {
        let c = self.call.as_ref();
        let peer = c.is_some_and(|c| c.peer.is_some());
        let live = c.is_some_and(|c| c.stage == Stage::Active && !c.held);
        let (on, while_working) = self.music;
        let working = c.is_some_and(|c| {
            live && c.work_music.unwrap_or(while_working) && !c.working.is_empty() && c.spoke.is_none_or(|at| now >= at + WORK_QUIET)
        });
        let waiting = c.is_some_and(|c| c.held || c.stage == Stage::Parked);
        let want = Told {
            mic: peer && live && c.is_some_and(|c| c.state == MediaState::Connected && !c.muted),
            playback: peer && c.is_some_and(|c| !c.held),
            music: on && (waiting || working),
            listen: self.listens
                && c.is_some_and(|c| {
                    let handing_over = c.back == Some(Why::Speech) && matches!(c.stage, Stage::Resuming | Stage::Connecting);
                    !c.muted && !c.held && (c.stage == Stage::Parked && self.up || handing_over)
                }),
        };
        let told = std::mem::replace(&mut self.told, want);
        if told.mic != want.mic {
            self.media_do(Media::Mic(want.mic));
        }
        if told.playback != want.playback {
            self.media_do(Media::Playback(want.playback));
        }
        if told.music != want.music {
            self.media_do(Media::Music(want.music));
        }
        // After the microphone, which takes what this heard.
        if told.listen != want.listen {
            self.media_do(Media::Listen(want.listen));
        }
        let c = self.call.as_ref().map(|c| (&c.id, c.stage, c.muted, c.held, c.since, c.work_music));
        let drawn = format!("{c:?}{:?}{:?}{:?}", self.captions, self.attention, self.error);
        if drawn != self.drawn {
            self.drawn = drawn;
            self.out.push(CallOut::View);
        }
    }
}
