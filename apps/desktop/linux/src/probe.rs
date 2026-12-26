//! The measuring window: a terminal of any engine beside the pages with their gallery data. No host.
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gjetr_terminal::{Engine, Grid, Look, Terminal};
use gtk::prelude::*;
use gtk::{gdk, gio, glib};
use serde_json::json;
use webkit6::prelude::*;

use crate::pages::Pages;
use crate::{bench, pty};

#[derive(Clone)]
pub struct Options {
    pub engine: Engine,
    pub look: Look,
    pub bench: Option<(String, f64)>,
    pub grid: Option<Grid>,
    pub size: Option<(i32, i32)>,
    pub pages: bool,
    pub float: bool,
    pub still: bool,
    pub share: bool,
    pub fullscreen: bool,
    pub shot: Option<PathBuf>,
    pub title: String,
    pub run: Vec<String>,
}

/// Stops the pages' endless animations (the rings of agents at work), to see what they cost.
const STILL: &str = "*, *::before, *::after { animation: none !important; }";

pub fn open(app: &gtk::Application, a: Options) {
    let css = gtk::CssProvider::new();
    css.load_from_string(
        ".float { border-radius: 14px; box-shadow: 0 10px 40px rgba(0,0,0,.45); }
         paned > separator { background: rgba(255,255,255,.08); min-width: 1px; }",
    );
    gtk::style_context_add_provider_for_display(&gdk::Display::default().unwrap(), &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

    let term: Rc<dyn Terminal> = a.engine.open(&a.look).into();
    let widget = term.widget();
    if let Some(g) = a.grid {
        term.want_grid(g);
    }
    let scroller = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).hexpand(true).vexpand(true).build();
    scroller.set_child(Some(&widget));
    if a.grid.is_some() && a.size.is_none() {
        scroller.set_propagate_natural_width(true);
        scroller.set_propagate_natural_height(true);
    }

    let stack = gtk::Stack::new();
    stack.add_named(&scroller, Some("terminal"));
    let overlay = gtk::Overlay::new();
    let float = gtk::Box::builder()
        .halign(gtk::Align::End)
        .valign(gtk::Align::End)
        .margin_end(28)
        .margin_bottom(28)
        .width_request(380)
        .height_request(460)
        .overflow(gtk::Overflow::Hidden)
        .css_classes(["float"])
        .visible(a.float)
        .build();
    if a.pages {
        let pages = Pages::new(a.share);
        let grey = |alpha| gdk::RGBA::new(0.095, 0.095, 0.105, alpha);
        let css = a.still.then_some(STILL);
        let agents = pages.open("agents.html?embed=1", grey(1.), css, None);
        let session = pages.open("native.html?embed=1&rounds=12", grey(1.), css, None);
        // The panel lets the terminal through, to see that the two are composed and not stacked.
        let over = pages.open("workspace.html?embed=1", grey(0.82), css, None);
        over.connect_load_changed(|v, e| {
            if e == webkit6::LoadEvent::Finished {
                let js = "document.documentElement.style.background='transparent';document.body.style.background='transparent'";
                v.evaluate_javascript(js, None, None, gio::Cancellable::NONE, |_| {});
            }
        });
        stack.add_named(&session, Some("page"));
        float.append(&over);
        let paned = gtk::Paned::builder().position(330).wide_handle(false).shrink_start_child(false).build();
        paned.set_start_child(Some(&agents));
        paned.set_end_child(Some(&stack));
        overlay.set_child(Some(&paned));
        overlay.add_overlay(&float);
    } else {
        overlay.set_child(Some(&stack));
    }
    stack.set_visible_child_name("terminal");

    let window = gtk::ApplicationWindow::builder()
        .application(app)
        .title(&a.title)
        .decorated(false)
        .child(&overlay)
        .build();
    let (w, h) = a.size.unwrap_or(if a.grid.is_some() { (-1, -1) } else { (1400, 900) });
    window.set_default_size(w, h);

    if a.fullscreen {
        // Only this window is composited then, so the compositor's other work stays out of the numbers.
        // The terminal keeps the size it was asked for.
        if a.grid.is_some() {
            scroller.set_halign(gtk::Align::Start);
            scroller.set_valign(gtk::Align::Start);
        }
        window.fullscreen();
    }
    window.present();
    widget.grab_focus();

    if let Some((work, secs)) = a.bench {
        let run = bench::Run { work, secs, shot: a.shot };
        let extra = json!({"engine": a.engine.name(), "pages": a.pages, "float": a.float, "still": a.still, "share": a.share});
        // Let the window, the fonts and the pages settle first.
        let settle = if a.pages { 3500 } else { 900 };
        let w: gtk::Window = window.upcast();
        glib::timeout_add_local_once(Duration::from_millis(settle), move || bench::start(run, term, w, extra));
        return;
    }
    let argv = if a.run.is_empty() { vec![std::env::var("SHELL").unwrap_or("/bin/bash".into())] } else { a.run };
    glib::idle_add_local_once(move || {
        if let Err(e) = pty::run(term.clone(), &argv, move || window.close()) {
            term.feed(e.to_string().as_bytes());
        }
    });
}
