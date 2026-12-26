//! What every engine has to do, asked only through [`Terminal`].
use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use std::time::{Duration, Instant};

use gjetr_terminal::{Ask, Engine, Event, Grid, Look, Terminal};
use gtk::prelude::*;

const LOOK: &str = "foreground = #e6d9db\nbackground = #2c2525\npalette = 1=#fd6883\n";

struct Case {
    term: Box<dyn Terminal>,
    keys: Rc<RefCell<Vec<u8>>>,
    replies: Rc<RefCell<Vec<u8>>>,
    /// Everything else it said, in words, in order.
    said: Rc<RefCell<Vec<String>>>,
}

/// Runs the main loop until `done` or a while has passed. An engine may answer from another thread; what it
/// says arrives on the main loop.
fn pump_until(mut done: impl FnMut() -> bool, max: Duration) {
    let main = gtk::glib::MainContext::default();
    let start = Instant::now();
    while !done() && start.elapsed() < max {
        if !main.iteration(false) {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}

impl Case {
    /// The answers, once there are as many bytes as `want`.
    fn answers(&self, want: &[u8]) -> Vec<u8> {
        pump_until(|| self.replies.borrow().len() >= want.len(), Duration::from_secs(3));
        self.replies.take()
    }
    /// The answers after a short wait in which none may come.
    fn quiet(&self) -> Vec<u8> {
        pump_until(|| false, Duration::from_millis(150));
        self.replies.take()
    }
    fn heard(&self, what: &str) -> bool {
        pump_until(|| self.said.borrow().iter().any(|s| s == what), Duration::from_secs(3));
        self.said.borrow().iter().any(|s| s == what)
    }
}

fn open(engine: Engine, cols: u16, rows: u16) -> Case {
    let term = engine.open(&Look::from_ghostty_theme("JetBrainsMono Nerd Font", 9., LOOK).unwrap());
    let (keys, replies) = (Rc::<RefCell<Vec<u8>>>::default(), Rc::<RefCell<Vec<u8>>>::default());
    let said = Rc::<RefCell<Vec<String>>>::default();
    let (k, r, w) = (keys.clone(), replies.clone(), said.clone());
    term.on_event(Box::new(move |e| match e {
        Event::Keys(b) => k.borrow_mut().extend(b),
        Event::Reply(b) => r.borrow_mut().extend(b),
        Event::Title(t) => w.borrow_mut().push(format!("title {t}")),
        Event::Folder(f) => w.borrow_mut().push(format!("folder {f}")),
        Event::Bell => w.borrow_mut().push("bell".into()),
        Event::Ask(Ask::Paste(t)) => w.borrow_mut().push(format!("paste? {t}")),
        Event::Ask(Ask::ClipboardWrite(t)) => w.borrow_mut().push(format!("clipboard? {t}")),
        Event::Found { total, selected } => w.borrow_mut().push(format!("found {total:?} {selected:?}")),
        _ => {}
    }));
    term.want_grid(Grid { cols, rows });
    Case { term, keys, replies, said }
}

fn recording(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/terminal").join(name)).unwrap()
}

fn holds(engine: Engine) {
    let c = open(engine, 40, 6);
    let t = &c.term;
    assert_eq!(t.grid(), Grid { cols: 40, rows: 6 });

    t.feed(b"one\r\ntwo \x1b[31mred\x1b[0m\r\n");
    assert_eq!(t.text(), "one\ntwo red");

    // hc cuts its frames anywhere: in a letter, in an escape sequence.
    t.reset();
    "bl\u{e5}b\u{e6}r \x1b[1;32mgr\u{f8}nn\x1b[0m \u{1f1f3}\u{1f1f4}".bytes().for_each(|b| t.feed(&[b]));
    assert_eq!(t.text(), "blåbær grønn 🇳🇴");

    // Widths by grapheme cluster, also after a reset: the answer names the column after the flag.
    c.quiet();
    t.feed("\r\x1b[K🇳🇴👨‍👩‍👧‍👦é\x1b[6n".as_bytes());
    assert_eq!(String::from_utf8(c.answers(b"\x1b[1;6R")).unwrap(), "\x1b[1;6R");
    t.feed(b"\x1b[5n");
    assert_eq!(c.answers(b"\x1b[0n"), b"\x1b[0n");
    assert!(c.keys.borrow().is_empty(), "answers are not keys");

    // The history stays and is part of the text; a reset takes all of it, and the modes.
    t.reset();
    (0..20).for_each(|n| t.feed(format!("line {n}\r\n").as_bytes()));
    assert!(t.text().starts_with("line 0\n") && t.text().ends_with("line 19"));
    t.feed(b"\x1b[?1049h\x1b[Hfull screen");
    assert_eq!(t.text().lines().last(), Some("full screen"));
    t.reset();
    assert_eq!(t.text(), "");
    t.feed(b"after");
    assert_eq!(t.text(), "after");

    // Synchronized output (mode 2026) is Claude Code's way to redraw: nothing of it is lost.
    t.reset();
    t.feed(b"\x1b[?2026h\x1b[Hall ");
    t.feed(b"at once\x1b[?2026l");
    assert_eq!(t.text(), "all at once");

    // A new look keeps what is there, and the answer to "light or dark?" follows it. A program that asked
    // (mode 2031) hears of a change between the two.
    t.reset();
    t.feed(b"kept\r\n");
    let dark = Look::from_ghostty_theme("JetBrainsMono Nerd Font", 9., LOOK).unwrap();
    let light = Look { bg: "#fafafa".parse().unwrap(), fg: "#202020".parse().unwrap(), ..dark.clone() };
    c.quiet();
    t.feed(b"\x1b[?996n");
    assert_eq!(c.answers(b"\x1b[?997;1n"), b"\x1b[?997;1n");
    t.set_look(&light);
    assert_eq!(c.quiet(), b"", "nobody asked to hear of it");
    t.feed(b"\x1b[?996n");
    assert_eq!(c.answers(b"\x1b[?997;2n"), b"\x1b[?997;2n");
    // Ghostty tells such a program after any new look, since its colours may have changed; every report has to
    // name the scheme the look has.
    let all = |r: Vec<u8>, what: &[u8]| !r.is_empty() && r.chunks(what.len()).all(|x| x == what);
    t.feed(b"\x1b[?2031h");
    t.set_look(&dark);
    assert!(all(c.quiet(), b"\x1b[?997;1n"), "dark again");
    t.set_look(&Look { fg: "#ffffff".parse().unwrap(), ..dark.clone() });
    let r = c.quiet();
    assert!(r.is_empty() || all(r, b"\x1b[?997;1n"), "still dark");
    assert_eq!(t.text(), "kept");

    // Select all and copy: no trailing blanks, and a line the width wrapped comes out whole.
    t.reset();
    let long = "x".repeat(50);
    t.feed(format!("{long}\r\nshort   \r\n").as_bytes());
    assert_eq!(t.selection(), None, "nothing is marked yet");
    t.select_all();
    assert_eq!(t.selection().as_deref(), Some(format!("{long}\nshort").as_str()));

    // What the program says about itself comes out as events. gtkghostty has no such events.
    if engine.name() == "ghostty-rs" {
        t.feed(b"\x1b]2;a title\x07\x07\x1b]7;file://localhost/tmp/here\x07");
        assert!(c.heard("title a title"), "{:?}", c.said.borrow());
        assert!(c.heard("bell"), "{:?}", c.said.borrow());
        assert!(c.heard("folder /tmp/here"), "{:?}", c.said.borrow());

        // The clipboard: a program may write it (OSC 52); a paste that could run a command asks first; a
        // program that asked for bracketed paste gets it so.
        let clipboard = gtk::gdk::Display::default().unwrap().clipboard();
        t.feed(b"\x1b]52;c;aGVsbG8=\x07");
        let read = Rc::new(RefCell::new(None));
        pump_until(
            || {
                let r = read.clone();
                clipboard
                    .read_text_async(None::<&gtk::gio::Cancellable>, move |t| *r.borrow_mut() = t.ok().flatten().map(|t| t.to_string()));
                pump_until(|| read.borrow().is_some(), Duration::from_millis(200));
                read.borrow().as_deref() == Some("hello")
            },
            Duration::from_secs(3),
        );
        assert_eq!(read.borrow().as_deref(), Some("hello"), "OSC 52 wrote the clipboard");
        c.keys.take();
        clipboard.set_text("rm -rf ~\n");
        t.paste();
        assert!(c.heard("paste? rm -rf ~\n"), "{:?}", c.said.borrow());
        assert_eq!(c.keys.borrow().as_slice(), b"", "not before the yes");
        t.answer(true);
        pump_until(|| !c.keys.borrow().is_empty(), Duration::from_secs(3));
        assert_eq!(c.keys.take(), b"rm -rf ~\r");
        t.feed(b"\x1b[?2004h");
        clipboard.set_text("safe");
        t.paste();
        pump_until(|| c.keys.borrow().len() >= 16, Duration::from_secs(3));
        assert_eq!(c.keys.take(), b"\x1b[200~safe\x1b[201~");
        assert!(c.replies.borrow().is_empty(), "keys are not answers");
    }

    // `focus` takes the keyboard from whoever has it, to what reads the keys, however deep that is.
    let (both, other) = (gtk::Box::new(gtk::Orientation::Vertical, 0), gtk::Entry::new());
    both.append(&other);
    both.append(&t.widget());
    let w = gtk::Window::builder().child(&both).build();
    w.present();
    other.grab_focus();
    let main = gtk::glib::MainContext::default();
    for _ in 0..200 {
        main.iteration(false);
    }
    t.focus();
    let focus = gtk::prelude::GtkWindowExt::focus(&w).expect("something has the focus");
    assert!(focus.is_ancestor(&t.widget()) || focus == t.widget(), "{} kept the focus", focus.type_());
    let reads = |c: gtk::glib::Object| c.is::<gtk::EventControllerKey>();
    assert!(focus.observe_controllers().into_iter().flatten().any(reads), "{} has the focus and reads no keys", focus.type_());
    w.destroy();

    // A recording says the same in one piece and in small ones.
    let claude = recording("claude-code.bin");
    let whole = open(engine, 120, 40);
    whole.term.feed(&claude);
    let cut = open(engine, 120, 40);
    claude.chunks(7).for_each(|b| cut.term.feed(b));
    assert!(whole.term.text().contains("Claude Code"));
    assert_eq!(whole.term.text(), cut.term.text());
}

fn main() {
    // The same keys and look on every machine: not the user's own Ghostty config.
    unsafe { std::env::set_var("GJETR_NO_GHOSTTY_CONFIG", "1") };
    if gtk::init().is_err() {
        return println!("skipped: no display");
    }
    for engine in Engine::ALL {
        holds(*engine);
        println!("{} holds", engine.name());
    }
}
