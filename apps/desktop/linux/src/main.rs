//! A probe, not the app: Gjetr's pages in WebKitGTK and a native libghostty-vt terminal in one GTK 4
//! window. See README.md.
mod bench;
mod meter;
mod terminal;

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gtk::prelude::*;
use gtk::{gdk, gio, glib};
use serde_json::json;
use webkit6::prelude::*;

use terminal::{Terminal, Theme};

#[derive(Clone, Default)]
struct Args {
    bench: Option<String>,
    secs: Option<f64>,
    grid: Option<(u32, u32)>,
    size: Option<(i32, i32)>,
    pages: bool,
    float: bool,
    page_first: bool,
    fullscreen: bool,
    still: bool,
    font: Option<String>,
    shot: Option<PathBuf>,
    title: Option<String>,
    run: Vec<String>,
}

fn args() -> Args {
    let mut a = Args { pages: true, ..Default::default() };
    let mut it = std::env::args().skip(1);
    let pair = |s: String| {
        let (x, y) = s.split_once('x').expect("AxB");
        (x.parse().unwrap(), y.parse().unwrap())
    };
    while let Some(k) = it.next() {
        let mut v = || it.next().unwrap_or_else(|| panic!("{k} needs a value"));
        match k.as_str() {
            "--bench" => a.bench = Some(v()),
            "--secs" => a.secs = v().parse().ok(),
            "--grid" => a.grid = Some(pair(v())),
            "--size" => a.size = Some(pair(v())).map(|(w, h)| (w as i32, h as i32)),
            "--no-pages" => a.pages = false,
            "--float" => a.float = true,
            "--page" => a.page_first = true,
            "--still" => a.still = true,
            "--fullscreen" => a.fullscreen = true,
            "--font" => a.font = Some(v()),
            "--shot" => a.shot = Some(v().into()),
            "--title" => a.title = Some(v()),
            "--" => a.run = it.by_ref().collect(),
            _ => panic!("unknown option {k}"),
        }
    }
    a
}

fn dist() -> PathBuf {
    std::env::var_os("GJETR_UI_DIST").map(PathBuf::from).unwrap_or_else(|| "../../apps/ui/dist".into())
}

/// Serves the built pages at gjetr://app/, as the other shells do.
fn serve_pages(ctx: &webkit6::WebContext) {
    let root = dist().canonicalize().expect("apps/ui/dist: build the pages first (npm run build -w @gjetr/ui)");
    ctx.register_uri_scheme("gjetr", move |req| {
        let path = req.path().unwrap_or_default();
        let file = root.join(path.trim_start_matches('/'));
        let body = file.canonicalize().ok().filter(|f| f.starts_with(&root)).and_then(|f| std::fs::read(f).ok());
        let Some(body) = body else {
            req.finish_error(&mut glib::Error::new(gio::IOErrorEnum::NotFound, &path));
            return;
        };
        let mime = match file.extension().and_then(|e| e.to_str()) {
            Some("html") => "text/html",
            Some("js") => "text/javascript",
            Some("css") => "text/css",
            Some("woff2") => "font/woff2",
            Some("svg") => "image/svg+xml",
            Some("json" | "map") => "application/json",
            _ => "application/octet-stream",
        };
        let len = body.len() as i64;
        req.finish(&gio::MemoryInputStream::from_bytes(&glib::Bytes::from_owned(body)), len, Some(mime));
    });
    if let Some(s) = ctx.security_manager() {
        s.register_uri_scheme_as_secure("gjetr");
        s.register_uri_scheme_as_cors_enabled("gjetr");
    }
}

/// `still` stops the pages' endless animations (the rings of agents at work), to see what they cost.
fn page(ctx: &webkit6::WebContext, path: &str, still: bool) -> webkit6::WebView {
    let v = webkit6::WebView::builder().web_context(ctx).hexpand(true).vexpand(true).build();
    v.set_background_color(&gdk::RGBA::new(0.095, 0.095, 0.105, 1.));
    if still && let Some(ucm) = v.user_content_manager() {
        let css = "*, *::before, *::after { animation: none !important; }";
        let everywhere = webkit6::UserContentInjectedFrames::AllFrames;
        ucm.add_style_sheet(&webkit6::UserStyleSheet::new(css, everywhere, webkit6::UserStyleLevel::User, &[], &[]));
    }
    v.load_uri(&format!("gjetr://app/{path}"));
    v
}

fn build(app: &gtk::Application, a: Args) {
    let css = gtk::CssProvider::new();
    css.load_from_string(
        ".float { border-radius: 14px; box-shadow: 0 10px 40px rgba(0,0,0,.45); }
         paned > separator { background: rgba(255,255,255,.08); min-width: 1px; }",
    );
    gtk::style_context_add_provider_for_display(&gdk::Display::default().unwrap(), &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

    let theme = Theme::omarchy();
    let font = a.font.clone().unwrap_or_else(|| "JetBrainsMono Nerd Font 9".into());
    let term = Terminal::new(&font, theme.as_ref());
    if let Some((c, r)) = a.grid {
        term.set_grid(c, r);
    }
    let scroller = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).hexpand(true).vexpand(true).build();
    scroller.set_child(Some(&term.0));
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
    let mut views: Vec<webkit6::WebView> = vec![];
    if a.pages {
        let ctx = webkit6::WebContext::new();
        serve_pages(&ctx);
        let agents = page(&ctx, "agents.html?embed=1", a.still);
        let session = page(&ctx, "native.html?embed=1&rounds=12", a.still);
        let over = page(&ctx, "workspace.html?embed=1", a.still);
        // The panel lets the terminal through, to see that the two are composed and not stacked.
        over.set_background_color(&gdk::RGBA::new(0.095, 0.095, 0.105, 0.82));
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
        views = vec![agents, session, over];
    } else {
        overlay.set_child(Some(&stack));
    }
    stack.set_visible_child_name(if a.page_first && a.pages { "page" } else { "terminal" });

    let window = gtk::ApplicationWindow::builder()
        .application(app)
        .title(a.title.as_deref().unwrap_or("Gjetr (GTK 4 probe)"))
        .decorated(false)
        .child(&overlay)
        .build();
    let (w, h) = a.size.unwrap_or(if a.grid.is_some() { (-1, -1) } else { (1400, 900) });
    window.set_default_size(w, h);

    // Ctrl+Shift, so that every plain chord still reaches the terminal.
    let keys = gtk::EventControllerKey::new();
    keys.set_propagation_phase(gtk::PropagationPhase::Capture);
    let focus: Rc<RefCell<Vec<gtk::Widget>>> = Rc::default();
    if let [agents, session, over] = &views[..] {
        focus.borrow_mut().extend([agents.clone().upcast(), session.clone().upcast(), over.clone().upcast()]);
    }
    let (s, t, f, fo) = (stack.clone(), term.0.clone(), float.clone(), focus.clone());
    keys.connect_key_pressed(move |_, key, _, mods| {
        if !mods.contains(gdk::ModifierType::CONTROL_MASK | gdk::ModifierType::SHIFT_MASK) || fo.borrow().is_empty() {
            return glib::Propagation::Proceed;
        }
        let middle = |s: &gtk::Stack| if s.visible_child_name().as_deref() == Some("page") { fo.borrow()[1].clone() } else { t.clone() };
        match key {
            gdk::Key::J | gdk::Key::j => {
                let page = s.visible_child_name().as_deref() == Some("page");
                s.set_visible_child_name(if page { "terminal" } else { "page" });
                middle(&s).grab_focus();
            }
            gdk::Key::K | gdk::Key::k => {
                f.set_visible(!f.is_visible());
                if f.is_visible() { fo.borrow()[2].grab_focus() } else { middle(&s).grab_focus() };
            }
            gdk::Key::H | gdk::Key::h => drop(fo.borrow()[0].grab_focus()),
            gdk::Key::L | gdk::Key::l => drop(middle(&s).grab_focus()),
            _ => return glib::Propagation::Proceed,
        }
        glib::Propagation::Stop
    });
    window.add_controller(keys);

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
    term.0.grab_focus();

    if let Some(work) = a.bench.clone() {
        let run = bench::Run { work, secs: a.secs.unwrap_or(6.), shot: a.shot.clone() };
        let extra = json!({"pages": a.pages, "float": a.float, "font": font, "still": a.still});
        // Let the window, the fonts and the pages settle first.
        let settle = if a.pages { 3500 } else { 900 };
        let w: gtk::Window = window.upcast();
        glib::timeout_add_local_once(Duration::from_millis(settle), move || bench::start(run, term, w, extra));
    } else {
        let argv = if a.run.is_empty() { vec![std::env::var("SHELL").unwrap_or("/bin/bash".into())] } else { a.run.clone() };
        let t = term.clone();
        glib::idle_add_local_once(move || {
            if let Err(e) = t.spawn(&argv) {
                t.feed(e.to_string().as_bytes());
            }
        });
    }
}

/// `--emit ink|dense|light <secs>`: the workload as a program's output, to run in any terminal.
fn emit(work: &str, secs: f64) {
    use std::io::Write;
    let (cols, rows) = (120, 40);
    let hz = if work == "ink" { 20. } else { 60. };
    let t0 = std::time::Instant::now();
    let mut out = std::io::stdout().lock();
    for n in 0..(secs * hz) as usize {
        let s = match work {
            "ink" => bench::ink_frame(n, rows),
            "dense" => bench::dense_frame(n, cols, rows),
            _ => ((b'a' + (n % 26) as u8) as char).to_string(),
        };
        out.write_all(s.as_bytes()).and_then(|_| out.flush()).ok();
        let next = t0 + Duration::from_secs_f64((n + 1) as f64 / hz);
        std::thread::sleep(next.saturating_duration_since(std::time::Instant::now()));
    }
}

fn main() -> glib::ExitCode {
    let raw: Vec<String> = std::env::args().collect();
    if let [_, flag, work, secs] = &raw[..]
        && flag == "--emit"
    {
        emit(work, secs.parse().expect("seconds"));
        return glib::ExitCode::SUCCESS;
    }
    let a = args();
    let app = gtk::Application::builder().application_id("no.nyta.gjetr.linuxprobe").flags(gio::ApplicationFlags::NON_UNIQUE).build();
    app.connect_activate(move |app| build(app, a.clone()));
    app.run_with_args::<&str>(&[])
}
