//! The client side of wire protocol v1 as a sans-IO state machine.
//!
//! `Session` owns `ClientState` and decides what to say to the host and what to do with media.
//! It does no I/O and reads no clock: the driver feeds it inputs (link events, host messages,
//! media events, user commands) with the current time, then drains [`Session::poll_output`] and
//! sleeps until [`Session::poll_timeout`]. The behaviour is pinned by `fixtures/client-scenarios`
//! (see its README) and design 02, 4.8.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::protocol::{
    AppInfo, ClientMessage, HostInfo, HostMessage, Id, LineEvent, LineInfo, MediaDescription, MediaKind, MediaPlan, MediaState, Protocols,
    Role, Sdp, Text,
};

/// Reconnect delays after a lost link or failed connect; the last one repeats. Reset by `welcome`.
pub const RECONNECT_DELAYS: [Duration; 3] = [Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(5)];
/// Captions kept in the state.
pub const MAX_CAPTIONS: usize = 20;
/// Attention items kept in the state (not in the spec; bounds a long-running client).
pub const MAX_ATTENTION: usize = 20;
/// Grace before `welcome` says otherwise.
const DEFAULT_GRACE: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkStatus {
    Down,
    Connecting,
    Up,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CallPhase {
    Starting,
    Connecting,
    Active,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallView {
    pub call_id: String,
    pub line_id: String,
    pub phase: CallPhase,
    pub muted: bool,
    pub held: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    pub line_id: String,
    pub role: Role,
    pub text: String,
    #[serde(rename = "final")]
    pub is_final: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attention {
    pub line_id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delegation_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ErrorView {
    pub code: String,
    pub message: String,
}

impl ErrorView {
    fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        ErrorView { code: code.into(), message: message.into() }
    }
}

/// What the client shows; also the `state` in control-socket replies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientState {
    pub link: LinkStatus,
    pub host: Option<HostInfo>,
    pub lines: Vec<LineInfo>,
    pub call: Option<CallView>,
    pub captions: Vec<Caption>,
    pub attention: Vec<Attention>,
    pub last_error: Option<ErrorView>,
}

/// Effects for the driver to carry out, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Output {
    /// Open a link to the host. Report the outcome with `link_opened` or `link_failed`.
    Connect,
    /// Send this on the open link.
    Send(ClientMessage),
    /// Media work for a call. Results come back tagged with the same call id.
    Media(MediaCommand),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaCommand {
    /// Create the peer for this call (mic muted, the plan's data channels, full ICE gathering)
    /// and report its offer with `media_offered` or `media_offer_failed`.
    Open {
        call_id: Id,
        plan: MediaPlan,
    },
    /// Apply the host's answer. A failure comes back as `media_accept_failed`.
    Accept {
        call_id: Id,
        sdp: Sdp,
    },
    Mute {
        call_id: Id,
        muted: bool,
    },
    /// On hold: mic and playback shut, independent of `Mute`.
    Hold {
        call_id: Id,
        held: bool,
    },
    /// Close the peer and release mic and speaker.
    Close {
        call_id: Id,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandError {
    NotConnected,
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CommandError::NotConnected => f.write_str("not connected to the host"),
        }
    }
}
impl std::error::Error for CommandError {}

/// The one call this client can have.
#[derive(Debug)]
struct Call {
    id: Id,
    line: Id,
    phase: CallPhase,
    muted: bool,
    /// On hold: mic shut (whatever `muted` says); the host keeps results unheard meanwhile.
    held: bool,
    /// Our offer, once media made it. `call.start` is idempotent on the call id, so it is
    /// sent again on a new link while the host hasn't answered.
    offer: Option<Sdp>,
}

/// The current host link, from `link_opened` until it closes.
#[derive(Debug, Default)]
struct Link {
    /// `welcome` received: messages may flow.
    ready: bool,
}

pub struct Session {
    app: AppInfo,
    new_id: Box<dyn FnMut() -> String + Send>,
    out: VecDeque<Output>,
    link: Option<Link>,
    connecting: bool,
    retry_at: Option<Instant>,
    attempt: usize,
    plan: Option<MediaPlan>,
    grace: Duration,
    /// When the call is dropped if the host doesn't come back.
    grace_until: Option<Instant>,
    call: Option<Call>,
    state: ClientState,
}

impl Session {
    /// A session that connects at once.
    pub fn new(app: AppInfo, new_id: Box<dyn FnMut() -> String + Send>) -> Self {
        let mut s = Session {
            app,
            new_id,
            out: VecDeque::new(),
            link: None,
            connecting: false,
            retry_at: None,
            attempt: 0,
            plan: None,
            grace: DEFAULT_GRACE,
            grace_until: None,
            call: None,
            state: ClientState {
                link: LinkStatus::Down,
                host: None,
                lines: vec![],
                call: None,
                captions: vec![],
                attention: vec![],
                last_error: None,
            },
        };
        s.connect();
        s
    }

    pub fn state(&self) -> &ClientState {
        &self.state
    }

    /// True while a dial waits for its own media offer (the driver holds a dial reply until then).
    pub fn awaiting_offer(&self) -> bool {
        self.call.as_ref().is_some_and(|c| c.offer.is_none())
    }

    pub fn poll_output(&mut self) -> Option<Output> {
        self.out.pop_front()
    }

    /// The next instant `handle_timeout` must be called, if any.
    pub fn poll_timeout(&self) -> Option<Instant> {
        match (self.retry_at, self.grace_until) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    pub fn handle_timeout(&mut self, now: Instant) {
        if self.grace_until.is_some_and(|t| t <= now) {
            self.grace_until = None;
            if !self.ready() && self.call.is_some() {
                self.end_call(Some(ErrorView::new("link-lost", "lost the host")));
            }
        }
        if self.retry_at.is_some_and(|t| t <= now) {
            self.retry_at = None;
            self.connect();
        }
    }

    // ---------- link ----------

    pub fn link_opened(&mut self) {
        self.connecting = false;
        self.link = Some(Link::default());
        // hello goes first on every link, before `ready`.
        self.out.push_back(Output::Send(ClientMessage::Hello { protocols: Protocols::current(), app: self.app.clone(), features: None }));
    }

    pub fn link_failed(&mut self, now: Instant) {
        self.connecting = false;
        self.update(|s| s.link = LinkStatus::Down);
        self.schedule_retry(now);
    }

    /// The link closed, from either side.
    pub fn link_closed(&mut self, now: Instant) {
        if self.link.take().is_none() {
            return;
        }
        self.update(|s| s.link = LinkStatus::Down);
        if self.call.is_some() {
            self.grace_until = Some(now + self.grace);
        }
        self.schedule_retry(now);
    }

    fn connect(&mut self) {
        self.connecting = true;
        self.update(|s| s.link = LinkStatus::Connecting);
        self.out.push_back(Output::Connect);
    }

    fn schedule_retry(&mut self, now: Instant) {
        let delay = RECONNECT_DELAYS[self.attempt.min(RECONNECT_DELAYS.len() - 1)];
        self.attempt += 1;
        self.retry_at = Some(now + delay);
    }

    fn ready(&self) -> bool {
        self.link.as_ref().is_some_and(|l| l.ready)
    }

    fn send(&mut self, msg: ClientMessage) {
        if self.ready() {
            self.out.push_back(Output::Send(msg));
        }
    }

    // ---------- host messages ----------

    pub fn receive(&mut self, msg: HostMessage) {
        let Some(link) = self.link.as_mut() else { return };
        match msg {
            HostMessage::Welcome { host, media_plan, limits, snapshot, .. } => {
                link.ready = true;
                self.attempt = 0;
                self.plan = Some(media_plan);
                self.grace = Duration::from_millis(limits.link_grace_ms);
                self.grace_until = None;
                self.update(|s| {
                    s.link = LinkStatus::Up;
                    s.host = Some(host);
                    s.lines = snapshot.lines.clone();
                });
                let Some(call) = &self.call else { return };
                let known = snapshot.calls.iter().any(|c| c.call_id == call.id);
                match (call.phase, &call.offer) {
                    (CallPhase::Starting, Some(offer)) if !known => {
                        // The host may never have seen call.start: ask again (idempotent).
                        let msg = ClientMessage::CallStart {
                            call_id: call.id.clone(),
                            line_id: call.line.clone(),
                            media: MediaDescription { kind: MediaKind::Webrtc, sdp: offer.clone() },
                        };
                        self.send(msg);
                    }
                    (CallPhase::Starting, _) => {}
                    _ if !known => self.end_call(Some(ErrorView::new("call-gone", "the call ended while the link was down"))),
                    _ => {}
                }
            }
            _ if !link.ready => {}
            HostMessage::Snapshot { snapshot } => self.update(|s| s.lines = snapshot.lines),
            HostMessage::Lines { lines } => self.update(|s| s.lines = lines),
            HostMessage::CallAccepted { call_id, media } => {
                let Some(call) = self.call.as_mut() else { return };
                // A duplicate (or an answer before our offer exists) is ignored.
                if call.id != call_id || call.phase != CallPhase::Starting || call.offer.is_none() {
                    return;
                }
                call.phase = CallPhase::Connecting;
                self.sync_call();
                self.out.push_back(Output::Media(MediaCommand::Accept { call_id, sdp: media.sdp }));
            }
            HostMessage::CallRejected { call_id, code, message } => {
                if self.is_current(&call_id) {
                    self.end_call(Some(ErrorView::new(code.as_str(), message)));
                }
            }
            HostMessage::CallEnded { call_id, reason, message } => {
                if self.is_current(&call_id) {
                    let error = match reason {
                        crate::protocol::EndReason::Hangup => None,
                        r => Some(ErrorView::new(r.as_str(), message.unwrap_or_else(|| r.as_str().to_owned()))),
                    };
                    self.end_call(error);
                }
            }
            HostMessage::Event { line_id, event, .. } => match event {
                LineEvent::Transcript { role, text, is_final } => {
                    let caption = Caption { line_id: line_id.to_string(), role, text, is_final };
                    self.update(|s| add_caption(&mut s.captions, caption));
                }
                LineEvent::Attention { text, delegation_id, .. } => {
                    let item = Attention { line_id: line_id.to_string(), text, delegation_id: delegation_id.map(String::from) };
                    self.update(|s| {
                        s.attention.push(item);
                        let excess = s.attention.len().saturating_sub(MAX_ATTENTION);
                        s.attention.drain(..excess);
                    });
                }
                LineEvent::Delegation { .. } => {}
            },
            // Answers to requests this client doesn't make.
            HostMessage::LineScreen { .. } | HostMessage::LineHistory { .. } => {}
            // An error answering a request: this client makes none, so there is nobody to tell.
            HostMessage::Error { req_id: Some(_), .. } => {}
            HostMessage::Error { code, message, .. } => self.update(|s| s.last_error = Some(ErrorView { code, message })),
        }
    }

    // ---------- commands ----------

    /// Starts a call on `line`, ending the current one first.
    pub fn dial(&mut self, line: Id) -> Result<Id, CommandError> {
        let plan = match (&self.plan, self.ready()) {
            (Some(p), true) => p.clone(),
            _ => return Err(CommandError::NotConnected),
        };
        self.hang_up();
        let id = loop {
            if let Ok(id) = Id::try_from((self.new_id)()) {
                break id;
            }
        };
        self.call = Some(Call { id: id.clone(), line, phase: CallPhase::Starting, muted: false, held: false, offer: None });
        self.update(|s| s.last_error = None);
        self.sync_call();
        self.out.push_back(Output::Media(MediaCommand::Open { call_id: id.clone(), plan }));
        Ok(id)
    }

    pub fn hang_up(&mut self) {
        let Some(call) = &self.call else { return };
        let msg = ClientMessage::CallEnd { call_id: call.id.clone(), reason: None };
        self.send(msg);
        self.end_call(None);
    }

    pub fn set_muted(&mut self, muted: bool) {
        let Some(call) = self.call.as_mut() else { return };
        call.muted = muted;
        let call_id = call.id.clone();
        self.sync_call();
        self.out.push_back(Output::Media(MediaCommand::Mute { call_id: call_id.clone(), muted }));
        self.send(ClientMessage::CallState { call_id, media: None, muted: Some(muted), held: None });
    }

    /// Puts the call on hold or takes it off: mic and playback are shut while held; `muted`
    /// keeps its own value.
    pub fn set_held(&mut self, held: bool) {
        let Some(call) = self.call.as_mut() else { return };
        call.held = held;
        let call_id = call.id.clone();
        self.sync_call();
        self.out.push_back(Output::Media(MediaCommand::Hold { call_id: call_id.clone(), held }));
        self.send(ClientMessage::CallState { call_id, media: None, muted: None, held: Some(held) });
    }

    /// Tells the host these results on `line` were read, so the voice won't read them out.
    pub fn mark_heard(&mut self, line: Id, delegation_ids: Vec<Id>) -> Result<(), CommandError> {
        if !self.ready() {
            return Err(CommandError::NotConnected);
        }
        self.send(ClientMessage::LineHeard { line_id: line, delegation_ids });
        Ok(())
    }

    pub fn send_text(&mut self, line: Id, text: Text) -> Result<(), CommandError> {
        if !self.ready() {
            return Err(CommandError::NotConnected);
        }
        let delegation_id = loop {
            if let Ok(id) = Id::try_from((self.new_id)()) {
                break id;
            }
        };
        self.send(ClientMessage::LineSend { line_id: line, delegation_id, text });
        Ok(())
    }

    // ---------- media ----------

    pub fn media_offered(&mut self, call_id: &Id, sdp: Sdp) {
        let Some(call) = self.call.as_mut().filter(|c| &c.id == call_id && c.offer.is_none()) else { return };
        call.offer = Some(sdp.clone());
        let msg = ClientMessage::CallStart {
            call_id: call.id.clone(),
            line_id: call.line.clone(),
            media: MediaDescription { kind: MediaKind::Webrtc, sdp },
        };
        self.send(msg);
    }

    pub fn media_offer_failed(&mut self, call_id: &Id, error: String) {
        if self.is_current(call_id) {
            self.end_call(Some(ErrorView::new("bad-media", error)));
        }
    }

    pub fn media_accept_failed(&mut self, call_id: &Id, error: String) {
        if !self.is_current(call_id) {
            return;
        }
        self.send(ClientMessage::CallState { call_id: call_id.clone(), media: Some(MediaState::Failed), muted: None, held: None });
        self.end_call(Some(ErrorView::new("bad-media", error)));
    }

    pub fn media_state(&mut self, call_id: &Id, media: MediaState) {
        if !self.is_current(call_id) {
            return;
        }
        self.send(ClientMessage::CallState { call_id: call_id.clone(), media: Some(media), muted: None, held: None });
        let call = self.call.as_mut().expect("current call");
        match media {
            MediaState::Connected if call.phase != CallPhase::Active => {
                call.phase = CallPhase::Active;
                self.sync_call();
            }
            MediaState::Failed => self.end_call(Some(ErrorView::new("media-failed", "media connection failed"))),
            _ => {}
        }
    }

    // ---------- helpers ----------

    fn is_current(&self, call_id: &Id) -> bool {
        self.call.as_ref().is_some_and(|c| &c.id == call_id)
    }

    fn end_call(&mut self, error: Option<ErrorView>) {
        let Some(call) = self.call.take() else { return };
        self.grace_until = None;
        self.out.push_back(Output::Media(MediaCommand::Close { call_id: call.id }));
        self.update(|s| {
            s.call = None;
            if error.is_some() {
                s.last_error = error;
            }
        });
    }

    fn sync_call(&mut self) {
        let view = self.call.as_ref().map(|c| CallView {
            call_id: c.id.to_string(),
            line_id: c.line.to_string(),
            phase: c.phase,
            muted: c.muted,
            held: c.held,
        });
        self.update(|s| s.call = view);
    }

    fn update(&mut self, f: impl FnOnce(&mut ClientState)) {
        f(&mut self.state);
    }
}

/// A partial caption is replaced in place by the next caption of the same role and line, also
/// when the other role spoke in between; the last `MAX_CAPTIONS` are kept.
fn add_caption(captions: &mut Vec<Caption>, caption: Caption) {
    match captions.iter().rposition(|c| !c.is_final && c.role == caption.role && c.line_id == caption.line_id) {
        Some(i) => captions[i] = caption,
        None => captions.push(caption),
    }
    let excess = captions.len().saturating_sub(MAX_CAPTIONS);
    captions.drain(..excess);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Limits, Snapshot};

    fn session() -> Session {
        let mut n = 0;
        Session::new(
            AppInfo { name: "t".into(), version: "0".into() },
            Box::new(move || {
                n += 1;
                format!("id-{n}")
            }),
        )
    }

    fn drain(s: &mut Session) -> Vec<Output> {
        std::iter::from_fn(|| s.poll_output()).collect()
    }

    fn welcome() -> HostMessage {
        HostMessage::Welcome {
            protocol: 1,
            host: HostInfo { id: "h".into(), name: "h".into(), version: "0".into() },
            media_plan: MediaPlan { kind: MediaKind::Webrtc, data_channels: vec!["oai-events".into()] },
            limits: Limits { link_grace_ms: 30_000 },
            snapshot: Snapshot { lines: vec![], calls: vec![] },
            features: None,
        }
    }

    fn id(s: &str) -> Id {
        Id::try_from(s.to_owned()).unwrap()
    }

    #[test]
    fn reconnect_backoff_is_1_2_5_5_and_resets_on_welcome() {
        let t0 = Instant::now();
        let mut s = session();
        assert_eq!(drain(&mut s), vec![Output::Connect]);
        let mut now = t0;
        for secs in [1, 2, 5, 5] {
            s.link_failed(now);
            assert_eq!(s.poll_timeout(), Some(now + Duration::from_secs(secs)));
            now += Duration::from_secs(secs);
            s.handle_timeout(now);
            assert_eq!(drain(&mut s), vec![Output::Connect]);
        }
        s.link_opened();
        s.receive(welcome());
        drain(&mut s);
        s.link_closed(now);
        assert_eq!(s.poll_timeout(), Some(now + Duration::from_secs(1)));
    }

    #[test]
    fn starting_call_resends_call_start_after_a_reconnect() {
        let now = Instant::now();
        let mut s = session();
        s.link_opened();
        s.receive(welcome());
        let call = s.dial(id("cos")).unwrap();
        s.media_offered(&call, Sdp::try_from("v=0 x".to_owned()).unwrap());
        drain(&mut s);
        s.link_closed(now);
        s.link_opened();
        s.receive(welcome());
        let sent: Vec<_> = drain(&mut s).into_iter().filter_map(|o| if let Output::Send(m) = o { Some(m) } else { None }).collect();
        assert!(matches!(&sent[..], [ClientMessage::Hello { .. }, ClientMessage::CallStart { call_id, .. }] if *call_id == call));
        assert_eq!(s.state().call.as_ref().unwrap().phase, CallPhase::Starting);
    }

    #[test]
    fn dial_needs_a_welcomed_link() {
        let mut s = session();
        assert_eq!(s.dial(id("cos")), Err(CommandError::NotConnected));
        s.link_opened();
        assert_eq!(s.dial(id("cos")), Err(CommandError::NotConnected));
        s.receive(welcome());
        assert!(s.dial(id("cos")).is_ok());
        assert!(s.awaiting_offer());
    }

    #[test]
    fn hang_up_closes_media_and_late_media_events_are_ignored() {
        let mut s = session();
        s.link_opened();
        s.receive(welcome());
        let call = s.dial(id("cos")).unwrap();
        drain(&mut s);
        s.hang_up();
        let out = drain(&mut s);
        assert!(out.contains(&Output::Media(MediaCommand::Close { call_id: call.clone() })));
        s.media_state(&call, MediaState::Closed);
        s.media_offered(&call, Sdp::try_from("v=0 x".to_owned()).unwrap());
        assert_eq!(drain(&mut s), vec![]);
        assert_eq!(s.state().call, None);
    }

    #[test]
    fn attention_is_bounded() {
        let mut s = session();
        s.link_opened();
        s.receive(welcome());
        for i in 0..(MAX_ATTENTION + 5) {
            s.receive(HostMessage::Event {
                at: "x".into(),
                line_id: id("cos"),
                call_id: None,
                event: LineEvent::Attention {
                    kind: crate::protocol::AttentionKind::ResultWaiting,
                    text: format!("{i}"),
                    delegation_id: None,
                },
            });
        }
        assert_eq!(s.state().attention.len(), MAX_ATTENTION);
        assert_eq!(s.state().attention[0].text, "5");
    }

    #[test]
    fn state_serializes_like_the_ts_client() {
        let s = session();
        let v = serde_json::to_value(s.state()).unwrap();
        assert_eq!(
            v,
            serde_json::json!({"link": "connecting", "host": null, "lines": [], "call": null, "captions": [], "attention": [], "lastError": null})
        );
    }
}
