//! The Linux shell: the agents beside the one in the middle, its session or its terminal. The core knows what
//! is going on; this draws it and passes on what happens.
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use gjetr_core::theme::Tables;
use gjetr_core::{App, Ask, Core, Grid, LinkState, Ms, Out, Page, PageId, Prefs, TermId, TermIn, TermOut, TermState, WireIn, bridge};
use gjetr_terminal::{Engine, Event, Look, Terminal};
use gtk::prelude::*;
use gtk::{gdk, glib};
use serde_json::Value;
use webkit6::prelude::WebViewExt;

use crate::link::{self, Heard, Link};
use crate::pages::{self, Pages};
use crate::{desktop, files};

/// Agents kept open behind the one in the middle, so that going back to one is at once.
const KEPT: usize = 3;
const FLOAT_WIDTH: i32 = 340;
const FLOAT_GAP: i32 = 12;

pub struct Options {
    pub engine: Engine,
    pub look: Look,
    /// What to open first: `term:<addr>`.
    pub open: Option<String>,
    /// Straight to its terminal.
    pub terminal: bool,
    pub size: (i32, i32),
    /// All pages in one web process.
    pub share: bool,
    /// A picture of the window after so many seconds, and out.
    pub shot: Option<(PathBuf, f64)>,
    pub log: bool,
}

struct Agent {
    addr: String,
    page: PageId,
    view: webkit6::WebView,
    /// Made when it is first shown: attaching gives the terminal this window's grid. It has no number until then.
    term: Option<(Option<TermId>, Rc<dyn Terminal>)>,
    /// The reader's own choice between the session and the terminal.
    pick: Option<bool>,
}

struct Shell {
    o: Options,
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
    views: RefCell<HashMap<PageId, webkit6::WebView>>,
    /// The latest last; the last one is in the middle.
    agents: RefCell<Vec<Agent>>,
    middle: gtk::Stack,
    side: gtk::Overlay,
    float: gtk::Box,
    /// The panel over the middle, once it has been opened.
    workspace: RefCell<Option<(PageId, webkit6::WebView)>>,
    note: gtk::Label,
}

fn now() -> Ms {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as Ms)
}

pub fn open(app: &gtk::Application, o: Options) {
    let part = |name: &str| std::fs::read_to_string(pages::root().join(name)).unwrap_or_else(|e| panic!("the pages' {name}: {e}"));
    let tables = Tables::read(&part("themes.json")).expect("themes.json as the pages' build writes it");
    let me = App {
        kind: "local".into(),
        device: glib::host_name().into(),
        name: "gjetr-linux".into(),
        version: env!("CARGO_PKG_VERSION").into(),
    };
    let note = gtk::Label::builder()
        .halign(gtk::Align::Center)
        .valign(gtk::Align::End)
        .margin_bottom(18)
        .css_classes(["note"])
        .visible(false)
        .wrap(true)
        .build();
    let float = gtk::Box::builder().overflow(gtk::Overflow::Hidden).css_classes(["float"]).visible(false).build();
    let s = Rc::new(Shell {
        core: RefCell::new(Core::new(me, tables)),
        busy: Cell::new(false),
        timer: RefCell::default(),
        link: Link::default(),
        pages: Pages::new(o.share),
        css: gtk::CssProvider::new(),
        theme_js: part("theme.js"),
        watches: RefCell::default(),
        views: RefCell::default(),
        agents: RefCell::default(),
        middle: gtk::Stack::new(),
        side: gtk::Overlay::new(),
        float,
        workspace: RefCell::default(),
        note,
        o,
    });
    s.build(app);
}

impl Shell {
    fn build(self: &Rc<Self>, app: &gtk::Application) {
        gtk::style_context_add_provider_for_display(&gdk::Display::default().unwrap(), &self.css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        self.read_settings();
        self.turn(|c| c.desktop(desktop::read(&self.theme_js)));
        let (s, w) = (Rc::downgrade(self), Rc::downgrade(self));
        let desktop = desktop::watch(move || {
            if let Some(s) = s.upgrade() {
                s.turn(|c| c.desktop(desktop::read(&s.theme_js)));
            }
        });
        let files = files::watch(move |name| {
            if let Some(s) = w.upgrade().filter(|_| name == "settings.json") {
                s.read_settings();
            }
        });
        self.watches.borrow_mut().extend([Box::new(desktop) as Box<dyn std::any::Any>, Box::new(files)]);
        let (agents, view) = self.page(Page::Agents);
        self.middle.add_named(&gtk::Label::new(Some("Pick an agent")), Some("nothing"));
        self.side.set_child(Some(&self.middle));
        self.side.add_overlay(&self.float);
        // Its place is said outright: a page asks for all the width there is.
        let float = self.float.clone();
        self.side.connect_get_child_position(move |side, child| {
            let (w, h) = (FLOAT_WIDTH.min(side.width() - 2 * FLOAT_GAP), side.height() - 2 * FLOAT_GAP);
            (child == float.upcast_ref::<gtk::Widget>())
                .then(|| gdk::Rectangle::new(side.width() - w - FLOAT_GAP, FLOAT_GAP, w.max(1), h.max(1)))
        });
        self.side.add_overlay(&self.note);
        let paned = gtk::Paned::builder().position(330).wide_handle(false).shrink_start_child(false).build();
        paned.set_start_child(Some(&view));
        paned.set_end_child(Some(&self.side));
        let window = gtk::ApplicationWindow::builder().application(app).title("Gjetr").decorated(false).child(&paned).build();
        window.set_default_size(self.o.size.0, self.o.size.1);
        window.add_controller(self.keys(agents, view));
        window.present();

        self.turn(|c| {
            c.pair(link::local_host());
            c.front(true);
        });
        if let Some(key) = &self.o.open {
            self.show(key, self.o.terminal.then_some(true));
        }
        if let Some((path, after)) = self.o.shot.clone() {
            let s = self.clone();
            let done = Cell::new(false);
            glib::timeout_add_local_once(Duration::from_secs_f64(after), move || {
                let clock = window.frame_clock().expect("a shown window has a frame clock");
                // Right after a frame: whatever moves has thrown the last picture away by the time a timer comes.
                clock.connect_after_paint(move |_| {
                    if !done.replace(true) {
                        crate::bench::save(window.upcast_ref(), &path);
                        s.turn(|c| c.front(false));
                        let w = window.clone();
                        glib::idle_add_local_once(move || w.close());
                    }
                });
                clock.request_phase(gdk::FrameClockPhase::PAINT);
            });
        }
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
            other => eprintln!("{other:?}"),
        }
    }

    fn act(self: &Rc<Self>, out: Out) {
        if self.o.log {
            self.log(&out);
        }
        match out {
            Out::Connect(to) => {
                let (s, k) = (self.clone(), self.clone());
                let hear = move |h: Heard| {
                    s.turn(|c| match h {
                        Heard::Up => c.wire(WireIn::Up),
                        Heard::Bytes(b) => c.wire(WireIn::Bytes(&b)),
                        Heard::Down { code, reason } => c.wire(WireIn::Down { code, reason }),
                    })
                };
                self.link.connect(&to, hear, move |conn| k.link.keep(conn));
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
                    self.say(Some(&format!("The settings are not saved: {e}.")));
                }
            }
            Out::Look => self.looked(),
        }
    }

    fn link_changed(self: &Rc<Self>) {
        let link = self.core.borrow().link().clone();
        let text = match (link.state, link.problem) {
            (LinkState::Up, _) => None,
            (_, Some(p)) => Some(format!("No link to the host. {p}")),
            _ => None,
        };
        self.say(text.as_deref());
        // A host that started again may be somewhere else.
        if link.state == LinkState::Down {
            let to = link::local_host();
            if to.is_some() {
                self.turn(|c| c.pair(to));
            }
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
            Ok(None) => self.say(Some("settings.json is not a JSON object. It is left as it is.")),
            Err(e) => self.say(Some(&format!("settings.json: {e}."))),
        }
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

    fn looked(&self) {
        let shape = self.core.borrow().applied().shape.clone();
        let (float, note) = match shape.as_str() {
            "square" => (0, 0),
            "round" => (18, 14),
            _ => (12, 10),
        };
        let c = |role: &str| self.color(role).to_str();
        self.css.load_from_string(&format!(
            "window {{ background: {surface}; color: {text}; }}
             .float {{ border-radius: {float}px; border: 1px solid {border}; box-shadow: 0 10px 40px rgba(0,0,0,.35); }}
             .note {{ background: {raised}; color: {text}; border: 1px solid {border}; padding: 8px 14px; border-radius: {note}px; }}
             paned > separator {{ background: {border}; min-width: 1px; }}",
            surface = c("surface"),
            raised = c("surface-raised"),
            text = c("text"),
            border = c("border"),
        ));
        let ground = self.ground();
        self.views.borrow().values().for_each(|v| v.set_background_color(&ground));
        let look = self.look();
        for a in self.agents.borrow().iter() {
            if let Some((_, t)) = &a.term {
                t.set_look(&look);
            }
        }
    }

    fn say(&self, text: Option<&str>) {
        self.note.set_text(text.unwrap_or_default());
        self.note.set_visible(text.is_some());
    }

    // ---------- pages ----------

    fn page(self: &Rc<Self>, page: Page) -> (PageId, webkit6::WebView) {
        let (path, sheet) = {
            let c = self.core.borrow();
            let a = c.applied();
            (page.path() + &a.query() + &format!("&scale={}", a.scale), c.sheet())
        };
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
        self.views.borrow_mut().insert(id, v.clone());
        (id, v)
    }

    fn asked(self: &Rc<Self>, page: PageId, ask: Ask) {
        match ask {
            Ask::Open(key) => self.show(&key, None),
            Ask::Terminal => {
                let addr = self.agents.borrow().iter().find(|a| a.page == page).map(|a| a.addr.clone());
                if let Some(addr) = addr {
                    self.show(&format!("term:{addr}"), Some(true));
                }
            }
            // Escape in a panel.
            Ask::Go(to) if to == "back" => {
                self.float.set_visible(false);
                self.focus_middle();
            }
            other => eprintln!("not here yet: {other:?}"),
        }
    }

    // ---------- the middle ----------

    /// Puts an agent in the middle: its session, or its terminal when `terminal` or its settings say so.
    fn show(self: &Rc<Self>, key: &str, terminal: Option<bool>) {
        let Some(addr) = key.strip_prefix("term:") else {
            return self.say(Some("Only agents with a terminal open here yet."));
        };
        let at = self.agents.borrow().iter().position(|a| a.addr == addr);
        let mut agent = match at {
            Some(i) => self.agents.borrow_mut().remove(i),
            None => {
                let (page, view) = self.page(Page::Session { addr: addr.into() });
                self.middle.add_child(&view);
                let s = Rc::downgrade(self);
                pages::when_loaded(&view, move |v| {
                    let Some(s) = s.upgrade() else { return };
                    // Before this there was no page to put the keyboard in.
                    let elsewhere = v.root().and_then(|r| r.focus()).is_some_and(|f| !f.is_ancestor(&s.side));
                    if !elsewhere && s.middle.visible_child().as_ref() == Some(v.upcast_ref()) {
                        pages::focus_prompt(v);
                    }
                });
                Agent { addr: addr.into(), page, view, term: None, pick: None }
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
        self.middle.remove(&a.view);
        self.views.borrow_mut().remove(&a.page);
        if let Some((_, t)) = &a.term {
            self.middle.remove(&t.widget());
        }
        self.turn(|c| {
            c.close_page(a.page);
            if let Some((Some(id), _)) = a.term {
                c.term(id, TermIn::Close);
            }
        });
    }

    /// Whether the one in the middle shows its terminal: the reader's pick, else what it has and the settings.
    fn terminal_shown(&self, a: &Agent) -> Option<bool> {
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
        let (addr, view, term, terminal) = {
            let agents = self.agents.borrow();
            let Some(a) = agents.last() else { return };
            (a.addr.clone(), a.view.clone(), a.term.as_ref().map(|t| t.1.clone()), self.terminal_shown(a).unwrap_or(false))
        };
        let shown = match (terminal, term) {
            (false, _) => view.upcast(),
            (true, Some(t)) => t.widget(),
            (true, None) => self.attach(&addr).widget(),
        };
        // Facts about the terminal come all the time; the keyboard moves only when the middle does.
        if self.middle.visible_child().as_ref() != Some(&shown) {
            self.middle.set_visible_child(&shown);
            self.focus_middle();
        }
    }

    fn attach(self: &Rc<Self>, addr: &str) -> Rc<dyn Terminal> {
        let t: Rc<dyn Terminal> = self.o.engine.open(&self.look()).into();
        let w = t.widget();
        self.middle.add_child(&w);
        if let Some(a) = self.agents.borrow_mut().iter_mut().find(|a| a.addr == addr) {
            a.term = Some((None, t.clone()));
        }
        // Attached once it has been given room, so that the first paint is drawn at the right size.
        let (s, term, addr) = (self.clone(), t.clone(), addr.to_owned());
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
            s.turn(|c| id = Some(c.open_term(&addr, Grid { cols: g.cols, rows: g.rows })));
            let id = id.expect("opened above");
            if let Some(a) = s.agents.borrow_mut().iter_mut().find(|a| a.addr == addr) {
                a.term = Some((Some(id), term.clone()));
            }
            s.focus_middle();
            let s = Rc::downgrade(&s);
            term.on_event(Box::new(move |e| {
                let Some(s) = s.upgrade() else { return };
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
            TermOut::State(TermState::Live) => self.say(None),
            TermOut::State(TermState::Closed(why)) => self.say(Some(&format!("The terminal has ended ({why})."))),
            TermOut::State(TermState::Failed { message, .. }) => self.say(Some(&message)),
            TermOut::State(_) => {}
        }
    }

    fn info(self: &Rc<Self>, addr: &str) {
        let moved = {
            let core = self.core.borrow();
            let i = core.info(addr);
            // A Codex that Gjetr started gets a terminal of its own with its first turn.
            i.filter(|i| i.get("live") == Some(&Value::Bool(false))).and_then(|i| i.get("movedTo")?.as_str().map(str::to_owned))
        };
        let middle = self.agents.borrow().last().is_some_and(|a| a.addr == addr);
        match moved {
            Some(to) if middle && to != addr => self.show(&format!("term:{to}"), None),
            _ if middle => self.settle(),
            _ => {}
        }
    }

    fn focus_middle(&self) {
        let agents = self.agents.borrow();
        let Some(a) = agents.last() else { return };
        match &a.term {
            Some((_, t)) if self.terminal_shown(a) == Some(true) => t.focus(),
            _ if self.terminal_shown(a) == Some(true) => {}
            _ => pages::focus_prompt(&a.view),
        }
    }

    // ---------- keys ----------

    /// Ctrl+Shift, so that every plain chord still reaches the terminal.
    fn keys(self: &Rc<Self>, agents: PageId, list: webkit6::WebView) -> gtk::EventControllerKey {
        let keys = gtk::EventControllerKey::new();
        keys.set_propagation_phase(gtk::PropagationPhase::Capture);
        let s = self.clone();
        keys.connect_key_pressed(move |_, key, _, mods| {
            if !mods.contains(gdk::ModifierType::CONTROL_MASK | gdk::ModifierType::SHIFT_MASK) {
                return glib::Propagation::Proceed;
            }
            match key.to_lower() {
                gdk::Key::j => {
                    let now = s.agents.borrow().last().map(|a| (a.addr.clone(), s.terminal_shown(a).unwrap_or(false)));
                    if let Some((addr, terminal)) = now {
                        s.show(&format!("term:{addr}"), Some(!terminal));
                    }
                }
                gdk::Key::k => s.toggle_workspace(),
                gdk::Key::h => {
                    list.grab_focus();
                    s.turn(|c| c.tell(agents, bridge::focus("list")));
                }
                gdk::Key::l => s.focus_middle(),
                gdk::Key::Up => s.turn(|c| c.tell(agents, bridge::step(-1, false))),
                gdk::Key::Down => s.turn(|c| c.tell(agents, bridge::step(1, false))),
                _ => return glib::Propagation::Proceed,
            }
            glib::Propagation::Stop
        });
        keys
    }

    fn toggle_workspace(self: &Rc<Self>) {
        let mut float = self.workspace.borrow_mut();
        let (page, view) = float.get_or_insert_with(|| {
            let (page, view) = self.page(Page::Workspace);
            self.float.append(&view);
            (page, view)
        });
        let show = !self.float.get_visible();
        self.float.set_visible(show);
        if show {
            view.grab_focus();
            self.turn(|c| c.tell(*page, bridge::focus("list")));
        } else {
            self.focus_middle();
        }
    }
}
