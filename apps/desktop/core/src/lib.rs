//! What every Gjetr shell knows and does, with no platform in it: the link to the host and how it comes back,
//! what the pages follow, what the pages and the shell say to each other, and the terminal streams.
//!
//! It opens no socket, starts no thread and reads no clock. A shell tells it what happened and does what
//! [`Core::poll`] says:
//!
//! 1. [`Core::tick`] with the time (Unix milliseconds) before each batch of events; it answers when it wants
//!    to be woken next.
//! 2. The events: [`wire`](Core::wire), [`page_said`](Core::page_said), [`term`](Core::term), …
//! 3. [`Core::poll`] until it is empty.
//!
//! Nothing here fails outwards: what goes wrong is a [`Link::problem`], a [`TermState`] or an answer to a page.
//! The rules are those of the Swift and Kotlin shells, held to the same fixtures.
mod alerts;
pub mod bridge;
pub mod call;
pub mod frame;
pub mod keys;
mod prefs;
mod store;
mod terms;
pub mod theme;
mod usage;
mod wire;

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde_json::{Map, Value, json};

pub use alerts::Note;
use alerts::{Alerts, Around};
pub use bridge::{Answer, Ask};
use bridge::{Said, SubMessage};
use call::{Call, CallOut, Media, MediaIn, Peer, Stage, View, Why};
use frame::{Frame, FramePrefs, Side};
pub use prefs::Prefs;
use store::{Done, Store};
pub use terms::{Credit, TermIn, TermOut, TermState};
use terms::{Send, Terms};
use theme::{Applied, Desktop, Tables, TermColors};
pub use wire::{Broken, Endpoint, MAX_MESSAGE, SUBPROTOCOL};
use wire::{Control, Message, Parts};

/// Unix milliseconds.
pub type Ms = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PageId(u32);
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TermId(u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Grid {
    pub cols: u16,
    pub rows: u16,
}

/// Who this shell is to the host.
#[derive(Debug, Clone)]
pub struct App {
    /// `local`, `phone`: a device kind of the protocol.
    pub kind: String,
    pub device: String,
    pub name: String,
    pub version: String,
    /// Local time's distance from UTC in seconds, at a time.
    pub offset: fn(Ms) -> i64,
    /// The terminal engines the shell has, by name, the first the default. The settings offer them when there are two.
    pub engines: Vec<&'static str>,
    /// Another number each time the app starts: the names it gives its calls are never used again.
    pub seed: u64,
}

/// One of apps/ui's pages.
#[derive(Debug, Clone, PartialEq)]
pub enum Page {
    Agents,
    Workspace,
    Settings,
    Usage,
    /// The session of the agent in a terminal.
    Session {
        addr: String,
    },
}

impl Page {
    /// Its address under the pages' root, without the theme (the shell adds what `html` needs before it draws).
    pub fn path(&self) -> String {
        match self {
            Page::Agents => "agents.html?embed=1&live=1".into(),
            Page::Workspace => "workspace.html?embed=1&live=1".into(),
            Page::Settings => "settings.html?embed=1&live=1".into(),
            Page::Usage => "usage.html?embed=1&live=1".into(),
            Page::Session { addr } => {
                let plain = |b: u8| b.is_ascii_alphanumeric() || b"-._~".contains(&b);
                let addr: String = addr.bytes().map(|b| if plain(b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
                format!("native.html?embed=1&live=1&addr={addr}")
            }
        }
    }

    /// The side of the window a panel has.
    pub fn side(&self) -> Option<Side> {
        match self {
            Page::Workspace => Some(Side::Workspace),
            Page::Agents => Some(Side::Agents),
            _ => None,
        }
    }

    fn follows(&self) -> String {
        match self {
            Page::Session { addr } => json!({"kind": "session", "addr": addr}).to_string(),
            _ => store::WORKSPACE.into(),
        }
    }
}

/// What happened to the connection [`Out::Connect`] asked for.
pub enum WireIn<'a> {
    /// It is open: the host has taken the subprotocol.
    Up,
    /// One binary message.
    Bytes(&'a [u8]),
    /// It ended, or never opened. `code` is the WebSocket close code when there was one.
    Down { code: Option<u16>, reason: String },
}

/// What the shell is to do.
#[derive(Debug, PartialEq)]
pub enum Out {
    /// Open a WebSocket to the endpoint's `url` with [`SUBPROTOCOL`]. Any connection before it is over.
    Connect(Endpoint),
    /// One binary message.
    Send(Vec<u8>),
    /// Close the connection; nothing more is heard from it.
    Hangup {
        code: u16,
        reason: String,
    },
    /// Hand a text to a page's `gjetrBridge.onmessage`.
    Page(PageId, String),
    Term(TermId, TermOut),
    /// A page asks for something only the shell can do.
    Ask(PageId, Ask),
    /// [`Core::link`] is not what it was.
    Link,
    /// A terminal's facts changed (`term.info`): name, agent, whether it has a session.
    Info(String),
    /// The settings changed here: their file, whole ([`Core::settings`] reads it).
    Save(String),
    /// What applies is not what it was: [`Core::applied`], [`Core::term_colors`], a setting.
    Look,
    /// [`Core::frame`] is not what it was.
    Frame,
    Note(Note),
    /// Takes the notification of that id away.
    Unnote(String),
    /// What the agents wait for changed: [`Core::decidable`], [`Core::waiting`].
    Waiting,
    /// What the call's sound is to do.
    Media(Media),
    /// [`Core::call`] is not what it was. Each second while there is one, for its time.
    Call,
    /// What [`Core::ask`] asked for.
    Answer(AskId, Answer),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AskId(u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LinkState {
    #[default]
    Down,
    Connecting,
    Up,
}

impl LinkState {
    pub fn name(self) -> &'static str {
        match self {
            LinkState::Down => "down",
            LinkState::Connecting => "connecting",
            LinkState::Up => "up",
        }
    }
}

/// How the shell stands with the host, for what it draws itself.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Link {
    pub state: LinkState,
    pub host: Option<String>,
    pub version: Option<String>,
    /// Why there is no link, when it is something the reader must act on.
    pub problem: Option<String>,
}

const RETRY: [Ms; 4] = [1_000, 2_000, 5_000, 5_000];
const CONNECT_TIMEOUT: Ms = 10_000;
const PING: Ms = 10_000;
/// Kept as the shell names them: which there are is the shell's, and not known here.
const ENGINE: &str = "terminalEngine";
const CAPS: [&str; 8] = ["subs", "term", "session-markdown", "alerts", "usage", "voice", "calls", "park"];
/// The usage row's clock times and ages go on without the host.
const USAGE_AGAIN: Ms = 60_000;
/// Between a subscription of the core's own that the host ended and the next.
const FOLLOW_AGAIN: Ms = 5_000;
/// The core itself, among those who follow something.
const OWN: PageId = PageId(0);
const ALERTS: &str = r#"{"kind":"alerts"}"#;
const NOT_PAIRED: u16 = 4001;
const REPLACED: u16 = 4030;
const PROTOCOL_ERROR: u16 = 4400;
const AUTH_TIMEOUT: u16 = 4401;

/// What a shell page may ask the host.
const SHELL_REQUESTS: [&str; 3] = ["term.start", "term.stop", "term.mark"];

struct OpenPage {
    page: Page,
    ready: bool,
    /// The last of each kind of state message, so that the same is not sent twice.
    last: BTreeMap<&'static str, String>,
    /// Dictations it started on the host and has not ended.
    takes: BTreeSet<String>,
}

struct Request {
    from: From,
    until: Ms,
}

/// Who asked the host.
enum From {
    /// A page, and its name for it.
    Page(PageId, String),
    Shell(AskId),
    Nobody,
}

/// Where the connection is. Only one place says it, so the parts cannot disagree.
enum Conn {
    None,
    Retry {
        at: Ms,
    },
    /// Asked for; the hello goes when it opens, and the welcome must come in time.
    Opening {
        until: Ms,
    },
    Open {
        welcomed: bool,
        until: Ms,
        heard: bool,
        parts: Parts,
    },
}

pub struct Core {
    app: App,
    now: Ms,
    host: Option<Endpoint>,
    front: bool,
    conn: Conn,
    attempt: usize,
    link: Link,
    lines: Vec<Value>,
    settings: Map<String, Value>,
    /// The host's `usage`, and when it came.
    usage: Option<(Map<String, Value>, Ms)>,
    usage_again: Ms,
    alerts: Alerts,
    follow_again: Option<Ms>,
    /// The answers on their way: which request each is for.
    deciding: BTreeMap<AskId, String>,
    call: Call,
    /// The sound devices there are: null until asked for.
    devices: Value,
    /// The second of the call last told.
    call_second: u64,
    /// The window is the one the reader looks at.
    looking: bool,
    width: i32,
    placed: Frame,
    current: Option<String>,
    prefs: Prefs,
    tables: Tables,
    desktop: Desktop,
    applied: Applied,
    infos: BTreeMap<String, Map<String, Value>>,
    pages: BTreeMap<PageId, OpenPage>,
    store: Store,
    terms: Terms,
    requests: BTreeMap<String, Request>,
    count: u32,
    out: VecDeque<Out>,
}

impl Core {
    /// `tables` are the themes there are ([`Tables::read`]).
    pub fn new(app: App, tables: Tables) -> Core {
        let (prefs, desktop) = (Prefs::default(), Desktop::default());
        let mut core = Core {
            deciding: BTreeMap::new(),
            call: Call::new(app.seed),
            devices: Value::Null,
            call_second: 0,
            app,
            usage: None,
            usage_again: 0,
            alerts: Alerts::default(),
            follow_again: None,
            looking: false,
            width: 0,
            placed: Frame::of(0, &FramePrefs::default()),
            applied: theme::apply(&prefs, &tables, &desktop),
            prefs,
            tables,
            desktop,
            now: 0,
            host: None,
            front: false,
            conn: Conn::None,
            attempt: 0,
            link: Link::default(),
            lines: vec![],
            settings: Map::new(),
            current: None,
            infos: BTreeMap::new(),
            pages: BTreeMap::new(),
            store: Store::default(),
            terms: Terms::default(),
            requests: BTreeMap::new(),
            count: 0,
            out: VecDeque::new(),
        };
        core.store.follow(0, ALERTS, OWN);
        core
    }

    pub fn poll(&mut self) -> Option<Out> {
        self.out.pop_front()
    }

    pub fn link(&self) -> &Link {
        &self.link
    }

    /// The host's facts about a terminal the shell shows: `name`, `agent`, `session`, `live`, …
    pub fn info(&self, addr: &str) -> Option<&Map<String, Value>> {
        self.infos.get(addr)
    }

    /// What a line of the host is called.
    pub fn line_title(&self, id: &str) -> Option<String> {
        self.lines.iter().find(|l| l["id"] == id)?["title"].as_str().map(str::to_owned)
    }

    // ---------- time ----------

    pub fn tick(&mut self, now: Ms) -> Option<Ms> {
        self.now = now;
        let mut wake = match self.conn {
            Conn::Retry { at } if now >= at => self.connect(),
            Conn::Opening { until } | Conn::Open { welcomed: false, until, .. } if now >= until => {
                self.hangup(1000, "no answer");
                self.over("The host did not answer.".into(), None)
            }
            Conn::Open { welcomed: true, until, heard: false, .. } if now >= until => {
                self.hangup(1000, "no pong");
                self.over("The host stopped answering.".into(), None)
            }
            Conn::Open { welcomed: true, ref mut until, ref mut heard, .. } if now >= *until => {
                (*until, *heard) = (now + PING, false);
                self.put("ping", None);
                Some(now + PING)
            }
            Conn::Retry { at } => Some(at),
            Conn::Opening { until } | Conn::Open { until, .. } => Some(until),
            Conn::None => None,
        };
        let mut sooner = |at: Option<Ms>| wake = [wake, at].into_iter().flatten().min();
        sooner(self.terms.tick(now));
        self.flush_terms();
        sooner(self.call.tick(now));
        self.flush_call();
        if let Some(since) = self.call.view().call.map(|c| c.since) {
            // Its time goes on without the host.
            let second = now.saturating_sub(since.unwrap_or(now)) / 1000;
            if self.call_second != second {
                self.call_second = second;
                self.call_changed();
            }
            sooner(since.map(|at| at + (second + 1) * 1000));
        }
        let (done, at) = self.store.tick(now);
        sooner(at);
        self.apply(done);
        let late: Vec<String> = self.requests.iter().filter(|(_, r)| now >= r.until).map(|(rid, _)| rid.clone()).collect();
        for rid in late {
            self.answer(&rid, Answer::refused("timeout", "The host did not answer."));
        }
        sooner(self.requests.values().map(|r| r.until).min());
        if self.follow_again.is_some_and(|at| now >= at) {
            self.follow_again = None;
            let done = self.store.follow(now, ALERTS, OWN);
            self.apply(done);
        }
        sooner(self.follow_again);
        if self.usage.is_some() && self.pages.values().any(|p| p.ready) {
            if now >= self.usage_again {
                self.usage_again = now + USAGE_AGAIN;
                self.tell_worlds();
            }
            sooner(Some(self.usage_again));
        }
        wake
    }

    // ---------- the link ----------

    /// The host to follow, or none. What was held of another host goes, and its pages follow anew.
    pub fn pair(&mut self, to: Option<Endpoint>) {
        if self.host == to {
            return;
        }
        if self.host.is_some() {
            self.voice_act("hangUp");
            self.call.forget();
            self.current = None;
            // Until the new one says what it has, a panel would show the old one's agents under its name.
            let gone = || bridge::SubMessage { head: Map::from_iter([("t".into(), "sub.end".into())]), body: String::new() };
            for id in self.ready_pages() {
                self.tell(id, bridge::sub(&gone()));
            }
        }
        self.moved(to);
    }

    /// The same host is somewhere else now, as when it has started again.
    pub fn moved(&mut self, to: Option<Endpoint>) {
        if self.host == to {
            return;
        }
        let had = self.host.is_some();
        self.host = to;
        self.stop();
        self.link = Link::default();
        if had {
            self.usage = None;
            let old = self.alerts.clear();
            self.out.extend(old.into_iter().map(Out::Unnote));
            self.store.clear();
            self.store.follow(self.now, ALERTS, OWN);
            self.infos.clear();
            self.lines.clear();
            for id in self.ready_pages() {
                self.follow(id);
            }
        }
        self.attempt = 0;
        if self.front {
            self.connect();
        }
        self.link_changed();
    }

    /// The link is kept up while the app is in front. Coming to the front tries at once.
    pub fn front(&mut self, yes: bool) {
        self.front = yes;
        if !yes {
            self.stop();
            self.link_changed();
        } else if matches!(self.conn, Conn::None | Conn::Retry { .. }) {
            self.attempt = 0;
            self.connect();
        }
    }

    fn stop(&mut self) {
        if matches!(self.conn, Conn::Opening { .. } | Conn::Open { .. }) {
            self.hangup(1000, "closed");
        }
        self.gone();
        self.conn = Conn::None;
        self.link.state = LinkState::Down;
    }

    fn connect(&mut self) -> Option<Ms> {
        let Some(host) = self.host.clone().filter(|_| self.front) else {
            self.conn = Conn::None;
            return None;
        };
        let until = self.now + CONNECT_TIMEOUT;
        self.conn = Conn::Opening { until };
        self.out.push_back(Out::Connect(host));
        self.link.state = LinkState::Connecting;
        self.link_changed();
        Some(until)
    }

    fn hangup(&mut self, code: u16, reason: &str) {
        self.out.push_back(Out::Hangup { code, reason: reason.into() });
    }

    pub fn wire(&mut self, event: WireIn) {
        match (event, &mut self.conn) {
            (WireIn::Up, Conn::Opening { until }) => {
                self.conn = Conn::Open { welcomed: false, until: *until, heard: true, parts: Parts::default() };
                let app = &self.app;
                let mut hello = json!({
                    "token": self.host.as_ref().map(Endpoint::token),
                    "device": {"kind": app.kind, "name": app.device.chars().take(100).collect::<String>()},
                    "app": {"name": app.name, "version": app.version},
                    "caps": CAPS,
                });
                let held = self.store.hello();
                if !held.is_empty() {
                    hello["subs"] = held.into();
                }
                self.put("hello", Some(hello));
                for addr in self.watched() {
                    self.put("term.watch", Some(json!({"addr": addr, "on": true})));
                }
            }
            (WireIn::Bytes(b), Conn::Open { heard, parts, .. }) => {
                *heard = true;
                let read = match wire::decode(b) {
                    Ok(Message::Control(c)) => parts.add(c),
                    Ok(Message::Term { stream, kind, payload }) => {
                        self.terms.frame(stream, kind, payload);
                        return self.flush_terms();
                    }
                    Ok(Message::Pipe { .. }) => Ok(None),
                    Err(e) => Err(e),
                };
                match read {
                    Ok(Some(m)) => self.control(m),
                    Ok(None) => {}
                    Err(Broken(why)) => {
                        self.hangup(PROTOCOL_ERROR, &why.chars().take(100).collect::<String>());
                        self.over(format!("The host sent something this app cannot read: {why}."), None);
                    }
                }
            }
            (WireIn::Down { code, reason }, Conn::Opening { .. } | Conn::Open { .. }) => {
                self.over(reason, code);
            }
            // From a connection already given up.
            _ => {}
        }
    }

    /// The connection is over: what hung on it fails, and it is tried again unless that would do harm.
    fn over(&mut self, reason: String, code: Option<u16>) -> Option<Ms> {
        let welcomed = matches!(self.conn, Conn::Open { welcomed: true, .. });
        self.gone();
        self.link.state = LinkState::Down;
        let (problem, again) = match code {
            Some(NOT_PAIRED) if !welcomed => (Some("The host does not know this device. Pair it again.".into()), false),
            Some(AUTH_TIMEOUT) if !welcomed => (Some("The host does not speak protocol 3 yet. Update it.".into()), true),
            // Trying again would take it back, and the two would push each other off.
            Some(REPLACED) => (Some("Another app with this pairing took over the link.".into()), false),
            _ => (Some(reason).filter(|r| !r.is_empty()), true),
        };
        self.link.problem = problem;
        let at = self.now + RETRY[self.attempt.min(RETRY.len() - 1)];
        self.attempt += 1;
        self.conn = if again { Conn::Retry { at } } else { Conn::None };
        self.link_changed();
        again.then_some(at)
    }

    /// What hung on the connection.
    fn gone(&mut self) {
        self.terms.link(self.now, None);
        self.flush_terms();
        self.call.down(self.now);
        self.flush_call();
        for rid in self.requests.keys().cloned().collect::<Vec<_>>() {
            self.answer(&rid, Answer::refused("link-lost", "Lost the host."));
        }
    }

    /// A shell message; false when there is no connection to send it on.
    fn put(&mut self, t: &str, body: Option<Value>) -> bool {
        self.put_with(Map::from_iter([("t".into(), t.into())]), body.map(|b| b.to_string()).unwrap_or_default())
    }

    fn put_with(&mut self, header: Map<String, Value>, body: String) -> bool {
        let Conn::Open { .. } = self.conn else {
            return false;
        };
        let Ok(parts) = wire::encode(&header, body.as_bytes()) else {
            return false;
        };
        self.out.extend(parts.into_iter().map(Out::Send));
        true
    }

    fn control(&mut self, m: Control) {
        match m.t() {
            "welcome" => {
                let body = m.object();
                let b = Value::Object(body.clone());
                let Conn::Open { welcomed, until, .. } = &mut self.conn else {
                    return;
                };
                (*welcomed, *until) = (true, self.now + PING);
                self.attempt = 0;
                let text = |v: &Value| v.as_str().map(str::to_owned);
                self.link =
                    Link { state: LinkState::Up, host: text(&b["host"]["name"]), version: text(&b["host"]["version"]), problem: None };
                self.lines = b["snapshot"]["lines"].as_array().cloned().unwrap_or_default();
                let term = b["caps"].as_array().is_some_and(|c| c.iter().any(|c| c == "term"));
                self.terms.link(self.now, Some(term));
                self.flush_terms();
                self.call.welcome(self.now, &body);
                self.flush_call();
                self.link_changed();
            }
            "lines" => {
                self.lines = m.object().remove("lines").and_then(|l| l.as_array().cloned()).unwrap_or_default();
                self.tell_worlds();
            }
            "host.settings" => {
                self.settings = m.object();
                self.tell_worlds();
            }
            "usage" => {
                self.usage = Some((m.object(), self.now));
                self.usage_again = self.now + USAGE_AGAIN;
                self.tell_worlds();
            }
            // Answers to what goes as a message of its own rather than as a `req`.
            "session.answered" | "claude.hook.state" | "ack" => {
                let mut body = m.object();
                if let Some(Value::String(id)) = body.remove("reqId") {
                    self.answer(&id, Answer { code: None, body: Value::Object(body).to_string() });
                }
            }
            "sub.snap" | "sub.patch" | "sub.end" => {
                let done = self.store.take(m);
                self.apply(done);
            }
            "rep" => {
                let answer = Answer { code: m.str("code").map(str::to_owned), body: m.text() };
                if let Some(rid) = m.str("rid") {
                    self.answer(rid, answer);
                }
            }
            "term.info" => {
                let info = m.object();
                let Some(addr) = info.get("addr").and_then(Value::as_str).map(str::to_owned) else {
                    return;
                };
                let live = info.get("live") == Some(&Value::Bool(true));
                self.infos.insert(addr.clone(), info);
                if live {
                    self.terms.live(self.now, &addr);
                    self.flush_terms();
                }
                self.tell_sessions(&addr);
                self.out.push_back(Out::Info(addr));
            }
            "term.attached" => self.with_terms(|t| t.attached(&m.object())),
            "term.closed" => self.with_terms(|t| t.closed(&m.object())),
            "error" => {
                let e = m.object();
                let text = |name: &str| e.get(name).and_then(Value::as_str);
                match text("reqId").filter(|id| self.requests.contains_key(*id)).map(str::to_owned) {
                    Some(id) => {
                        let no = Answer::refused(text("code").unwrap_or("error"), text("message").unwrap_or("The host said no."));
                        self.answer(&id, no);
                    }
                    None if self.call.message(self.now, "error", &e) => self.flush_call(),
                    None => self.with_terms(|t| t.refused(&e)),
                }
            }
            t if t == "event" || t.starts_with("call.") => {
                self.call.message(self.now, t, &m.object());
                self.flush_call();
            }
            "ping" => drop(self.put_with(Map::from_iter([("t".into(), "pong".into())]), m.text())),
            _ => {}
        }
    }

    // ---------- terminals ----------

    pub fn open_term(&mut self, addr: &str, grid: Grid) -> TermId {
        self.count += 1;
        let id = TermId(self.count);
        let known = self.watched().contains(addr);
        self.terms.open(self.now, id, addr, grid);
        self.watch(addr, known);
        self.flush_terms();
        id
    }

    pub fn term(&mut self, id: TermId, event: TermIn) {
        let addr = self.terms.addr(id).filter(|_| event == TermIn::Close).map(str::to_owned);
        self.terms.happened(id, event);
        self.flush_terms();
        if let Some(addr) = addr {
            self.unwatch(&addr);
        }
    }

    fn with_terms(&mut self, f: impl FnOnce(&mut Terms)) {
        f(&mut self.terms);
        self.flush_terms();
    }

    fn flush_terms(&mut self) {
        for s in std::mem::take(&mut self.terms.send) {
            match s {
                Send::Shell(t, body) => drop(self.put(t, Some(body))),
                Send::Frame(b) if matches!(self.conn, Conn::Open { .. }) => self.out.push_back(Out::Send(b)),
                Send::Frame(_) => {}
            }
        }
        self.out.extend(std::mem::take(&mut self.terms.out));
    }

    /// The terminals whose facts someone here draws from.
    fn watched(&self) -> BTreeSet<String> {
        let current = self.current.as_deref().and_then(|c| c.strip_prefix("term:")).map(str::to_owned);
        let sessions = self.pages.values().filter_map(|p| match &p.page {
            Page::Session { addr } => Some(addr.clone()),
            _ => None,
        });
        self.terms.addrs().chain(sessions).chain(current).collect()
    }

    fn watch(&mut self, addr: &str, known: bool) {
        if !known {
            self.put("term.watch", Some(json!({"addr": addr, "on": true})));
        }
    }

    fn unwatch(&mut self, addr: &str) {
        if !self.watched().contains(addr) {
            self.infos.remove(addr);
            self.put("term.watch", Some(json!({"addr": addr, "on": false})));
        }
    }

    // ---------- the call ----------

    /// The call there is, or how the last one ended.
    pub fn call(&self) -> View<'_> {
        self.call.view()
    }

    /// The call as a strip draws it: `{lineId, state, time, elsewhere, caption}`, or null.
    pub fn voice(&self) -> Value {
        self.call.voice(self.now, self.current_line().as_deref())
    }

    /// The line of what is in the middle, when it can be called.
    fn current_line(&self) -> Option<String> {
        let c = self.current.as_deref()?;
        match c.strip_prefix("term:") {
            Some(addr) => self.infos.get(addr)?.get("lineId")?.as_str().map(str::to_owned),
            None => c.strip_prefix("line:").map(str::to_owned),
        }
    }

    fn chief(&self) -> impl Iterator<Item = &str> {
        self.lines.iter().filter(|l| l["kind"] == "cos").filter_map(|l| l["id"].as_str())
    }

    /// The line that is called when no other is named: the one in the middle, else the Chief of Staff.
    pub fn callable(&self) -> Option<String> {
        self.current_line().or_else(|| self.chief().next().map(str::to_owned))
    }

    /// What the panels know a line by.
    pub fn line_key(&self, line: &str) -> String {
        match line.strip_prefix("hc:") {
            Some(addr) => format!("term:{addr}"),
            None => format!("line:{line}"),
        }
    }

    /// The Chief of Staff's own terminal on this line, while it runs one.
    pub fn line_terminal(&self, line: &str) -> Option<String> {
        self.store.terminal_on(line)
    }

    /// The Chief of Staff's line that this terminal is on: it is to be shown there.
    pub fn line_of(&self, addr: &str) -> Option<String> {
        self.chief().find(|line| self.line_terminal(line).as_deref() == Some(addr)).map(str::to_owned)
    }

    /// What to call the one on a line.
    pub fn line_name(&self, line: &str) -> String {
        let of = |addr| self.infos.get(addr)?.get("name")?.as_str().map(str::to_owned);
        self.line_title(line).or_else(|| of(line.strip_prefix("hc:")?)).unwrap_or_else(|| line.to_owned())
    }

    /// Whether the panel of the agents shows the call already, on the Chief of Staff's row.
    pub fn call_in_panel(&self) -> bool {
        let chief = |line: &str| self.chief().any(|id| id == line);
        self.placed.place(Side::Agents).docked() && self.call.view().call.is_some_and(|c| chief(&c.line))
    }

    /// Calls a line of the host, after hanging up on another, or brings its parked call's voice back.
    pub fn dial(&mut self, line: &str) {
        let here = self.call.view().call.is_some_and(|c| c.line == line);
        self.with_call(|c, now| if here { c.resume(now, Why::Tap) } else { c.dial(now, line) });
    }

    /// What the strip's buttons do: `mute`, `hold` and `hangUp`. To hold a parked call would be to wait for what
    /// waits already, so there the button brings its voice back.
    pub fn voice_act(&mut self, act: &str) {
        let Some((muted, held, parked)) = self.call.view().call.map(|c| (c.muted, c.held, c.stage == Stage::Parked)) else { return };
        self.with_call(|c, now| match act {
            "mute" => c.mute(now, !muted),
            "hold" if parked && !held => drop(c.resume(now, Why::Tap)),
            "hold" => c.hold(now, !held),
            "hangUp" => c.hang_up(now),
            _ => {}
        });
    }

    /// What the sound did.
    pub fn media(&mut self, peer: Peer, event: MediaIn) {
        self.with_call(|c, now| c.media(now, peer, event));
    }

    /// Someone started to talk to the parked call.
    pub fn spoken(&mut self) {
        self.with_call(|c, now| c.spoken(now));
    }

    /// The microphones and speakers there are, by the names the desktop has for them.
    pub fn devices(&mut self, mics: Vec<String>, speakers: Vec<String>) {
        let devices = json!({"mics": mics, "speakers": speakers});
        if self.devices != devices {
            self.devices = devices;
            self.looked();
        }
    }

    fn with_call<T>(&mut self, f: impl FnOnce(&mut Call, Ms) -> T) -> T {
        let t = f(&mut self.call, self.now);
        self.flush_call();
        t
    }

    fn flush_call(&mut self) {
        for (t, body) in std::mem::take(&mut self.call.send) {
            self.put(t, Some(body));
        }
        for o in std::mem::take(&mut self.call.out) {
            match o {
                CallOut::Media(m) => self.out.push_back(Out::Media(m)),
                CallOut::View => self.call_changed(),
            }
        }
    }

    fn call_changed(&mut self) {
        self.out.push_back(Out::Call);
        for id in self.ready_pages() {
            self.tell_panel(id);
        }
    }

    // ---------- pages ----------

    pub fn open_page(&mut self, page: Page) -> PageId {
        self.count += 1;
        let id = PageId(self.count);
        let watched = self.watched();
        if let Page::Session { addr } = &page {
            self.watch(addr, watched.contains(addr));
        }
        self.pages.insert(id, OpenPage { page, ready: false, last: BTreeMap::new(), takes: BTreeSet::new() });
        id
    }

    pub fn close_page(&mut self, id: PageId) {
        let Some(p) = self.pages.remove(&id) else {
            return;
        };
        self.store.leave(self.now, id);
        for take in p.takes {
            self.request(From::Nobody, json!({"t": "voice.take.cancel", "take": take}).to_string(), 5_000);
        }
        if let Page::Session { addr } = p.page {
            self.unwatch(&addr);
        }
    }

    /// What is in the middle (`term:t7`), for the panels to mark.
    pub fn show(&mut self, key: Option<&str>) {
        let before = self.watched();
        let old = std::mem::replace(&mut self.current, key.map(str::to_owned));
        for addr in self.watched().difference(&before) {
            self.watch(addr, false);
        }
        if let Some(addr) = old.as_deref().and_then(|c| c.strip_prefix("term:")) {
            self.unwatch(addr);
        }
        self.tell_worlds();
    }

    // ---------- settings and theme ----------

    /// The settings from their file: at the start, and when someone has edited it.
    pub fn settings(&mut self, prefs: Prefs) {
        if self.prefs != prefs {
            self.prefs = prefs;
            self.looked();
        }
    }

    /// What the desktop says about itself changed: its theme, its corners, its font.
    pub fn desktop(&mut self, d: Desktop) {
        if self.desktop != d {
            self.desktop = d;
            self.looked();
        }
    }

    /// A setting, from a page or a key. False when it is not one, or cannot be that.
    pub fn set(&mut self, name: &str, value: Option<Value>) -> bool {
        if name == ENGINE {
            let holds = value.as_ref().is_none_or(|v| self.app.engines.iter().any(|e| v == *e));
            if holds {
                self.keep(ENGINE, value.unwrap_or_default());
                self.looked();
            }
            return holds;
        }
        let before = self.prefs.clone();
        let took = self.prefs.set(name, value, &self.tables);
        if self.prefs != before {
            self.out.push_back(Out::Save(self.prefs.text()));
            self.looked();
        }
        took
    }

    /// Something the shell keeps for itself in the same file: a panel's width.
    pub fn keep(&mut self, name: &str, value: Value) {
        if *self.prefs.own(name) != value {
            self.prefs.set_own(name, value);
            self.out.push_back(Out::Save(self.prefs.text()));
        }
    }

    /// The terminal engine the reader wants, of those there are.
    pub fn engine(&self) -> Option<&'static str> {
        let wanted = self.prefs.own(ENGINE).as_str();
        let all = &self.app.engines;
        all.iter().find(|e| Some(**e) == wanted).or(all.first()).copied()
    }

    pub fn setting(&self, name: &str) -> Value {
        self.prefs.get(name, &self.tables)
    }

    pub fn kept(&self, name: &str) -> &Value {
        self.prefs.own(name)
    }

    /// The settings in the file that cannot be what they say there.
    pub fn refused(&self) -> Vec<&'static str> {
        self.prefs.refused(&self.tables)
    }

    pub fn applied(&self) -> &Applied {
        &self.applied
    }

    /// A role of the theme that applies (`surface`), as a CSS colour.
    pub fn color(&self, role: &str) -> Option<&str> {
        self.applied.color(role, &self.tables, &self.desktop)
    }

    /// The sheet of the desktop's own theme when it applies: no page has it bundled.
    pub fn sheet(&self) -> Option<String> {
        self.applied.sheet(&self.desktop)
    }

    /// The desktop's font of one width.
    pub fn mono(&self) -> Option<&str> {
        self.desktop.mono.as_deref()
    }

    pub fn term_colors(&self) -> Option<TermColors> {
        self.applied.terminal(&self.prefs, &self.tables, &self.desktop)
    }

    fn looked(&mut self) {
        self.applied = theme::apply(&self.prefs, &self.tables, &self.desktop);
        self.out.push_back(Out::Look);
        let music = [self.prefs.on("holdMusic"), self.prefs.on("holdMusicWorking")];
        let listens = self.prefs.on("callWake");
        self.with_call(|c, now| {
            c.music(now, music[0], music[1]);
            c.listens(now, listens);
        });
        self.place();
        self.tell_worlds();
    }

    // ---------- the frame ----------

    /// The window's width now.
    pub fn width(&mut self, width: i32) {
        if self.width != width {
            self.width = width;
            self.place();
        }
    }

    /// Where the panels are.
    pub fn frame(&self) -> &Frame {
        &self.placed
    }

    /// Where they would be in a window of that width.
    pub fn frame_at(&self, width: i32) -> Frame {
        Frame::of(width, &self.picks())
    }

    fn picks(&self) -> FramePrefs {
        FramePrefs::read(self.prefs.own("frame"))
    }

    /// Docks a panel, or lets it lie over the middle, by its pin or a key.
    pub fn pin(&mut self, side: Side) {
        let picks = self.placed.pin(&self.picks(), side);
        self.keep("frame", picks.write());
        self.place();
    }

    /// A docked panel's seam has been dragged to give it that width. It is kept once `done`. Returns the width it gets.
    pub fn drag(&mut self, side: Side, to: f64, done: bool) -> i32 {
        let width = self.placed.drag(self.width, side, to);
        if done {
            let mut picks = self.picks();
            picks.width[side as usize] = width;
            self.keep("frame", picks.write());
            self.place();
        }
        width
    }

    fn place(&mut self) {
        let placed = self.frame_at(self.width);
        if self.placed != placed {
            self.placed = placed;
            self.out.push_back(Out::Frame);
        }
        for id in self.ready_pages() {
            self.tell_panel(id);
        }
    }

    fn tell_panel(&mut self, id: PageId) {
        if let Some(side) = self.pages[&id].page.side() {
            self.state(id, "panel", bridge::panel(self.placed.pin_offer(side), self.voice()));
        }
    }

    // ---------- what waits for the reader ----------

    /// Whether the window is the one the reader looks at: nothing is notified about the agent shown there.
    pub fn looking(&mut self, yes: bool) {
        self.looking = yes;
    }

    /// Whether what an agent waits on can be answered with yes or no.
    pub fn decidable(&self, addr: &str) -> bool {
        self.alerts.decidable(addr).is_some()
    }

    /// How many agents wait for the reader.
    pub fn waiting(&self) -> usize {
        self.alerts.waiting()
    }

    /// Answers an agent's request: the one named, or without a name the one that has stood there for the reader to
    /// see. [`Out::Answer`] says how it went. Else a sentence on why nothing was answered.
    pub fn decide(&mut self, addr: &str, named: Option<&str>, allow: bool) -> Result<AskId, &'static str> {
        let now = self.alerts.decidable(addr).filter(|r| named.is_none_or(|n| n == *r));
        let request = now.ok_or("It no longer waits for that answer.")?.to_owned();
        if named.is_none() && !self.alerts.seen(&request, self.now) {
            return Err("It just asked something new. Have a look first.");
        }
        if self.link.state != LinkState::Up {
            return Err("The host is not connected.");
        }
        self.alerts.answered(&request, true);
        let body = json!({"addr": addr, "requestId": request, "decision": if allow { "approve" } else { "deny" }});
        let id = self.new_ask();
        self.deciding.insert(id, request);
        self.message("term.decide", body, From::Shell(id), 20_000);
        Ok(id)
    }

    /// How a decision went. One that was not given can be given again.
    fn decided(&mut self, id: AskId, mut a: Answer) -> Answer {
        let Some(request) = self.deciding.remove(&id) else { return a };
        let said: Value = serde_json::from_str(&a.body).unwrap_or_default();
        if a.code.is_none() && said["ok"] == false {
            a = Answer::refused("refused", said["error"].as_str().unwrap_or("The agent did not take the answer."));
        }
        if a.code.is_some() {
            self.alerts.answered(&request, false);
            self.out.push_back(Out::Waiting);
        }
        a
    }

    fn alerted(&mut self, m: &SubMessage) {
        if m.head.get("t").is_some_and(|t| t == "sub.end") {
            self.follow_again = Some(self.now + FOLLOW_AGAIN);
            return;
        }
        let Ok(set) = serde_json::from_str::<Map<String, Value>>(&m.body) else { return };
        let local = self.now as i64 / 1000 + (self.app.offset)(self.now);
        let around = Around {
            prefs: &self.prefs,
            looking: self.current.as_deref().and_then(|c| c.strip_prefix("term:")).filter(|_| self.looking),
            in_call: self.call.view().call.is_some(),
            now: self.now,
            minute: (local.rem_euclid(86_400) / 60) as u32,
        };
        let c = self.alerts.next(&set, &around);
        self.out.extend(c.gone.into_iter().map(Out::Unnote));
        self.out.extend(c.show.into_iter().map(Out::Note));
        self.out.push_back(Out::Waiting);
        for (addr, name) in c.finished {
            let others = |p: &OpenPage| matches!(&p.page, Page::Session { addr: a } if *a != addr);
            let to: Vec<PageId> = self.pages.iter().filter(|(_, p)| p.ready && others(p)).map(|(id, _)| *id).collect();
            for id in to {
                self.tell(id, bridge::finished(&addr, &name));
            }
        }
    }

    // ---------- the host, for the shell ----------

    fn new_ask(&mut self) -> AskId {
        self.count += 1;
        AskId(self.count)
    }

    /// Asks the host something for the shell itself: a request as the pages make them (`{"t": "session.readImage", …}`).
    pub fn ask(&mut self, body: Value, wait: Ms) -> AskId {
        let id = self.new_ask();
        self.request(From::Shell(id), body.to_string(), wait);
        id
    }

    /// The shell's own answer to a page that asked it for something ([`Ask::Http`]).
    pub fn reply(&mut self, page: PageId, id: &str, answer: &Answer) {
        self.tell(page, bridge::reply(id, answer));
    }

    // ---------- the pages ----------

    /// Tells a page something of [`bridge`]: `focus`, `step`, `back`, `panel`.
    pub fn tell(&mut self, page: PageId, message: String) {
        if self.pages.get(&page).is_some_and(|p| p.ready) {
            self.out.push_back(Out::Page(page, message));
        }
    }

    pub fn page_said(&mut self, id: PageId, text: &str) {
        let Some(said) = bridge::read(text) else {
            return;
        };
        let Some(p) = self.pages.get_mut(&id) else {
            return;
        };
        match said {
            Said::Ready => {
                p.ready = true;
                p.last.clear();
                self.tell_state(id);
                self.follow(id);
            }
            Said::Resync => self.follow(id),
            Said::Ask(Ask::Set { name, value }) => {
                self.set(&name, value);
            }
            Said::Ask(Ask::Pin) => {
                if let Some(side) = p.page.side() {
                    self.pin(side);
                }
            }
            Said::Ask(Ask::Voice(act)) => match self.call.view().call.map(|c| self.line_key(&c.line)) {
                Some(key) if act == "open" => self.out.push_back(Out::Ask(id, Ask::Open(key))),
                _ => self.voice_act(&act),
            },
            Said::Ask(ask) => self.out.push_back(Out::Ask(id, ask)),
            Said::Unknown { id: Some(req) } => {
                let no = Answer::refused("unsupported", "This app does not do that yet.");
                self.out.push_back(Out::Page(id, bridge::reply(&req, &no)));
            }
            Said::Unknown { id: None } => {}
            Said::Request { id: req, body } => self.asked(id, req, body),
        }
    }

    fn asked(&mut self, id: PageId, req: String, mut body: Map<String, Value>) {
        let t = body.get("t").and_then(Value::as_str).unwrap_or_default().to_owned();
        let p = self.pages.get_mut(&id).expect("it just spoke");
        let own = |a: Answer| Out::Page(id, bridge::reply(&req, &a));
        if let Page::Session { addr } = &p.page {
            // The Chief of Staff is written to as it is spoken to: by its line.
            if t == "session.prompt" && self.lines.iter().any(|l| l["id"] == addr.as_str()) {
                let (line, text) = (addr.clone(), body.get("text").and_then(Value::as_str).unwrap_or_default().to_owned());
                let sent = self.with_call(|c, now| c.send_text(now, &line, &text));
                let no = || Answer::refused("link-lost", "The host is not connected.");
                return self.out.push_back(own(if sent { Answer { code: None, body: "{}".into() } } else { no() }));
            }
            if let Some(take) = body.get("take").and_then(Value::as_str) {
                match t.as_str() {
                    "voice.take.start" => drop(p.takes.insert(take.into())),
                    "voice.take.finish" | "voice.take.cancel" => drop(p.takes.remove(take)),
                    _ => {}
                }
            }
        } else if t == "host.setting" && p.page == Page::Settings {
            // What it is now comes back in the prefs, by `host.settings`.
            body.remove("t");
            return self.message("host.setting", Value::Object(body), From::Page(id, req), 20_000);
        } else if t == "claude.hook" {
            body.remove("t");
            return self.message("claude.hook", Value::Object(body), From::Page(id, req), 60_000);
        } else if !SHELL_REQUESTS.contains(&t.as_str()) {
            return self.out.push_back(own(Answer::refused("unsupported", &format!("A shell page cannot ask for {t}."))));
        }
        let wait = match t.as_str() {
            "term.start" => 35_000,
            // Claude writes the take out first; the page sets its own wait.
            "voice.take.finish" => 25 * 60_000,
            _ => 20_000,
        };
        self.request(From::Page(id, req), Value::Object(body).to_string(), wait);
    }

    /// A message of its own that the host answers by its `reqId`.
    fn message(&mut self, t: &str, mut body: Value, from: From, wait: Ms) {
        self.count += 1;
        let id = format!("d{}", self.count);
        body["reqId"] = id.clone().into();
        self.requests.insert(id.clone(), Request { from, until: self.now + wait });
        let welcomed = matches!(self.conn, Conn::Open { welcomed: true, .. });
        if !welcomed || !self.put(t, Some(body)) {
            self.answer(&id, Answer::refused("link-lost", "The host is not connected."));
        }
    }

    fn request(&mut self, from: From, body: String, wait: Ms) {
        self.count += 1;
        let rid = format!("r{}", self.count);
        self.requests.insert(rid.clone(), Request { from, until: self.now + wait });
        let header = Map::from_iter([("t".into(), "req".into()), ("rid".into(), rid.clone().into())]);
        let welcomed = matches!(self.conn, Conn::Open { welcomed: true, .. });
        if !welcomed || !self.put_with(header, body) {
            self.answer(&rid, Answer::refused("link-lost", "The host is not connected."));
        }
    }

    fn answer(&mut self, rid: &str, a: Answer) {
        match self.requests.remove(rid).map(|r| r.from) {
            Some(From::Page(page, req)) => self.tell(page, bridge::reply(&req, &a)),
            Some(From::Shell(id)) => {
                let a = self.decided(id, a);
                self.out.push_back(Out::Answer(id, a));
            }
            Some(From::Nobody) | None => {}
        }
    }

    fn ready_pages(&self) -> Vec<PageId> {
        self.pages.iter().filter(|(_, p)| p.ready).map(|(id, _)| *id).collect()
    }

    fn follow(&mut self, id: PageId) {
        let Some(p) = self.pages.get(&id).filter(|p| p.ready) else {
            return;
        };
        if let Page::Session { .. } = p.page {
            self.out.push_back(Out::Page(id, bridge::opening()));
        }
        let what = p.page.follows();
        let done = self.store.follow(self.now, &what, id);
        self.apply(done);
    }

    fn apply(&mut self, done: Done) {
        for (header, body) in done.send {
            self.put_with(header, body);
        }
        for (page, m) in done.tell {
            if page == OWN {
                self.alerted(&m);
            } else {
                self.tell(page, bridge::sub(&m));
            }
        }
    }

    /// A state message goes when it differs from the last of its kind.
    fn state(&mut self, id: PageId, kind: &'static str, message: String) {
        let Some(p) = self.pages.get_mut(&id).filter(|p| p.ready) else {
            return;
        };
        if p.last.get(kind) != Some(&message) {
            p.last.insert(kind, message.clone());
            self.out.push_back(Out::Page(id, message));
        }
    }

    fn tell_state(&mut self, id: PageId) {
        let Some(p) = self.pages.get(&id) else { return };
        if let Page::Session { addr } = &p.page {
            let none = Map::new();
            let m = bridge::term(self.infos.get(addr).unwrap_or(&none), self.link.state == LinkState::Up);
            let look = self.applied.told(&self.desktop).to_string();
            self.state(id, "theme", look);
            return self.state(id, "term", m);
        }
        let l = &self.link;
        let usage = self.usage.as_ref().map(|(b, at)| usage::view(b, l.host.as_deref(), *at, self.now, &self.app.offset));
        let world = bridge::world(l.state.name(), l.host.as_deref(), self.current.as_deref(), &self.lines, usage, self.now);
        let mut prefs = self.applied.message(&self.prefs, &self.tables, &self.desktop);
        prefs.insert("version".into(), self.app.version.clone().into());
        prefs.insert(ENGINE.into(), self.engine().into());
        prefs.insert("engines".into(), self.app.engines.clone().into());
        prefs.insert("callDevices".into(), self.devices.clone());
        prefs.insert("v".into(), 1.into());
        prefs.insert("t".into(), "prefs".into());
        for (name, of) in [("requireTap", "requireTap"), ("parkAfter", "parkAfterSec")] {
            prefs.insert(name.into(), self.settings.get(of).cloned().unwrap_or_default());
        }
        prefs.insert("hostVersion".into(), l.version.clone().into());
        self.state(id, "world", world);
        self.state(id, "prefs", Value::Object(prefs).to_string());
        self.tell_panel(id);
    }

    fn tell_worlds(&mut self) {
        for id in self.ready_pages() {
            self.tell_state(id);
        }
    }

    fn tell_sessions(&mut self, addr: &str) {
        for id in self.ready_pages() {
            if matches!(&self.pages[&id].page, Page::Session { addr: a } if a == addr) {
                self.tell_state(id);
            }
        }
    }

    fn link_changed(&mut self) {
        self.out.push_back(Out::Link);
        self.tell_worlds();
    }
}

/// The fixtures every shell is held to.
#[cfg(test)]
mod fixtures {
    use std::path::PathBuf;

    fn at(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures").join(name)
    }
    pub fn text(name: &str) -> String {
        std::fs::read_to_string(at(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
    }
    pub fn json(name: &str) -> serde_json::Value {
        serde_json::from_str(&text(name)).unwrap()
    }
    pub fn names(dir: &str) -> Vec<String> {
        let files = std::fs::read_dir(at(dir)).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap());
        files.filter(|n| n.ends_with(".json")).collect()
    }
}
