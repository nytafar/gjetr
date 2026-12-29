//! The Linux shell: the panels at the sides of the agent in the middle, its session or its terminal. The core knows
//! what is going on; this draws it and passes on what happens.
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::{Rc, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use gjetr_call::Event as Sounded;
use gjetr_core::call::{Media, Problem};
use gjetr_core::frame::Side;
use gjetr_core::keys::Keys;
use gjetr_core::theme::Tables;
use gjetr_core::{
    Answer, App, Ask, AskId, Core, Endpoint, Grid, LinkState, Ms, Out, Page, PageId, Prefs, TermId, TermIn, TermOut, TermState, WireIn,
    bridge,
};
use gjetr_terminal::{Ask as Asks, Engine, Event, Look, Terminal};
use gtk::prelude::*;
use gtk::{gdk, gio, glib};
use serde_json::{Value, json};
use webkit6::prelude::WebViewExt;

use crate::bar::Facts;
use crate::find::Search;
use crate::images::{Get, Image, Images};
use crate::link::{self, Heard, Link};
use crate::notes::{Did, Notes};
use crate::pages::{self, Pages};
use crate::pair::{self, Chose};
use crate::sound::Sound;
use crate::window::{Over, Tells, Window};
use crate::{confirm, desktop, files, http, shortcuts};

/// Agents kept open behind the one in the middle, so that going back to one is at once.
const KEPT: usize = 3;
const SCALES: [u64; 9] = [70, 85, 100, 115, 130, 150, 170, 185, 200];
/// How long the host may take over an image, and over an interrupt.
const IMAGE_WAIT: Ms = 30_000;
const STOP_WAIT: Ms = 20_000;
const FILE_WAIT: Ms = 20_000;
/// Between looks for a host on this machine while there is none.
const HOST_AGAIN: Duration = Duration::from_secs(3);

pub struct Options {
    /// The one asked for on the command line, until another is picked in the settings.
    pub engine: Option<Engine>,
    pub look: Look,
    pub size: (i32, i32),
    /// All pages in one web process.
    pub share: bool,
    pub log: bool,
}

struct Agent {
    /// What the panels call it: `term:t7`, or `line:cos` for one without a terminal of its own.
    key: String,
    addr: String,
    page: PageId,
    view: webkit6::WebView,
    /// Made when it is first shown: attaching gives the terminal this window's grid. It has no number until then.
    term: Option<(Option<TermId>, Rc<dyn Terminal>)>,
    /// The reader's own choice between the session and the terminal.
    pick: Option<bool>,
}

impl Agent {
    fn is_line(&self) -> bool {
        self.key.starts_with("line:")
    }
}

type OpenPage = (PageId, webkit6::WebView);

pub struct Shell {
    o: Options,
    app: gtk::Application,
    core: RefCell<Core>,
    busy: Cell<bool>,
    timer: RefCell<Option<glib::SourceId>>,
    link: Link,
    pages: Pages,
    /// The colours of all this draws itself.
    css: gtk::CssProvider,
    /// The script that makes Omarchy's theme one of ours.
    theme_js: String,
    watches: RefCell<Vec<Box<dyn std::any::Any>>>,
    keys: RefCell<Keys>,
    views: RefCell<HashMap<PageId, webkit6::WebView>>,
    /// What draws the terminals, and what the settings said when that was decided.
    engine: Cell<Engine>,
    picked: Cell<Option<&'static str>>,
    /// The latest last; the last one is in the middle.
    agents: RefCell<Vec<Agent>>,
    win: Rc<Window>,
    /// Each made when it is first seen.
    panels: RefCell<[Option<OpenPage>; 2]>,
    /// The settings or the usage page, in the middle's place, and which of them it is.
    sheet: RefCell<Option<OpenPage>>,
    sheet_is: RefCell<Option<Page>>,
    /// The Markdown files asked for, and the session page that asked for the one that is open.
    asked_files: RefCell<HashMap<AskId, PageId>>,
    reading_for: Cell<Option<PageId>>,
    /// A look for this machine's host is due.
    looks: Cell<bool>,
    /// The terminal whose question is on the screen.
    waiting: RefCell<Option<Rc<dyn Terminal>>>,
    /// How far into the settings the reader is.
    depth: Cell<u32>,
    notes: RefCell<Option<Rc<Notes>>>,
    sound: Rc<Sound>,
    /// The line waits, and music may play meanwhile.
    waits: Cell<bool>,
    /// A call has the microphone for itself: no page gets it meanwhile.
    on_call: Rc<Cell<bool>>,
    /// How the last call went wrong, once said.
    call_problem: RefCell<Option<Problem>>,
    images: RefCell<Images<webkit6::URISchemeRequest>>,
    /// The paired host; none is this machine's own.
    paired: RefCell<Option<Endpoint>>,
}

fn now() -> Ms {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as Ms)
}

/// Local time's distance from UTC in seconds.
fn offset(at: Ms) -> i64 {
    let local = glib::DateTime::from_unix_local(at as i64 / 1000);
    local.map_or(0, |d| d.utc_offset().as_seconds())
}

pub fn open(app: &gtk::Application, o: Options) -> Rc<Shell> {
    let part = |name: &str| std::fs::read_to_string(pages::root().join(name)).unwrap_or_else(|e| panic!("the pages' {name}: {e}"));
    let tables = Tables::read(&part("themes.json")).expect("themes.json as the pages' build writes it");
    let me = App {
        kind: "local".into(),
        device: glib::host_name().into(),
        name: "gjetr-linux".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        offset,
        engines: Engine::ALL.iter().map(|e| e.name()).collect(),
        seed: glib::random_int().into(),
    };
    let s = Rc::new_cyclic(|weak: &Weak<Shell>| {
        let (w, d, a, i, l) = (weak.clone(), weak.clone(), weak.clone(), weak.clone(), weak.clone());
        let tells = Tells {
            width: Box::new(move |width| {
                if let Some(s) = w.upgrade() {
                    s.turn(|c| c.width(width));
                }
            }),
            drag: Box::new(move |side, to, done| {
                let Some(s) = d.upgrade() else { return 0 };
                let mut width = 0;
                s.turn(|c| width = c.drag(side, to, done));
                width
            }),
            away: Box::new(move || {
                if let Some(s) = a.upgrade() {
                    s.back();
                }
            }),
            search: Rc::new(move |what| {
                if let Some(s) = l.upgrade() {
                    s.search(what);
                }
            }),
        };
        let f = weak.clone();
        let frame = Box::new(move |width| {
            let s = f.upgrade().expect("the window is the shell's");
            let c = s.core.borrow();
            c.frame_at(width)
        });
        let image = Box::new(move |req: webkit6::URISchemeRequest| {
            if let Some(s) = i.upgrade() {
                s.image(req);
            }
        });
        let (h, on_call) = (weak.clone(), Rc::new(Cell::new(false)));
        let sound = Sound::new(move |e| {
            let Some(s) = h.upgrade() else { return };
            match e {
                Sounded::Call(peer, what) => s.turn(|c| c.media(peer, what)),
                Sounded::Levels(l) => s.win.strip.level(l.input.max(l.output)),
                Sounded::Spoken => s.turn(|c| c.spoken()),
                Sounded::Devices(d) => s.turn(|c| c.devices(d.inputs, d.outputs)),
            }
        });
        let free = on_call.clone();
        Shell {
            app: app.clone(),
            core: RefCell::new(Core::new(me, tables)),
            busy: Cell::new(false),
            timer: RefCell::default(),
            link: Link::default(),
            pages: Pages::new(o.share, image, Rc::new(move || !free.get())),
            css: gtk::CssProvider::new(),
            theme_js: part("theme.js"),
            watches: RefCell::default(),
            keys: RefCell::default(),
            views: RefCell::default(),
            engine: Cell::new(o.engine.unwrap_or(Engine::ALL[0])),
            picked: Cell::new(None),
            agents: RefCell::default(),
            win: Rc::new(Window::new(app, o.size, frame, tells)),
            panels: RefCell::default(),
            sheet: RefCell::default(),
            sheet_is: RefCell::default(),
            asked_files: RefCell::default(),
            reading_for: Cell::new(None),
            looks: Cell::new(false),
            waiting: RefCell::default(),
            depth: Cell::new(0),
            notes: RefCell::default(),
            sound,
            waits: Cell::new(false),
            on_call,
            call_problem: RefCell::default(),
            images: RefCell::default(),
            paired: RefCell::default(),
            o,
        }
    });
    s.build();
    s
}

impl Shell {
    fn build(self: &Rc<Self>) {
        gtk::style_context_add_provider_for_display(&gdk::Display::default().unwrap(), &self.css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        let weak = Rc::downgrade(self);
        let heard = move |addr: &str, did, token: Option<String>| {
            if let Some(s) = weak.upgrade() {
                s.noted(addr, did, token);
            }
        };
        *self.notes.borrow_mut() = Notes::new(Box::new(heard));

        self.read_settings();
        self.read_keys();
        self.read_desktop();
        let (s, w) = (Rc::downgrade(self), Rc::downgrade(self));
        let desktop = desktop::watch(move || {
            if let Some(s) = s.upgrade() {
                s.read_desktop();
            }
        });
        let files = files::watch(move |name| match (w.upgrade(), name) {
            (Some(s), "settings.json") => s.read_settings(),
            (Some(s), "keys.json") => s.read_keys(),
            _ => {}
        });
        self.watches.borrow_mut().extend([Box::new(desktop) as Box<dyn std::any::Any>, Box::new(files)]);

        let window = &self.win.window;
        window.add_controller(shortcuts::controller(self));
        let s = Rc::downgrade(self);
        window.connect_is_active_notify(move |w| {
            if let Some(s) = s.upgrade() {
                s.turn(|c| c.looking(w.is_active()));
            }
        });
        // Omarchy sends its copy and paste keys with Shift to a window that says it is a terminal; without, Super+C
        // would be Ctrl+C there and interrupt the agent.
        let s = Rc::downgrade(self);
        window.connect_map(move |_| {
            glib::timeout_add_local_once(Duration::from_millis(200), desktop::be_a_terminal);
            // Back after it was closed: the terminal in the middle was let go meanwhile.
            if let Some(s) = s.upgrade() {
                s.settle();
            }
        });
        self.win.settle();
        self.link_changed();
        window.present();

        if self.core.borrow().kept("paired") == &true {
            let s = self.clone();
            pair::load(move |to| {
                if to.is_none() {
                    s.win.note("The paired host is not in the keyring. This is the host on this machine.");
                }
                *s.paired.borrow_mut() = to;
                s.start();
            });
        } else {
            self.start();
        }
    }

    fn start(self: &Rc<Self>) {
        let to = self.host();
        self.turn(|c| {
            c.pair(to);
            c.front(true);
        });
    }

    /// Another host than the one there was: what is open is not its.
    fn start_over(self: &Rc<Self>) {
        for a in self.agents.take() {
            self.let_go(a);
        }
        self.images.take();
        self.win.middle.set_visible_child_name("nothing");
        self.start();
    }

    fn host(&self) -> Option<Endpoint> {
        self.paired.borrow().clone().or_else(link::local_host)
    }

    /// The window is closed, whether or not the app stays: nobody sees a call or a dictation any more, so neither
    /// goes on, and no terminal is kept at the size of a window that is not there.
    pub fn rest(self: &Rc<Self>) {
        // The host would keep the voice service on the line for a while, waiting for this to come back.
        self.turn(|c| c.voice_act("hangUp"));
        self.hush();
        self.close_over();
        self.drop_terminals();
    }

    /// Lets every terminal here go. The one in the middle comes back with the next [`Shell::settle`].
    fn drop_terminals(self: &Rc<Self>) {
        let terms: Vec<_> = self.agents.borrow_mut().iter_mut().filter_map(|a| a.term.take()).collect();
        for (id, t) in terms {
            self.win.middle.remove(&t.widget());
            if let Some(id) = id {
                self.turn(|c| c.term(id, TermIn::Close));
            }
        }
    }

    pub fn close(self: &Rc<Self>) {
        self.turn(|c| c.front(false));
    }

    /// Takes the microphone from the pages.
    fn hush(&self) {
        self.views.borrow().values().for_each(pages::hush);
    }

    /// Whether the app goes on without its window, for the notifications.
    pub fn stays(&self) -> bool {
        self.core.borrow().setting("background") == true
    }

    pub fn window(&self) -> &gtk::ApplicationWindow {
        &self.win.window
    }

    // ---------- the core ----------

    /// Tells the core what happened, then does all it says. What happens meanwhile waits its turn here.
    fn turn(self: &Rc<Self>, f: impl FnOnce(&mut Core)) {
        {
            let mut c = self.core.borrow_mut();
            c.tick(now());
            f(&mut c);
        }
        self.run();
    }

    fn run(self: &Rc<Self>) {
        if self.busy.replace(true) {
            return;
        }
        let wake = loop {
            let wake = self.core.borrow_mut().tick(now());
            let Some(out) = self.next() else { break wake };
            self.act(out);
            while let Some(out) = self.next() {
                self.act(out);
            }
        };
        self.busy.set(false);
        if let Some(t) = self.timer.take() {
            t.remove();
        }
        if let Some(at) = wake {
            let s = self.clone();
            let wait = Duration::from_millis(at.saturating_sub(now()).max(1));
            *self.timer.borrow_mut() = Some(glib::timeout_add_local_once(wait, move || {
                s.timer.take();
                s.run();
            }));
        }
    }

    fn next(&self) -> Option<Out> {
        self.core.borrow_mut().poll()
    }

    /// `GJETR_LOG=1`: what goes through, by name and size. Never what it says: the pages carry conversations.
    fn log(&self, out: &Out) {
        match out {
            Out::Connect(to) => eprintln!("connect {to:?}"),
            Out::Send(b) => eprintln!("send {} bytes", b.len()),
            Out::Page(id, t) => eprintln!("to {id:?}: {} bytes", t.len()),
            Out::Term(id, TermOut::Bytes(b, _)) => eprintln!("{id:?}: {} bytes", b.len()),
            Out::Link => eprintln!("link {:?}", self.core.borrow().link()),
            Out::Note(n) => eprintln!("note {}", n.id),
            Out::Answer(id, a) => eprintln!("{id:?}: {} ({} bytes)", a.code.as_deref().unwrap_or("ok"), a.body.len()),
            Out::Ask(id, ask) => {
                let what = match ask {
                    Ask::Open(key) | Ask::Go(key) => key,
                    Ask::Call(line) => line,
                    Ask::Http { .. } => "a request",
                    Ask::Markdown { .. } => "a file",
                    Ask::Set { name, .. } => name,
                    _ => "something small",
                };
                eprintln!("{id:?} asks for {what}");
            }
            // An offer and an answer hold the call's keys.
            Out::Media(m) => {
                let what = match m {
                    Media::Offer { .. } => "an offer",
                    Media::Answer { .. } => "the answer",
                    Media::Close(_) => "to end",
                    Media::Mic(true) => "to listen",
                    Media::Mic(false) => "to stop listening",
                    Media::Playback(true) => "to play",
                    Media::Playback(false) => "to stop playing",
                    Media::Listen(true) => "to wait for someone to talk",
                    Media::Listen(false) => "to wait no more",
                    Media::Tone { up: true } => "the tone up",
                    Media::Tone { up: false } => "the tone down",
                    Media::Music(true) => "music",
                    Media::Music(false) => "no music",
                };
                eprintln!("the sound is asked for {what}");
            }
            Out::Save(_) => eprintln!("save"),
            other => eprintln!("{other:?}"),
        }
    }

    fn act(self: &Rc<Self>, out: Out) {
        if self.o.log {
            self.log(&out);
        }
        match out {
            Out::Connect(to) => {
                let s = self.clone();
                let hear = move |h: Heard| {
                    s.turn(|c| match h {
                        Heard::Up => c.wire(WireIn::Up),
                        Heard::Bytes(b) => c.wire(WireIn::Bytes(&b)),
                        Heard::Down { code, reason } => c.wire(WireIn::Down { code, reason }),
                    })
                };
                self.link.connect(&to, hear);
            }
            Out::Send(b) => self.link.send(&b),
            Out::Hangup { code, reason } => self.link.hangup(code, &reason),
            Out::Page(id, text) => {
                if let Some(v) = self.views.borrow().get(&id) {
                    pages::post(v, &text);
                }
            }
            Out::Term(id, t) => self.term(id, t),
            Out::Ask(page, ask) => self.asked(page, ask),
            Out::Link => self.link_changed(),
            Out::Info(addr) => self.info(&addr),
            Out::Save(text) => {
                if let Err(e) = files::write("settings.json", &text) {
                    self.win.note(&format!("The settings are not saved: {e}."));
                }
            }
            Out::Look => self.looked(),
            Out::Frame => {
                self.fill_panels();
                self.win.settle();
                self.facts();
                self.call_changed();
            }
            Out::Call => self.call_changed(),
            Out::Media(Media::Music(on)) => {
                self.waits.set(on);
                self.cue();
            }
            Out::Media(m) => self.sound.apply(m),
            Out::Note(n) => {
                if let Some(notes) = &*self.notes.borrow() {
                    notes.show(&n);
                }
            }
            Out::Unnote(tag) => {
                if let Some(notes) = &*self.notes.borrow() {
                    notes.take_away(&tag);
                }
            }
            Out::Waiting => self.facts(),
            Out::Answer(id, a) => self.answered(id, &a),
        }
    }

    fn link_changed(self: &Rc<Self>) {
        let link = self.core.borrow().link().clone();
        self.win.problem(link.problem.as_deref().filter(|_| link.state != LinkState::Up));
        let (title, text) = match link.state {
            LinkState::Up => ("Pick an agent", "Open one from the agents at the side."),
            _ if self.host().is_none() => {
                ("No host here", "Start one on this machine with gjetr serve, or pair with one on another machine from the settings.")
            }
            _ => ("Connecting…", "Waiting for the host."),
        };
        self.win.say_nothing(title, text);
        self.facts();
        if link.state == LinkState::Down {
            self.look_for_host();
        }
    }

    /// This machine's host may have started again somewhere else, or not have started at all yet.
    fn look_for_host(self: &Rc<Self>) {
        if self.paired.borrow().is_some() || self.core.borrow().link().state != LinkState::Down {
            return;
        }
        if let Some(to) = link::local_host() {
            return self.turn(|c| c.moved(Some(to)));
        }
        if self.looks.replace(true) {
            return;
        }
        let s = Rc::downgrade(self);
        glib::timeout_add_local_once(HOST_AGAIN, move || {
            if let Some(s) = s.upgrade() {
                s.looks.set(false);
                s.look_for_host();
            }
        });
    }

    fn answered(self: &Rc<Self>, id: AskId, a: &Answer) {
        let found = self.images.borrow_mut().answer(id, a);
        if let Some((image, who)) = found {
            return who.into_iter().for_each(|req| finish(&req, image.as_ref()));
        }
        let page = self.asked_files.borrow_mut().remove(&id);
        if let Some(page) = page {
            match serde_json::from_str::<Value>(&a.body).ok().filter(|_| a.code.is_none()) {
                Some(_) if !self.views.borrow().contains_key(&page) => return,
                Some(o) => return self.read_file(page, o["name"].as_str().unwrap_or_default(), o["text"].as_str().unwrap_or_default()),
                None => self.turn(|c| c.tell(page, bridge::markdown_closed())),
            }
        }
        // What the reader did, and the host would not.
        if a.code.is_some() {
            let said: Value = serde_json::from_str(&a.body).unwrap_or_default();
            self.win.note(said["message"].as_str().unwrap_or("The host said no."));
        }
    }

    fn image(self: &Rc<Self>, req: webkit6::URISchemeRequest) {
        // The path as it was written: a `/` inside a key is `%2F`.
        let uri = req.uri().unwrap_or_default();
        let path = uri.strip_prefix("gjetr://app").unwrap_or_default().split(['?', '#']).next().unwrap_or_default().to_owned();
        let get = self.images.borrow_mut().get(&path, req);
        match get {
            Get::Here(req, image) => finish(&req, Some(&image)),
            Get::No(req) => finish(&req, None),
            Get::Wait => {}
            Get::Ask(body) => self.turn(|c| {
                let id = c.ask(body, IMAGE_WAIT);
                self.images.borrow_mut().asked(&path, id);
            }),
        }
    }

    // ---------- settings and theme ----------

    /// A file that does not read is left alone: what is in force stays, and nothing is written over it.
    fn read_settings(self: &Rc<Self>) {
        match files::read("settings.json").map(|t| Prefs::read(&t)) {
            Ok(Some(p)) => {
                self.turn(|c| c.settings(p));
                for name in self.core.borrow().refused() {
                    eprintln!("settings.json: {name} cannot be that, and is the default");
                }
            }
            Ok(None) => self.win.note("settings.json is not a JSON object. It is left as it is."),
            Err(e) => self.win.note(&format!("settings.json: {e}.")),
        }
    }

    fn read_keys(self: &Rc<Self>) {
        let keys = Keys::read(&files::read("keys.json").unwrap_or_default());
        if let Some(first) = keys.problems.first() {
            self.win.note(&format!("keys.json: {first}."));
            keys.problems.iter().for_each(|p| eprintln!("keys.json: {p}"));
        }
        *self.keys.borrow_mut() = keys;
    }

    fn read_desktop(self: &Rc<Self>) {
        self.turn(|c| c.desktop(desktop::read(&self.theme_js)));
    }

    fn color(&self, role: &str) -> gdk::RGBA {
        self.core.borrow().color(role).and_then(|c| c.parse().ok()).unwrap_or(gdk::RGBA::BLACK)
    }

    fn ground(&self) -> gdk::RGBA {
        self.color("surface")
    }

    /// A terminal's look: the theme's colours, the desktop's font.
    fn look(&self) -> Look {
        let core = self.core.borrow();
        let mut l = self.o.look.clone();
        if let Some(c) = core.term_colors() {
            let rgb = |s: &str| s.parse().unwrap_or(gdk::RGBA::BLACK);
            (l.fg, l.bg, l.cursor) = (rgb(&c.fg), rgb(&c.bg), rgb(&c.cursor));
            (l.cursor_text, l.selection_bg, l.selection_fg) = (Some(l.bg), Some(rgb(&c.selection)), Some(l.fg));
            l.palette = std::array::from_fn(|i| rgb(&c.ansi[i]));
        }
        if let Some(font) = core.kept("terminalFont").as_str().map(str::to_owned).or_else(|| core.mono().map(str::to_owned)) {
            l.font = font;
        }
        // The setting is in pixels, as the pages' sizes are; a font's size is in points.
        l.size = core.setting("termFont").as_f64().unwrap_or(12.) * 0.75;
        l
    }

    fn looked(self: &Rc<Self>) {
        self.wire_sound();
        let (shape, scale) = {
            let core = self.core.borrow();
            (core.applied().shape.clone(), core.applied().scale)
        };
        let c = |role: &str| self.color(role).to_string();
        let ansi = self.core.borrow().term_colors().map(|t| t.ansi).unwrap_or_default();
        self.css.load_from_string(&crate::style::sheet(&shape, &ansi, c));
        self.cue();
        let ground = self.ground();
        self.views.borrow().values().for_each(|v| v.set_background_color(&ground));
        self.pick_engine();
        let look = self.look();
        for a in self.agents.borrow().iter() {
            a.view.set_zoom_level(scale as f64 / 100.);
            if let Some((_, t)) = &a.term {
                t.set_look(&look);
            }
        }
    }

    /// Another engine from the settings draws from now on: what is open is attached anew, history and all.
    fn pick_engine(self: &Rc<Self>) {
        let now = self.core.borrow().engine();
        let before = self.picked.replace(now);
        // The first time it is only what the file says, and the command line goes before that.
        if before == now || (before.is_none() && self.o.engine.is_some()) {
            return;
        }
        let Some(e) = now.and_then(Engine::named).filter(|e| *e != self.engine.get()) else { return };
        self.engine.set(e);
        self.drop_terminals();
        self.settle();
    }

    // ---------- pages ----------

    fn page(self: &Rc<Self>, page: Page) -> OpenPage {
        let (path, sheet, scale) = {
            let c = self.core.borrow();
            let a = c.applied();
            // What a page keeps for an agent of a paired host is not for one of the same name elsewhere.
            let host = self.paired.borrow().as_ref().map(|e| format!("&host={}", glib::Uri::escape_string(&e.url, None, false)));
            (page.path() + &host.unwrap_or_default() + &a.query() + &format!("&scale={}", a.scale), c.sheet(), a.scale)
        };
        let session = matches!(page, Page::Session { .. });
        let mut id = None;
        self.turn(|c| id = Some(c.open_page(page)));
        let id = id.expect("opened above");
        let s = Rc::downgrade(self);
        let said = move |text: String| {
            if let Some(s) = s.upgrade() {
                s.turn(|c| c.page_said(id, &text));
            }
        };
        let v = self.pages.open(&path, self.ground(), sheet.as_deref(), Some(Box::new(said)));
        if session {
            v.set_zoom_level(scale as f64 / 100.);
            if let Some(f) = v.find_controller() {
                let (s, n) = (Rc::downgrade(&self.win), Rc::downgrade(&self.win));
                f.connect_counted_matches(move |_, n| {
                    if let Some(w) = s.upgrade() {
                        w.find.found(Some(n as usize), None);
                    }
                });
                f.connect_failed_to_find_text(move |_| {
                    if let Some(w) = n.upgrade() {
                        w.find.found(Some(0), None);
                    }
                });
            }
        }
        self.views.borrow_mut().insert(id, v.clone());
        (id, v)
    }

    fn asked(self: &Rc<Self>, page: PageId, ask: Ask) {
        match ask {
            Ask::Open(key) => {
                if self.sheet.borrow().is_some() {
                    self.close_sheet();
                }
                self.show(&key, None);
            }
            Ask::Terminal => {
                let key = self.agents.borrow().iter().find(|a| a.page == page).map(|a| a.key.clone());
                match key {
                    Some(k) if k.starts_with("term:") => self.show(&k, Some(true)),
                    Some(k) if self.core.borrow().line_terminal(k.trim_start_matches("line:")).is_some() => self.show(&k, Some(true)),
                    _ => self.win.note("It has no terminal of its own."),
                }
            }
            Ask::Go(to) => match to.as_str() {
                // Escape in a panel, or the way out of what has the middle's place.
                "back" if self.sheet.borrow().as_ref().is_some_and(|p| p.0 == page) => {
                    self.close_over();
                    self.focus_middle();
                }
                "back" => self.to_middle(),
                // The gear is in sight while they are open.
                "settings" => self.toggle_sheet(Page::Settings),
                "usage" => self.open_sheet(Page::Usage),
                "pair" => self.open_pairing(""),
                other => eprintln!("a page wants to go to {other}"),
            },
            // The panels say it too, of their menus, and are there beside it.
            Ask::Depth(d) => {
                if self.sheet.borrow().as_ref().is_some_and(|p| p.0 == page) {
                    self.depth.set(d);
                }
            }
            Ask::Call(line) => self.dial(&line),
            // The viewer has the keyboard, and closes itself on Escape.
            Ask::Viewer(_) => {}
            Ask::Markdown { session, reference } => self.turn(|c| {
                let id = c.ask(json!({"t": "session.readMarkdown", "sessionKey": session, "reference": reference}), FILE_WAIT);
                self.asked_files.borrow_mut().insert(id, page);
            }),
            Ask::Http { id, body } => {
                let s = self.clone();
                http::fetch(body, move |a| s.turn(|c| c.reply(page, &id, &a)));
            }
            other => eprintln!("not here yet: {other:?}"),
        }
    }

    fn drop_page(self: &Rc<Self>, id: PageId) {
        self.views.borrow_mut().remove(&id);
        self.turn(|c| c.close_page(id));
    }

    // ---------- the panels and what lies over the rest ----------

    /// The page of a panel, made when it is first seen.
    fn panel(self: &Rc<Self>, side: Side) -> OpenPage {
        if let Some(p) = &self.panels.borrow()[side as usize] {
            return p.clone();
        }
        let p = self.page(if side == Side::Workspace { Page::Workspace } else { Page::Agents });
        self.win.fill(side, &p.1);
        self.panels.borrow_mut()[side as usize] = Some(p.clone());
        p
    }

    fn fill_panels(self: &Rc<Self>) {
        for s in Side::BOTH {
            if self.win.docked(s) {
                self.panel(s);
            }
        }
    }

    /// The keyboard to a panel, opened over the middle when it is not docked. Again closes it.
    fn focus_panel(self: &Rc<Self>, side: Side, what: &str) {
        if self.win.opened() == Some(side) && what == "list" {
            self.win.open(None);
            return self.focus_middle();
        }
        let (id, view) = self.panel(side);
        if !self.win.docked(side) {
            self.win.open(Some(side));
        }
        view.grab_focus();
        self.turn(|c| c.tell(id, bridge::focus(what)));
    }

    fn open_sheet(self: &Rc<Self>, page: Page) {
        self.close_over();
        if page == Page::Settings {
            self.sound.list();
        }
        let p = self.page(page.clone());
        self.win.sheet(Some((p.1.upcast_ref(), Over::Middle)));
        p.1.grab_focus();
        self.depth.set(0);
        *self.sheet_is.borrow_mut() = Some(page);
        *self.sheet.borrow_mut() = Some(p);
    }

    /// A Markdown file the session links to, over everything.
    fn read_file(self: &Rc<Self>, page: PageId, name: &str, text: &str) {
        self.close_over();
        let (path, css) = {
            let c = self.core.borrow();
            (format!("native.html?embed=1&document=1{}", c.applied().query()), c.sheet())
        };
        let (shown, text) = (Rc::new(glib::WeakRef::<webkit6::WebView>::new()), text.to_owned());
        let to = shown.clone();
        let said = move |m: String| {
            if let Some(v) = to.upgrade().filter(|_| m == "ready") {
                pages::post(&v, &text);
            }
        };
        let v = self.pages.open(&path, self.ground(), css.as_deref(), Some(Box::new(said)));
        shown.set(Some(&v));
        let column = gtk::Box::new(gtk::Orientation::Vertical, 0);
        let title =
            gtk::Label::builder().label(name).xalign(0.).ellipsize(gtk::pango::EllipsizeMode::Middle).css_classes(["title"]).build();
        let bar = gtk::Box::builder().css_classes(["bar"]).build();
        bar.append(&title);
        column.append(&bar);
        column.append(&v);
        self.win.sheet(Some((column.upcast_ref(), Over::Page)));
        v.grab_focus();
        self.reading_for.set(Some(page));
    }

    pub fn open_pairing(self: &Rc<Self>, draft: &str) {
        self.close_over();
        let paired = self.paired.borrow().as_ref().map(|e| e.url.clone());
        let s = self.clone();
        let form = pair::form(draft, paired.as_deref(), move |chose| {
            s.close_over();
            match chose {
                Chose::Cancel => {}
                Chose::Local => {
                    pair::forget();
                    s.paired.take();
                    s.turn(|c| c.keep("paired", false.into()));
                    s.start_over();
                }
                Chose::Pair(to, text) => {
                    let k = s.clone();
                    pair::keep(&text, move |r| match r {
                        Ok(()) => k.turn(|c| c.keep("paired", true.into())),
                        Err(e) => k.win.note(&format!("Paired until the app is closed: the keyring said no ({e}).")),
                    });
                    *s.paired.borrow_mut() = Some(to);
                    s.start_over();
                }
            }
        });
        self.win.sheet(Some((&form, Over::Form)));
    }

    fn close_sheet(self: &Rc<Self>) {
        self.win.sheet(None);
        self.sheet_is.take();
        if let Some((id, _)) = self.sheet.take() {
            self.drop_page(id);
        }
        if let Some(t) = self.waiting.take() {
            t.answer(false);
        }
        if let Some(page) = self.reading_for.take() {
            self.turn(|c| c.tell(page, bridge::markdown_closed()));
        }
    }

    fn close_over(self: &Rc<Self>) {
        if self.win.sheet_shown() {
            self.close_sheet();
        }
        if self.win.opened().is_some() {
            self.win.open(None);
        }
    }

    /// To the middle from beside it: a panel over it closes, and so does a file or a form. The settings are the middle while they are there.
    fn to_middle(self: &Rc<Self>) {
        if self.sheet.borrow().is_some() {
            self.win.open(None);
        } else {
            self.close_over();
        }
        self.focus_middle();
    }

    /// Escape: one step out of what lies over the middle. False when nothing does.
    pub fn back(self: &Rc<Self>) -> bool {
        // From a panel over the settings, or beside them, it is back to them.
        let beside = match (&*self.sheet.borrow(), self.page_with_focus()) {
            (Some((_, settings)), Some(at)) => at != *settings,
            _ => false,
        };
        if self.win.opened().is_some() || beside {
            self.to_middle();
            return true;
        }
        let deep = self.sheet.borrow().as_ref().map(|p| p.0).filter(|_| self.depth.get() > 0);
        if let Some(id) = deep {
            self.turn(|c| c.tell(id, bridge::back()));
            return true;
        }
        let over = self.win.sheet_shown();
        if over {
            self.close_over();
        }
        let done = over || self.win.find.close();
        if done {
            self.focus_middle();
        }
        done
    }

    // ---------- what the reader does ----------

    /// Does one of the actions of `keys.json`, from a key, a button or the command line.
    pub fn perform(self: &Rc<Self>, action: &str) {
        // These are for the agent under the settings.
        let for_agent =
            matches!(action, "view.toggle" | "agent.interrupt" | "agent.approve" | "agent.deny" | "voice.dictate" | "voice.read");
        if for_agent && self.sheet.borrow().is_some() {
            self.close_over();
            self.focus_middle();
        }
        match action {
            "focus.workspace" => self.focus_panel(Side::Workspace, "list"),
            "focus.agents" => self.focus_panel(Side::Agents, "list"),
            "agent.find" => self.focus_panel(Side::Agents, "find"),
            "focus.middle" => self.to_middle(),
            "focus.prompt" => {
                self.close_over();
                self.pick_view(|now, both| now && both);
                self.focus_middle();
            }
            "view.find" if !self.agents.borrow().is_empty() => {
                self.close_over();
                self.win.find.open();
            }
            "view.find" => {}
            "view.toggle" => self.pick_view(|_, both| both),
            "agent.prev" => self.step(-1, false),
            "agent.next" => self.step(1, false),
            "agent.prev_waiting" => self.step(-1, true),
            "agent.next_waiting" => self.step(1, true),
            "agent.interrupt" => {
                if let Some(addr) = self.current().filter(|a| self.fact(a, "attention") == "working") {
                    self.turn(|c| {
                        c.ask(json!({"t": "term.stop", "addr": addr, "how": "interrupt"}), STOP_WAIT);
                    });
                }
            }
            "call.toggle" if self.on_call.get() => self.turn(|c| c.voice_act("hangUp")),
            "call.toggle" => {
                let line = self.core.borrow().callable();
                match line {
                    Some(l) => self.dial(&l),
                    None => self.win.note("There is no one here to call."),
                }
            }
            "call.mute" => self.turn(|c| c.voice_act("mute")),
            "call.hold" => self.turn(|c| c.voice_act("hold")),
            "call.end" => self.turn(|c| c.voice_act("hangUp")),
            "call.open" => {
                let key = {
                    let core = self.core.borrow();
                    core.call().call.map(|c| core.line_key(&c.line))
                };
                if let Some(k) = key {
                    self.show(&k, None);
                }
            }
            "agent.approve" => self.decide(true),
            "agent.deny" => self.decide(false),
            "voice.dictate" => self.dictate(),
            "voice.read" => self.in_session(pages::READ_ALOUD),
            "app.settings" => self.toggle_sheet(Page::Settings),
            "app.usage" => self.toggle_sheet(Page::Usage),
            "app.zoom_in" => self.zoom(1),
            "app.zoom_out" => self.zoom(-1),
            "app.zoom_reset" => self.zoom(0),
            "app.close" => self.win.window.close(),
            "app.quit" => self.app.quit(),
            other => eprintln!("no action {other}"),
        }
    }

    fn dial(self: &Rc<Self>, line: &str) {
        // Said again when it goes wrong again in the same way.
        self.call_problem.take();
        self.turn(|c| c.dial(line));
        self.call_changed();
    }

    /// The microphone and the speaker for calls, as the settings have them.
    fn wire_sound(&self) {
        let core = self.core.borrow();
        let picked = |name: &str| core.setting(name).as_str().filter(|n| !n.is_empty()).map(str::to_owned);
        self.sound.pick(picked("callMic"), picked("callSpeaker"));
    }

    fn cue(&self) {
        let url = self.core.borrow().setting("holdStream").as_str().map(str::to_owned);
        self.sound.music(url.as_deref().filter(|_| self.waits.get()));
    }

    /// The strip over the middle, unless the call is shown on its row in the panel beside it.
    fn call_changed(&self) {
        let (name, voice, problem) = {
            let core = self.core.borrow();
            let view = core.call();
            if !self.on_call.replace(view.call.is_some()) && view.call.is_some() {
                self.hush();
            }
            let name = view.call.map(|c| core.line_name(&c.line)).unwrap_or_default();
            (name, if core.call_in_panel() { Value::Null } else { core.voice() }, view.error.cloned())
        };
        self.win.strip.show(&name, &voice);
        if *self.call_problem.borrow() != problem {
            if let Some(p) = &problem {
                self.win.note(&p.sentence());
            }
            *self.call_problem.borrow_mut() = problem;
        }
        self.facts();
    }

    fn toggle_sheet(self: &Rc<Self>, page: Page) {
        if self.sheet_is.borrow().as_ref() == Some(&page) {
            self.close_over();
            return self.focus_middle();
        }
        self.open_sheet(page);
    }

    fn step(self: &Rc<Self>, by: i32, waiting: bool) {
        let (id, _) = self.panel(Side::Agents);
        self.turn(|c| c.tell(id, bridge::step(by, waiting)));
    }

    fn decide(self: &Rc<Self>, allow: bool) {
        if let Some(addr) = self.current() {
            let mut said = Ok(());
            self.turn(|c| said = c.decide(&addr, None, allow).map(drop));
            self.facts();
            if let Err(no) = said {
                self.win.note(no);
            }
        }
    }

    /// In a terminal the letters are the terminal's; everything else is drawn by the pages' scale.
    fn zoom(self: &Rc<Self>, by: i32) {
        let terminal = self.agents.borrow().last().is_some_and(|a| self.terminal_shown(a) == Some(true));
        let (name, now, to) = {
            let c = self.core.borrow();
            let of = |name: &str| c.setting(name).as_u64().unwrap_or_default();
            if terminal {
                let now = of("termFont");
                ("termFont", now, if by == 0 { 12 } else { now.saturating_add_signed(by.into()) })
            } else {
                let now = of("scale");
                let next = match by {
                    0 => Some(100),
                    1 => SCALES.into_iter().find(|s| *s > now),
                    _ => SCALES.into_iter().rfind(|s| *s < now),
                };
                ("scale", now, next.unwrap_or(now))
            }
        };
        if to != now {
            self.turn(|c| {
                c.set(name, Some(to.into()));
            });
        }
    }

    fn in_session(&self, js: &str) {
        if let Some(a) = self.agents.borrow().last() {
            pages::run(&a.view, js);
        }
    }

    /// The session's own microphone; in a terminal the desktop's dictation, which types where the keyboard is.
    fn dictate(&self) {
        if self.on_call.get() {
            return self.win.note("The call has the microphone.");
        }
        let terminal = self.agents.borrow().last().is_some_and(|a| self.terminal_shown(a) == Some(true));
        if !terminal {
            return self.in_session(pages::DICTATE);
        }
        let started = gio::Subprocess::newv(&["omarchy".as_ref(), "dictation".as_ref(), "toggle".as_ref()], gio::SubprocessFlags::NONE);
        if let Err(e) = started {
            self.win.note(&format!("The desktop has no dictation: {}.", e.message()));
        }
    }

    /// A notification was clicked.
    fn noted(self: &Rc<Self>, addr: &str, did: Did, token: Option<String>) {
        match did {
            Did::Open => {
                self.raise(token.as_deref());
                self.show(&self.key_of(addr), None);
            }
            Did::Decided(allow, request) => {
                let mut said = Ok(());
                self.turn(|c| said = c.decide(addr, Some(&request), allow).map(drop));
                if let Err(no) = said {
                    self.raise(token.as_deref());
                    self.show(&self.key_of(addr), None);
                    self.win.note(no);
                }
            }
        }
    }

    /// Brings the window to the front, on whichever workspace it is.
    pub fn raise(&self, token: Option<&str>) {
        if let Some(t) = token {
            self.win.window.set_startup_id(t);
        }
        self.win.window.present();
    }

    // ---------- the middle ----------

    /// The terminal in the middle, when it is that which is shown.
    fn terminal_here(&self) -> Option<Rc<dyn Terminal>> {
        let agents = self.agents.borrow();
        let a = agents.last().filter(|a| self.terminal_shown(a) == Some(true))?;
        a.term.as_ref().map(|t| t.1.clone())
    }

    fn search(&self, what: Search) {
        if let Some(t) = self.terminal_here() {
            return match what {
                Search::For(text) => t.search(text),
                Search::Next { up } => t.search_next(up),
            };
        }
        let page = self.agents.borrow().last().map(|a| a.view.clone());
        let Some((page, f)) = page.and_then(|v| Some((v.clone(), v.find_controller()?))) else { return };
        let how = webkit6::FindOptions::CASE_INSENSITIVE | webkit6::FindOptions::WRAP_AROUND;
        match what {
            Search::For("") => {
                f.search_finish();
                self.win.find.found(None, None);
            }
            Search::For(text) => {
                // It goes on from what is marked, which would be the hit for one letter less. From nothing it goes
                // from the end, where the latest is.
                pages::run(&page, "getSelection().removeAllRanges();");
                f.search(text, (how | webkit6::FindOptions::BACKWARDS).bits(), 1000);
                f.count_matches(text, how.bits(), 1000);
            }
            Search::Next { up: true } => f.search_previous(),
            Search::Next { up: false } => f.search_next(),
        }
    }

    /// A question of the terminal's own: whether to paste that, or to let the program at the clipboard.
    fn confirm(self: &Rc<Self>, t: Rc<dyn Terminal>, title: &str, about: &str, what: &str, yes: &str) {
        self.close_over();
        let s = Rc::downgrade(self);
        let form = confirm::form(title, about, what, yes, move |yes| {
            let Some(s) = s.upgrade() else { return };
            if let Some(t) = s.waiting.take() {
                t.answer(yes);
            }
            s.close_over();
            s.focus_middle();
        });
        *self.waiting.borrow_mut() = Some(t);
        self.win.sheet(Some((&form, Over::Form)));
    }

    /// A link in a terminal, which the reader held Ctrl on. A path is on the machine the agent runs on.
    fn open_link(&self, addr: &str, link: &str) {
        let open = |uri: &str| {
            if let Err(e) = gio::AppInfo::launch_default_for_uri(uri, gio::AppLaunchContext::NONE) {
                self.win.note(&format!("It does not open: {}.", e.message()));
            }
        };
        if ["https://", "http://", "mailto:"].iter().any(|s| link.starts_with(s)) {
            return open(link);
        }
        let machine = self.fact(addr, "machine");
        let here = self.paired.borrow().is_none() && self.core.borrow().link().host.as_deref() == Some(&machine);
        if !here {
            return self.win.note(&format!("That file is on {machine}."));
        }
        match files::linked(link, &self.fact(addr, "cwd")) {
            Some(path) => open(&gio::File::for_path(path).uri()),
            None => self.win.note("There is no such file."),
        }
    }

    fn current(&self) -> Option<String> {
        self.agents.borrow().last().map(|a| a.addr.clone())
    }

    /// The panels' name for an address: the Chief of Staff's is a line.
    fn key_of(&self, addr: &str) -> String {
        let line = self.core.borrow().line_title(addr).is_some();
        format!("{}:{addr}", if line { "line" } else { "term" })
    }

    fn fact(&self, addr: &str, name: &str) -> String {
        let core = self.core.borrow();
        core.info(addr).and_then(|i| i.get(name)?.as_str()).unwrap_or_default().to_owned()
    }

    /// What the bar says about the one in the middle.
    fn facts(&self) {
        let open = Side::BOTH.map(|s| !self.win.docked(s));
        let link = self.core.borrow().link().state;
        let mut f = Facts { open, link, ..Default::default() };
        if let Some(a) = self.agents.borrow().last() {
            let fact = |name| self.fact(&a.addr, name);
            if a.key.starts_with("line:") {
                f.title = self.core.borrow().line_name(&a.addr);
                f.call = !self.on_call.get();
                f.terminal = self.core.borrow().line_terminal(&a.addr).and_then(|_| self.terminal_shown(a));
            } else {
                f.title = Some(fact("name")).filter(|n| !n.is_empty()).unwrap_or_else(|| a.addr.clone());
                let ended = self.core.borrow().info(&a.addr).and_then(|i| i.get("live")) == Some(&Value::Bool(false));
                let about = [fact("machine"), fact("where"), if ended { "ended".into() } else { String::new() }];
                f.sub = about.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
                let session = !fact("session").is_empty();
                f.terminal = self.terminal_shown(a).filter(|t| session || !t);
                f.call = !self.on_call.get() && !fact("lineId").is_empty();
            }
            f.working = fact("attention") == "working";
            f.decide = self.core.borrow().decidable(&a.addr);
        } else {
            f.title = self.core.borrow().link().host.clone().unwrap_or_else(|| "Gjetr".into());
        }
        self.win.window.set_title(Some(&if f.title == "Gjetr" { f.title.clone() } else { format!("{} · Gjetr", f.title) }));
        self.win.bar.show(f);
    }

    /// Puts an agent in the middle: its session, or its terminal when `terminal` or its settings say so.
    pub fn show(self: &Rc<Self>, key: &str, terminal: Option<bool>) {
        self.close_over();
        // The Chief of Staff's own terminal is shown on its line, beside its session.
        let line = key.strip_prefix("term:").and_then(|addr| self.core.borrow().line_of(addr));
        if let Some(line) = line {
            return self.show(&format!("line:{line}"), Some(true));
        }
        let Some(addr) = key.strip_prefix("term:").or_else(|| key.strip_prefix("line:")) else { return };
        self.win.find.close();
        let at = self.agents.borrow().iter().position(|a| a.key == key);
        let mut agent = match at {
            Some(i) => self.agents.borrow_mut().remove(i),
            None => {
                let (page, view) = self.page(Page::Session { addr: addr.into() });
                self.win.middle.add_child(&view);
                let s = Rc::downgrade(self);
                pages::when_loaded(&view, move |v| {
                    let Some(s) = s.upgrade() else { return };
                    // Before this there was no page to put the keyboard in.
                    let middle = &s.win.middle;
                    let elsewhere = v.root().and_then(|r| r.focus()).is_some_and(|f| !f.is_ancestor(middle));
                    if !elsewhere && middle.visible_child().as_ref() == Some(v.upcast_ref()) {
                        pages::focus_prompt(v);
                    }
                });
                Agent { key: key.into(), addr: addr.into(), page, view, term: None, pick: None }
            }
        };
        agent.pick = terminal.or(agent.pick);
        self.agents.borrow_mut().push(agent);
        if self.agents.borrow().len() > KEPT {
            let old = self.agents.borrow_mut().remove(0);
            self.let_go(old);
        }
        self.turn(|c| c.show(Some(key)));
        self.settle();
    }

    fn let_go(self: &Rc<Self>, a: Agent) {
        let middle = &self.win.middle;
        middle.remove(&a.view);
        if let Some((_, t)) = &a.term {
            middle.remove(&t.widget());
        }
        self.drop_page(a.page);
        if let Some((Some(id), _)) = a.term {
            self.turn(|c| c.term(id, TermIn::Close));
        }
    }

    /// Changes between session and terminal when `change(is on the terminal, has both)` says so.
    fn pick_view(self: &Rc<Self>, change: impl Fn(bool, bool) -> bool) {
        let (key, on, both) = {
            let agents = self.agents.borrow();
            let Some(a) = agents.last() else { return };
            let on = self.terminal_shown(a).unwrap_or(false);
            let both = if a.is_line() {
                self.core.borrow().line_terminal(&a.addr).is_some()
            } else {
                !self.fact(&a.addr, "session").is_empty() || !on
            };
            (a.key.clone(), on, both)
        };
        if change(on, both) {
            self.show(&key, Some(!on));
        } else if !both && key.starts_with("line:") {
            self.win.note("It has no terminal open now.");
        }
    }

    /// Whether the one in the middle shows its terminal: the reader's pick, else what it has and the settings.
    fn terminal_shown(&self, a: &Agent) -> Option<bool> {
        if a.is_line() {
            return Some(a.pick == Some(true) && self.core.borrow().line_terminal(&a.addr).is_some());
        }
        if a.pick.is_some() {
            return a.pick;
        }
        let core = self.core.borrow();
        let info = core.info(&a.addr)?;
        if !info.get("session").is_some_and(Value::is_string) {
            return Some(true);
        }
        let codex = info.get("agent").and_then(Value::as_str).is_some_and(|n| n.contains("codex"));
        Some(core.setting(if codex { "viewCodex" } else { "viewClaude" }) == "terminal")
    }

    /// Shows what is to be in the middle now.
    fn settle(self: &Rc<Self>) {
        self.facts();
        let (addr, view, term, terminal) = {
            let agents = self.agents.borrow();
            let Some(a) = agents.last() else { return };
            (a.addr.clone(), a.view.clone(), a.term.as_ref().map(|t| t.1.clone()), self.terminal_shown(a).unwrap_or(false))
        };
        let shown = match (terminal, term) {
            (false, _) => view.upcast(),
            (true, Some(t)) => t.widget(),
            (true, None) => {
                let on = self.core.borrow().line_terminal(&addr).unwrap_or_else(|| addr.clone());
                self.attach(&addr, &on).widget()
            }
        };
        // Facts about the terminal come all the time; the keyboard moves only when the middle does.
        if self.win.middle.visible_child().as_ref() != Some(&shown) {
            self.win.middle.set_visible_child(&shown);
            self.focus_middle();
        }
    }

    /// Shows the terminal `on` for the agent `addr`: the same, but for the Chief of Staff.
    fn attach(self: &Rc<Self>, addr: &str, on: &str) -> Rc<dyn Terminal> {
        let t: Rc<dyn Terminal> = self.engine.get().open(&self.look()).into();
        let w = t.widget();
        self.win.middle.add_child(&w);
        if let Some(a) = self.agents.borrow_mut().iter_mut().find(|a| a.addr == addr) {
            a.term = Some((None, t.clone()));
        }
        // Attached once it has been given room, so that the first paint is drawn at the right size.
        let (s, term, addr, on) = (self.clone(), t.clone(), addr.to_owned(), on.to_owned());
        w.add_tick_callback(move |w, _| {
            if w.width() == 0 {
                return glib::ControlFlow::Continue;
            }
            // Left again before it was shown.
            if !s.agents.borrow().iter().any(|a| a.addr == addr) {
                return glib::ControlFlow::Break;
            }
            let g = term.grid();
            let mut id = None;
            s.turn(|c| id = Some(c.open_term(&on, Grid { cols: g.cols, rows: g.rows })));
            let id = id.expect("opened above");
            if let Some(a) = s.agents.borrow_mut().iter_mut().find(|a| a.addr == addr) {
                a.term = Some((Some(id), term.clone()));
            }
            s.focus_middle();
            let (s, t, addr) = (Rc::downgrade(&s), Rc::downgrade(&term), on.clone());
            term.on_event(Box::new(move |e| {
                let Some(s) = s.upgrade() else { return };
                match e {
                    Event::Link(l) => return s.open_link(&addr, l),
                    Event::Found { total, selected } => return s.win.find.found(total, selected),
                    Event::Ask(a) => {
                        let (title, about, what, yes) = match a {
                            Asks::Paste(text) => {
                                ("Paste this?", "It has a line break, and could run as soon as it is pasted.", text.to_owned(), "Paste")
                            }
                            Asks::ClipboardRead => {
                                ("Let the program read the clipboard?", "It asked for what is there now.", "".into(), "Let it")
                            }
                            Asks::ClipboardWrite(text) => {
                                ("Let the program write to the clipboard?", "What is there now goes away.", text.to_owned(), "Let it")
                            }
                            _ => return,
                        };
                        let Some(t) = t.upgrade() else { return };
                        // Once the terminal is done with what made it ask.
                        glib::idle_add_local_once(move || s.confirm(t, title, about, &what, yes));
                        return;
                    }
                    _ => {}
                }
                s.turn(|c| {
                    c.term(
                        id,
                        match e {
                            Event::Keys(b) => TermIn::Keys(b),
                            Event::Reply(b) => TermIn::Reply(b),
                            Event::Grid(g) => TermIn::Grid(Grid { cols: g.cols, rows: g.rows }),
                            _ => return,
                        },
                    )
                });
            }));
            glib::ControlFlow::Break
        });
        t
    }

    fn term(self: &Rc<Self>, id: TermId, out: TermOut) {
        let found = self.agents.borrow().iter().find_map(|a| a.term.as_ref().filter(|t| t.0 == Some(id)).map(|t| t.1.clone()));
        let Some(t) = found else { return };
        match out {
            TermOut::Start => t.reset(),
            TermOut::Bytes(b, credit) => {
                t.feed(&b);
                self.core.borrow_mut().term(id, TermIn::Taken(credit));
            }
            // The host lets the last one to resize decide; this window keeps its own grid.
            TermOut::Grid(_) => {}
            TermOut::State(TermState::Closed(why)) => {
                self.win.note(&format!("The terminal has ended ({why})."));
                self.leave_line_terminal(id);
            }
            TermOut::State(TermState::Failed { message, .. }) => self.win.note(&message),
            TermOut::State(_) => {}
        }
    }

    /// The Chief of Staff goes on without its terminal, and may have another later.
    fn leave_line_terminal(self: &Rc<Self>, id: TermId) {
        let gone = {
            let mut agents = self.agents.borrow_mut();
            let a = agents.iter_mut().find(|a| a.is_line() && a.term.as_ref().is_some_and(|t| t.0 == Some(id)));
            a.and_then(|a| {
                a.pick = Some(false);
                a.term.take()
            })
        };
        let Some((_, t)) = gone else { return };
        // Not from under what it is saying now.
        let s = Rc::downgrade(self);
        glib::idle_add_local_once(move || {
            let Some(s) = s.upgrade() else { return };
            s.settle();
            s.win.middle.remove(&t.widget());
            s.turn(|c| c.term(id, TermIn::Close));
        });
    }

    fn info(self: &Rc<Self>, addr: &str) {
        let moved = {
            let core = self.core.borrow();
            let i = core.info(addr);
            // A Codex that Gjetr started gets a terminal of its own with its first turn.
            i.filter(|i| i.get("live") == Some(&Value::Bool(false))).and_then(|i| i.get("movedTo")?.as_str().map(str::to_owned))
        };
        let middle = self.current().as_deref() == Some(addr);
        match moved {
            Some(to) if middle && to != addr => self.show(&format!("term:{to}"), None),
            _ if middle => {
                self.settle();
                // The prompt box is back after a question had its place, and the keyboard was nowhere meanwhile.
                if let Some(a) = self.agents.borrow().last().filter(|a| a.view.has_focus()) {
                    pages::run(&a.view, pages::FOLLOW_PROMPT);
                }
            }
            _ => {}
        }
    }

    fn focus_middle(&self) {
        if let Some((_, v)) = &*self.sheet.borrow() {
            v.grab_focus();
            return;
        }
        let agents = self.agents.borrow();
        let Some(a) = agents.last() else { return };
        match &a.term {
            Some((_, t)) if self.terminal_shown(a) == Some(true) => t.focus(),
            _ if self.terminal_shown(a) == Some(true) => {}
            _ => pages::focus_prompt(&a.view),
        }
    }

    // ---------- keys ----------

    /// What a chord does here, if anything.
    pub fn action(&self, chord: &str) -> Option<String> {
        self.keys.borrow().action(chord).map(str::to_owned)
    }

    /// The page that has the keyboard, for copy and paste ([`shortcuts`]).
    pub fn page_with_focus(&self) -> Option<webkit6::WebView> {
        let f = GtkWindowExt::focus(&self.win.window)?;
        self.views.borrow().values().find(|v| f == *v.upcast_ref::<gtk::Widget>()).cloned()
    }
}

fn finish(req: &webkit6::URISchemeRequest, image: Option<&Image>) {
    match image {
        Some(i) => req.finish(&gio::MemoryInputStream::from_bytes(&i.bytes), i.bytes.len() as i64, Some(i.mime)),
        None => req.finish_error(&mut glib::Error::new(gio::IOErrorEnum::NotFound, "no such image")),
    }
}
