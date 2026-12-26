//! What every engine has to do, asked only through [`Terminal`].
use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use gjetr_terminal::{Engine, Event, Grid, Look, Terminal};
use gtk::prelude::*;

const LOOK: &str = "foreground = #e6d9db\nbackground = #2c2525\npalette = 1=#fd6883\n";

struct Case {
    term: Box<dyn Terminal>,
    keys: Rc<RefCell<Vec<u8>>>,
    replies: Rc<RefCell<Vec<u8>>>,
}

fn open(engine: Engine, cols: u16, rows: u16) -> Case {
    let term = engine.open(&Look::from_ghostty_theme("JetBrainsMono Nerd Font", 9., LOOK).unwrap());
    let (keys, replies) = (Rc::<RefCell<Vec<u8>>>::default(), Rc::<RefCell<Vec<u8>>>::default());
    let (k, r) = (keys.clone(), replies.clone());
    term.on_event(Box::new(move |e| match e {
        Event::Keys(b) => k.borrow_mut().extend(b),
        Event::Reply(b) => r.borrow_mut().extend(b),
        _ => {}
    }));
    term.want_grid(Grid { cols, rows });
    Case { term, keys, replies }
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
    c.replies.take();
    t.feed("\r\x1b[K🇳🇴👨‍👩‍👧‍👦é\x1b[6n".as_bytes());
    assert_eq!(String::from_utf8(c.replies.take()).unwrap(), "\x1b[1;6R");
    t.feed(b"\x1b[5n");
    assert_eq!(c.replies.take(), b"\x1b[0n");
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
    // (mode 2031) hears of a change between the two, once, and only then.
    t.reset();
    t.feed(b"kept\r\n");
    let dark = Look::from_ghostty_theme("JetBrainsMono Nerd Font", 9., LOOK).unwrap();
    let light = Look { bg: "#fafafa".parse().unwrap(), fg: "#202020".parse().unwrap(), ..dark.clone() };
    c.replies.take();
    t.feed(b"\x1b[?996n");
    assert_eq!(c.replies.take(), b"\x1b[?997;1n");
    t.set_look(&light);
    assert_eq!(c.replies.take(), b"", "nobody asked to hear of it");
    t.feed(b"\x1b[?996n");
    assert_eq!(c.replies.take(), b"\x1b[?997;2n");
    t.feed(b"\x1b[?2031h");
    t.set_look(&dark);
    assert_eq!(c.replies.take(), b"\x1b[?997;1n");
    t.set_look(&Look { fg: "#ffffff".parse().unwrap(), ..dark.clone() });
    assert_eq!(c.replies.take(), b"", "still dark");
    assert_eq!(t.text(), "kept");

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
    if gtk::init().is_err() {
        return println!("skipped: no display");
    }
    for engine in Engine::ALL {
        holds(*engine);
        println!("{} holds", engine.name());
    }
}
