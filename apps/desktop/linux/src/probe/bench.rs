//! The workloads of `findings/terminal-bench-oma.md`, byte for byte where it matters, so the numbers
//! stand beside the ones the web terminals got on the same machine.
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gjetr_terminal::{Grid, Terminal};
use gtk::gdk;
use gtk::glib::{self, ControlFlow};
use gtk::prelude::*;
use serde_json::{Value, json};

use crate::meter::{self, Meter};

const CHUNK: usize = 64 * 1024;

fn fixture(name: &str) -> Vec<u8> {
    let dir = std::env::var_os("GJETR_FIXTURES").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("../../fixtures/terminal"));
    std::fs::read(dir.join(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// codex.bin repeated to at least 4 MiB, in the 64 KiB chunks hc sends.
fn four_mib() -> Vec<Vec<u8>> {
    let one = fixture("codex.bin");
    let all = one.repeat((4 * 1024 * 1024usize).div_ceil(one.len()));
    all.chunks(CHUNK).map(<[u8]>::to_vec).collect()
}

/// Claude Code's spinner and status block: 30 rows rewritten inside synchronized output.
pub fn ink_frame(n: usize, rows: usize) -> String {
    let spin: Vec<char> = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏".chars().collect();
    let mut s = String::from("\x1b[?2026h");
    for r in 0..30usize {
        let row = rows.saturating_sub(30) + r + 1;
        s += &format!(
            "\x1b[{row};1H\x1b[38;2;{};180;{}m{} \x1b[1mWorking\x1b[22m on step {r}: tokens {} · {:.1}s · esc to interrupt\x1b[0m\x1b[K",
            (n * 7 + r * 9) % 255,
            (r * 20) % 255,
            spin[(n + r) % 10],
            n * 13 + r,
            n as f64 / 20.
        );
    }
    s + "\x1b[?2026l"
}

/// A full screen in 24-bit colour, a new colour every eight cells.
pub fn dense_frame(n: usize, cols: usize, rows: usize) -> String {
    let chars = b"abcdefghijklmnopqrstuvwxyz0123456789#@%&*+=-";
    let mut s = String::from("\x1b[?2026h\x1b[H");
    for r in 0..rows {
        for c in (0..cols).step_by(8) {
            let k = (n * 31 + r * 17 + c) % 255;
            s += &format!("\x1b[38;2;{k};{};{};48;2;{};{};{}m", 255 - k, (k * 3) % 255, (k * 5) % 64, (r * 3) % 64, (c * 2) % 64);
            for j in 0..8 {
                s.push(chars[(n + r + c + j) % chars.len()] as char);
            }
        }
        if r + 1 < rows {
            s += "\r\n";
        }
    }
    s + "\x1b[0m\x1b[?2026l"
}

/// A recording of Claude Code and a box that shows the widths, to look at.
pub fn correct() -> Vec<u8> {
    [b"\x1b[2J\x1b[H".as_slice(), &fixture("claude-code.bin"), width_box().as_bytes()].concat()
}

/// Each row's right border lines up only when the widths match grapheme clustering (mode 2027).
fn width_box() -> String {
    let rows: [(&str, &str, usize); 7] = [
        ("ascii", "0123456789", 10),
        ("emoji", "👍🚀✅❌⚠️", 10),
        ("zwj", "👨‍👩‍👧‍👦🧑‍💻", 4),
        ("flags", "🇳🇴🇸🇪🇩🇰", 6),
        ("cjk", "漢字かな한글", 12),
        ("combining", "e\u{301} n\u{303} o\u{308} a\u{30A}", 7),
        ("claude", "⠋⠙⠹⠸ ✻ ✽ ⏺ ⎿", 11),
    ];
    let line = format!("{}┬{}", "─".repeat(11), "─".repeat(16));
    let mut out = format!("\x1b[22;1H\x1b[J┌{line}┐\r\n");
    for (l, c, w) in rows {
        out += &format!("│ {l:<10}│ {c}{} │\r\n", " ".repeat(14 - w));
    }
    out + &format!("└{}┘\r\ncols: 1234567890123456789012345678901\r\n", line.replace('┬', "┴"))
}

pub struct Run {
    pub work: String,
    pub secs: f64,
    pub shot: Option<PathBuf>,
}

pub fn start(run: Run, term: Rc<dyn Terminal>, window: gtk::Window, extra: Value) {
    let widget = term.widget();
    let clock = window.frame_clock().expect("a shown window has a frame clock");
    let meter = Meter::attach(&widget, &clock);
    let work = run.work.clone();
    let begin = Rc::new(Cell::new((0i64, 0f64)));
    let tree = Rc::new(meter::tree());

    let finish = {
        let (meter, begin, tree, term, widget, window) =
            (meter.clone(), begin.clone(), tree.clone(), term.clone(), widget.clone(), window.clone());
        let (shot, work) = (run.shot.clone(), work.clone());
        move |more: Value| {
            let (t0, cpu0) = begin.get();
            let ms = (glib::monotonic_time() - t0) as f64 / 1000.;
            let cpu = meter::cpu_ms(&tree) - cpu0;
            let Grid { cols, rows } = term.grid();
            let mut out = json!({
                "work": work, "grid": [cols, rows], "px": [widget.width(), widget.height()], "scale": window.scale_factor(),
                "gsk": window.renderer().map(|r| r.type_().name().to_string()),
                "ms": ms.round(), "cpuMs": cpu, "cpuPct": (cpu / ms * 100.).round(), "pssMb": meter::pss_mb(&meter::tree()), "frames": meter.stop(), "cpuBy": meter::by_name(&tree, ms),
            });
            for v in [&more, &extra] {
                for (k, x) in v.as_object().into_iter().flatten() {
                    out[k] = x.clone();
                }
            }
            if let Some(path) = &shot {
                save(&widget, path);
            }
            println!("{out}");
            window.close();
        }
    };
    let go = {
        let (meter, begin, tree) = (meter.clone(), begin.clone(), tree.clone());
        move || {
            begin.set((glib::monotonic_time(), meter::cpu_ms(&tree)));
            meter::mark(&tree);
            meter.start();
        }
    };

    match work.as_str() {
        "flood" => {
            let chunks = four_mib();
            go();
            let t0 = glib::monotonic_time();
            chunks.iter().for_each(|c| term.feed(c));
            let consumed = (glib::monotonic_time() - t0) as f64 / 1000.;
            let n = clock.frame_counter() + 1;
            widget.add_tick_callback(move |_, _| match meter.shown_from(n) {
                Some(at) => {
                    finish(json!({"consumedMs": consumed, "paintedMs": (at - t0) as f64 / 1000.}));
                    ControlFlow::Break
                }
                None => ControlFlow::Continue,
            });
        }
        "paced" => {
            let chunks = RefCell::new(four_mib().into_iter());
            go();
            let t = term.clone();
            widget.add_tick_callback(move |_, _| match chunks.borrow_mut().next() {
                Some(c) => {
                    t.feed(&c);
                    ControlFlow::Continue
                }
                None => {
                    finish(json!({"idealMs": 1070}));
                    ControlFlow::Break
                }
            });
        }
        "ink" => {
            term.feed(&fixture("codex.bin"));
            go();
            let (t, n) = (term.clone(), Cell::new(0));
            let until = glib::monotonic_time() + (run.secs * 1e6) as i64;
            let first = Cell::new(0.);
            glib::timeout_add_local(Duration::from_millis(50), move || {
                if n.get() == 20 {
                    first.set(meter::pss_mb(&meter::tree()));
                }
                if glib::monotonic_time() >= until {
                    finish(json!({"updates": n.get(), "pssEarlyMb": first.get()}));
                    return ControlFlow::Break;
                }
                t.feed(ink_frame(n.get(), t.grid().rows as usize).as_bytes());
                n.set(n.get() + 1);
                ControlFlow::Continue
            });
        }
        "dense" | "light" => {
            go();
            let light = work == "light";
            let (t, n) = (term.clone(), Cell::new(0));
            let until = glib::monotonic_time() + (run.secs * 1e6) as i64;
            widget.add_tick_callback(move |_, _| {
                if glib::monotonic_time() >= until {
                    finish(json!({"written": n.get()}));
                    return ControlFlow::Break;
                }
                let Grid { cols: c, rows: r } = t.grid();
                if light {
                    // One character per frame: what a frame costs when almost nothing changes.
                    t.feed(&[b'a' + (n.get() % 26) as u8]);
                    n.set(n.get() + 1);
                    return ControlFlow::Continue;
                }
                t.feed(dense_frame(n.get(), c as usize, r as usize).as_bytes());
                n.set(n.get() + 1);
                ControlFlow::Continue
            });
        }
        // One character at a time into a quiet screen: how long from the bytes to the frame being shown.
        "echo" => {
            term.feed(&fixture("claude-code.bin"));
            go();
            let asked: Rc<RefCell<Vec<(i64, i64)>>> = Rc::default();
            let (t, m, c, n) = (term.clone(), meter.clone(), clock.clone(), Cell::new(0u64));
            glib::timeout_add_local(Duration::from_millis(83), move || {
                if n.get() >= 120 {
                    let ms: Vec<f64> = asked.borrow().iter().filter_map(|(f, at)| Some((m.shown_from(*f)? - at) as f64 / 1000.)).collect();
                    finish(json!({"feedToShownMs": meter::stats(&ms)}));
                    return ControlFlow::Break;
                }
                t.feed(&[b'a' + (n.get() % 26) as u8]);
                asked.borrow_mut().push((c.frame_counter() + 1, glib::monotonic_time()));
                n.set(n.get() + 1);
                ControlFlow::Continue
            });
        }
        "correct" => {
            term.feed(&correct());
            go();
            glib::timeout_add_local_once(Duration::from_millis(900), move || finish(json!({})));
        }
        // Nothing happens: what the window costs at rest.
        "idle" => {
            term.feed(&fixture("claude-code.bin"));
            go();
            glib::timeout_add_local_once(Duration::from_secs_f64(run.secs), move || finish(json!({})));
        }
        other => panic!("no workload {other}"),
    }
}

/// The widget as it was last drawn, in device pixels. For one that moves, call it right after a frame.
pub fn save(w: &gtk::Widget, path: &std::path::Path) {
    let scale = w.scale_factor() as f32;
    let paintable = gtk::WidgetPaintable::new(Some(w));
    let snap = gtk::Snapshot::new();
    snap.scale(scale, scale);
    paintable.current_image().snapshot(&snap, w.width() as f64, w.height() as f64);
    let (Some(node), Some(renderer)) = (snap.to_node(), w.native().and_then(|n| n.renderer())) else {
        return eprintln!("shot: nothing drawn ({}x{}, mapped {})", w.width(), w.height(), w.is_mapped());
    };
    let tex: gdk::Texture = renderer.render_texture(node, None);
    tex.save_to_png(path).unwrap_or_else(|e| eprintln!("shot: {e}"));
}
