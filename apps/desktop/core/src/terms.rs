//! Terminal streams over the link (spec 04, 4.4), after TermStreams.kt and TermStreams.swift.
//!
//! The host relays hc's `terminal.attach`: after `term.attached` comes the first paint and then the program's
//! bytes. Credit goes back for bytes the emulator has taken (hc sends 256 KiB ahead). Streams die with the
//! link; after the next welcome every open one attaches again with its latest grid.
use std::collections::{BTreeMap, HashMap};

use serde_json::{Map, Value, json};

use crate::wire::{self, MAX_TERM_DATA};
use crate::{Grid, Ms, Out, TermId};

const DATA: u8 = 0;
const CREDIT: u8 = 1;
const RESIZE: u8 = 3;
const FOCUS: u8 = 4;
const AUTOMATIC: u8 = 6;
const HISTORY: u32 = 2000;
/// Frames that overtake their `term.attached` wait, up to this much.
const MAX_EARLY: usize = 1024 * 1024;
const RETRY: Ms = 2_000;

/// How a terminal stands with the host.
#[derive(Debug, Clone, PartialEq)]
pub enum TermState {
    /// No link; it attaches when there is one.
    Waiting,
    Attaching,
    Live,
    /// The program ended, or the host let go. It attaches again when the terminal is live again.
    Closed(String),
    Failed {
        code: String,
        message: String,
    },
}

/// What an emulator is to do, in order.
#[derive(Debug, PartialEq)]
pub enum TermOut {
    /// A new attachment: start clean, the first paint follows.
    Start,
    /// The program's bytes. Hand [`Credit`] back once they are in the emulator.
    Bytes(Vec<u8>, Credit),
    /// The terminal's own grid, when someone else decides it.
    Grid(Grid),
    State(TermState),
}

/// Bytes taken, for the attachment they came on: after a new attachment it is worth nothing.
#[derive(Debug, PartialEq)]
pub struct Credit {
    stream: u32,
    bytes: u32,
}

/// What happens at the emulator.
#[derive(Debug, PartialEq)]
pub enum TermIn<'a> {
    /// What the person typed.
    Keys(&'a [u8]),
    /// The emulator's own answers to the program's questions.
    Reply(&'a [u8]),
    Grid(Grid),
    Focus(bool),
    Taken(Credit),
    /// The view is gone.
    Close,
}

struct Term {
    addr: String,
    grid: Grid,
    /// The grid the host was asked for.
    asked: Grid,
    stream: Option<u32>,
    req: Option<String>,
    automatic: bool,
    state: TermState,
    tried: Ms,
    retry: Option<Ms>,
}

/// What goes on the wire: a shell message, or a frame as it is.
pub enum Send {
    Shell(&'static str, Value),
    Frame(Vec<u8>),
}

fn resize(stream: u32, g: Grid) -> Vec<u8> {
    let [a, b] = g.cols.to_le_bytes();
    let [c, d] = g.rows.to_le_bytes();
    wire::term(stream, RESIZE, &[a, b, c, d])
}

#[derive(Default)]
pub struct Terms {
    open: BTreeMap<TermId, Term>,
    early: HashMap<u32, Vec<(u8, Vec<u8>)>>,
    early_bytes: usize,
    /// The link is up, and whether its host streams terminals.
    ready: Option<bool>,
    count: u64,
    pub send: Vec<Send>,
    pub out: Vec<Out>,
}

impl Terms {
    pub fn open(&mut self, now: Ms, id: TermId, addr: &str, grid: Grid) {
        let new = Term {
            addr: addr.into(),
            grid,
            asked: grid,
            stream: None,
            req: None,
            automatic: false,
            state: TermState::Waiting,
            tried: 0,
            retry: None,
        };
        self.open.insert(id, new);
        self.attach(now, id);
    }

    pub fn addr(&self, id: TermId) -> Option<&str> {
        self.open.get(&id).map(|t| t.addr.as_str())
    }

    pub fn addrs(&self) -> impl Iterator<Item = String> {
        self.open.values().map(|t| t.addr.clone())
    }

    fn set(&mut self, id: TermId, state: TermState) {
        if let Some(t) = self.open.get_mut(&id) {
            t.state = state.clone();
            self.out.push(Out::Term(id, TermOut::State(state)));
        }
    }

    fn attach(&mut self, now: Ms, id: TermId) {
        let Some(t) = self.open.get_mut(&id) else {
            return;
        };
        (t.req, t.retry) = (None, None);
        match self.ready {
            None => return self.set(id, TermState::Waiting),
            Some(false) => {
                return self
                    .set(id, TermState::Failed { code: "unsupported".into(), message: "The host does not stream terminals.".into() });
            }
            Some(true) => {}
        }
        self.count += 1;
        let req = format!("t{}", self.count);
        (t.req, t.tried, t.asked) = (Some(req.clone()), now, t.grid);
        let body = json!({"reqId": req, "addr": t.addr, "cols": t.grid.cols, "rows": t.grid.rows, "observe": false, "history": HISTORY});
        self.send.push(Send::Shell("term.attach", body));
        self.set(id, TermState::Attaching);
    }

    /// The link is up (with whether the host streams terminals), or gone.
    pub fn link(&mut self, now: Ms, ready: Option<bool>) {
        self.ready = ready;
        self.early.clear();
        self.early_bytes = 0;
        for id in self.open.keys().copied().collect::<Vec<_>>() {
            let t = self.open.get_mut(&id).expect("a key of it");
            (t.stream, t.req) = (None, None);
            self.attach(now, id);
        }
    }

    /// `term.info` says [addr] is live: what closed or failed there attaches again, not more often than every 2 s.
    pub fn live(&mut self, now: Ms, addr: &str) {
        let gone = |t: &Term| t.addr == addr && matches!(t.state, TermState::Closed(_) | TermState::Failed { .. });
        let ids: Vec<_> = self.open.iter().filter(|(_, t)| gone(t)).map(|(id, _)| *id).collect();
        for id in ids {
            let t = self.open.get_mut(&id).expect("a key of it");
            if now < t.tried + RETRY {
                t.retry = Some(t.tried + RETRY);
            } else {
                self.attach(now, id);
            }
        }
    }

    pub fn tick(&mut self, now: Ms) -> Option<Ms> {
        let due: Vec<_> = self.open.iter().filter(|(_, t)| t.retry.is_some_and(|at| now >= at)).map(|(id, _)| *id).collect();
        due.into_iter().for_each(|id| self.attach(now, id));
        self.open.values().filter_map(|t| t.retry).min()
    }

    pub fn attached(&mut self, b: &Map<String, Value>) {
        let Some(stream) = b.get("streamId").and_then(Value::as_u64).map(|n| n as u32) else {
            return;
        };
        let req = b.get("reqId").and_then(Value::as_str);
        let early = self.early.remove(&stream).unwrap_or_default();
        self.early_bytes -= early.iter().map(|(_, p)| p.len()).sum::<usize>();
        let Some((id, t)) = self.open.iter_mut().find(|(_, t)| t.req.is_some() && t.req.as_deref() == req) else {
            // The view went while it was being attached.
            self.send.push(Send::Shell("term.detach", json!({"streamId": stream})));
            return;
        };
        let id = *id;
        (t.req, t.stream) = (None, Some(stream));
        t.automatic = b.get("automaticInput") == Some(&Value::Bool(true));
        // The window changed while the host was at it.
        if t.grid != t.asked {
            self.send.push(Send::Frame(resize(stream, t.grid)));
        }
        self.set(id, TermState::Live);
        self.out.push(Out::Term(id, TermOut::Start));
        for (kind, payload) in early {
            self.frame(stream, kind, payload);
        }
    }

    pub fn closed(&mut self, b: &Map<String, Value>) {
        let stream = b.get("streamId").and_then(Value::as_u64).map(|n| n as u32);
        let Some((id, t)) = self.open.iter_mut().find(|(_, t)| t.stream.is_some() && t.stream == stream) else {
            return;
        };
        let id = *id;
        t.stream = None;
        self.set(id, TermState::Closed(b.get("reason").and_then(Value::as_str).unwrap_or("closed").into()));
    }

    /// An `error` that answers a `term.attach`.
    pub fn refused(&mut self, b: &Map<String, Value>) {
        let text = |name: &str| b.get(name).and_then(Value::as_str);
        let Some((id, t)) = self.open.iter_mut().find(|(_, t)| t.req.is_some() && t.req.as_deref() == text("reqId")) else {
            return;
        };
        let id = *id;
        t.req = None;
        self.set(
            id,
            TermState::Failed { code: text("code").unwrap_or("error").into(), message: text("message").unwrap_or_default().into() },
        );
    }

    pub fn frame(&mut self, stream: u32, kind: u8, payload: Vec<u8>) {
        let Some((id, _)) = self.open.iter().find(|(_, t)| t.stream == Some(stream)) else {
            if self.open.values().any(|t| t.req.is_some()) && self.early_bytes + payload.len() <= MAX_EARLY {
                self.early_bytes += payload.len();
                self.early.entry(stream).or_default().push((kind, payload));
            }
            return;
        };
        let out = match (kind, payload.as_slice()) {
            (DATA, [_, ..]) => {
                let credit = Credit { stream, bytes: payload.len() as u32 };
                TermOut::Bytes(payload, credit)
            }
            (RESIZE, &[a, b, c, d]) => TermOut::Grid(Grid { cols: u16::from_le_bytes([a, b]), rows: u16::from_le_bytes([c, d]) }),
            _ => return,
        };
        self.out.push(Out::Term(*id, out));
    }

    pub fn happened(&mut self, id: TermId, event: TermIn) {
        let Some(t) = self.open.get_mut(&id) else {
            return;
        };
        let mut frame = |kind: u8, payload: &[u8]| {
            if let Some(stream) = t.stream {
                self.send.push(Send::Frame(wire::term(stream, kind, payload)));
            }
        };
        match event {
            TermIn::Keys(b) => b.chunks(MAX_TERM_DATA).for_each(|c| frame(DATA, c)),
            TermIn::Reply(b) => {
                let kind = if t.automatic { AUTOMATIC } else { DATA };
                b.chunks(MAX_TERM_DATA).for_each(|c| frame(kind, c));
            }
            TermIn::Focus(yes) => frame(FOCUS, &[yes as u8]),
            TermIn::Taken(c) if t.stream == Some(c.stream) => frame(CREDIT, &c.bytes.to_le_bytes()),
            TermIn::Taken(_) => {}
            TermIn::Grid(g) => {
                if g != t.grid && g.cols > 0 && g.rows > 0 {
                    t.grid = g;
                    if let Some(stream) = t.stream {
                        self.send.push(Send::Frame(resize(stream, g)));
                    }
                }
            }
            TermIn::Close => {
                if let Some(stream) = t.stream {
                    self.send.push(Send::Shell("term.detach", json!({"streamId": stream})));
                }
                self.open.remove(&id);
            }
        }
    }
}
