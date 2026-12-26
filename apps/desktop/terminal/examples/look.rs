//! One engine in a window, a recording on it, and a new look every few seconds: to photograph a change of
//! theme. `cargo run --example look -- <engine> <seconds> <ghostty theme file>…`
use std::rc::Rc;

use gjetr_terminal::{Engine, Grid, Look};
use gtk::glib;
use gtk::prelude::*;

fn main() {
    let mut args = std::env::args().skip(1);
    let engine = args.next().and_then(|e| Engine::named(&e)).expect("an engine's name");
    let secs: u32 = args.next().and_then(|s| s.parse().ok()).expect("seconds between looks");
    let looks: Vec<Look> = args
        .map(|f| Look::from_ghostty_theme("JetBrainsMono Nerd Font", 9., &std::fs::read_to_string(&f).expect("a theme file")).expect(&f))
        .collect();
    assert!(!looks.is_empty(), "at least one theme file");
    gtk::init().expect("a display");
    let term: Rc<dyn gjetr_terminal::Terminal> = engine.open(&looks[0]).into();
    term.want_grid(Grid { cols: 100, rows: 30 });
    // LOOK_TEXT=<text>: that instead of the recording, to set one line beside another terminal's.
    if let Ok(text) = std::env::var("LOOK_TEXT") {
        term.feed(text.replace('\n', "\r\n").as_bytes());
    } else {
        let recording = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../fixtures/terminal/claude-code.bin");
        term.feed(&std::fs::read(recording).expect("the recording"));
    }
    // The sixteen and the cursor, so a change of palette shows too.
    term.feed(b"\r\n");
    (0..16).for_each(|i| term.feed(format!("\x1b[{}m {i:>2} ", if i < 8 { 40 + i } else { 92 + i }).as_bytes()));
    term.feed(b"\x1b[0m\r\n");
    // LOOK_SEARCH=<needle>: search for it after a second, to photograph the hits.
    if let Ok(needle) = std::env::var("LOOK_SEARCH") {
        let t = term.clone();
        glib::timeout_add_seconds_local_once(1, move || t.search(&needle));
    }
    // LOOK_SELECTION=1: print what is selected, each second, to see a drag take.
    if std::env::var_os("LOOK_SELECTION").is_some() {
        let t = term.clone();
        glib::timeout_add_seconds_local(1, move || {
            println!("selection: {:?}", t.selection());
            glib::ControlFlow::Continue
        });
    }
    let w = gtk::Window::builder().title("look").child(&term.widget()).build();
    w.present();
    let next = std::cell::Cell::new(0);
    glib::timeout_add_seconds_local(secs, move || {
        next.set((next.get() + 1) % looks.len());
        term.set_look(&looks[next.get()]);
        glib::ControlFlow::Continue
    });
    let main = glib::MainLoop::new(None, false);
    let quit = main.clone();
    w.connect_close_request(move |_| {
        quit.quit();
        glib::Propagation::Proceed
    });
    main.run();
}
