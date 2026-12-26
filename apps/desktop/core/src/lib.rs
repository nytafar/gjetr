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
pub mod bridge;
pub mod call;
pub mod frame;
pub mod keys;
mod prefs;
mod store;
mod terms;
pub mod theme;
mod wire;

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde_json::{Map, Value, json};

pub use bridge::Ask;
use bridge::{Answer, Said};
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
}

/// One of apps/ui's pages.
#[derive(Debug, Clone, PartialEq)]
pub enum Page {
    Agents,
    Workspace,
    Settings,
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
            Page::Session { addr } => {
                let plain = |b: u8| b.is_ascii_alphanumeric() || b"-._~".contains(&b);
                let addr: String = addr.bytes().map(|b| if plain(b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
                format!("native.html?embed=1&live=1&addr={addr}")
            }
        }
    }

    fn follows(&self) -> String {
        match self {
            Page::Session { addr } => json!({"kind": "session", "addr": addr}).to_string(),
            _ => r#"{"kind":"workspace"}"#.into(),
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
}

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
const CAPS: [&str; 3] = ["subs", "term", "session-markdown"];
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
    /// The page that asked and its name for it; none for the core's own.
    from: Option<(PageId, String)>,
    until: Ms,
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
        Core {
            app,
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
        }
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
        let (done, at) = self.store.tick(now);
        sooner(at);
        self.apply(done);
        let late: Vec<String> = self.requests.iter().filter(|(_, r)| now >= r.until).map(|(rid, _)| rid.clone()).collect();
        for rid in late {
            self.answer(&rid, Answer::refused("timeout", "The host did not answer."));
        }
        sooner(self.requests.values().map(|r| r.until).min());
        wake
    }

    // ---------- the link ----------

    /// The host to follow, or none. What was held of another host goes, and its pages follow anew.
    pub fn pair(&mut self, to: Option<Endpoint>) {
        if self.host == to {
            return;
        }
        let had = self.host.is_some();
        self.host = to;
        self.stop();
        self.link = Link::default();
        if had {
            self.store.clear();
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
                let b = Value::Object(m.object());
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
            "error" => self.with_terms(|t| t.refused(&m.object())),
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
            self.request(None, json!({"t": "voice.take.cancel", "take": take}).to_string(), 5_000);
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
        self.tell_worlds();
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
        if let Page::Session { .. } = p.page {
            if let Some(take) = body.get("take").and_then(Value::as_str) {
                match t.as_str() {
                    "voice.take.start" => drop(p.takes.insert(take.into())),
                    "voice.take.finish" | "voice.take.cancel" => drop(p.takes.remove(take)),
                    _ => {}
                }
            }
        } else if t == "host.setting" && p.page == Page::Settings {
            // The host answers with `host.settings`, which comes back in the prefs.
            body.remove("t");
            self.count += 1;
            body.insert("reqId".into(), format!("d{}", self.count).into());
            let sent = self.put("host.setting", Some(Value::Object(body)));
            let a =
                if sent { Answer { code: None, body: "{}".into() } } else { Answer::refused("link-lost", "The host is not connected.") };
            return self.out.push_back(own(a));
        } else if !SHELL_REQUESTS.contains(&t.as_str()) {
            return self.out.push_back(own(Answer::refused("unsupported", &format!("A shell page cannot ask for {t}."))));
        }
        let wait = match t.as_str() {
            "term.start" => 35_000,
            // Claude writes the take out first; the page sets its own wait.
            "voice.take.finish" => 25 * 60_000,
            _ => 20_000,
        };
        self.request(Some((id, req)), Value::Object(body).to_string(), wait);
    }

    fn request(&mut self, from: Option<(PageId, String)>, body: String, wait: Ms) {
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
        if let Some(Request { from: Some((page, req)), .. }) = self.requests.remove(rid) {
            self.tell(page, bridge::reply(&req, &a));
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
            self.tell(page, bridge::sub(&m));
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
        let world = bridge::world(l.state.name(), l.host.as_deref(), self.current.as_deref(), &self.lines, self.now);
        let mut prefs = self.applied.message(&self.prefs, &self.tables, &self.desktop);
        prefs.insert("version".into(), self.app.version.clone().into());
        prefs.insert("v".into(), 1.into());
        prefs.insert("t".into(), "prefs".into());
        for (name, of) in [("requireTap", "requireTap"), ("parkAfter", "parkAfterSec")] {
            prefs.insert(name.into(), self.settings.get(of).cloned().unwrap_or_default());
        }
        prefs.insert("hostVersion".into(), l.version.clone().into());
        self.state(id, "world", world);
        self.state(id, "prefs", Value::Object(prefs).to_string());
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
