//! Gjetr on Linux: GTK 4, the pages in WebKitGTK and a native terminal. See ../README.md.
mod bench;
mod desktop;
mod files;
mod link;
mod meter;
mod pages;
mod probe;
mod pty;
mod shell;

use std::time::{Duration, Instant};

use gjetr_terminal::{Engine, Grid, Look};
use gtk::prelude::*;
use gtk::{gio, glib};

const HELP: &str = "gjetr-linux [--open term:<addr>] [--terminal] [--engine E] [--font F] [--font-size N] [--size WxH]
gjetr-linux --probe [-- program…]           a program of this machine, no host
gjetr-linux --bench W [--secs N] [--grid CxR]  idle flood paced ink dense light echo correct
gjetr-linux --emit ink|dense|light|correct SECS    a workload as a program's output
  --no-pages --float --still --separate --fullscreen --title T --shot P [--after SECS]";

/// Omarchy's current theme, else Ghostty's own dark.
fn look(font: &str, size: f64) -> Look {
    let theme = glib::home_dir().join(".local/state/omarchy/current/theme/ghostty.conf");
    let text = std::fs::read_to_string(theme).unwrap_or_default();
    Look::from_ghostty_theme(font, size, &text).or_else(|| Look::from_ghostty_theme(font, size, "")).expect("no theme is one")
}

/// The workload as a program's output, to run in any terminal.
fn emit(work: &str, secs: f64) {
    use std::io::Write;
    let (cols, rows) = (120, 40);
    let hz = if work == "ink" { 20. } else { 60. };
    let t0 = Instant::now();
    let mut out = std::io::stdout().lock();
    if work == "correct" {
        out.write_all(&bench::correct()).and_then(|_| out.flush()).ok();
        return std::thread::sleep(Duration::from_secs_f64(secs));
    }
    for n in 0..(secs * hz) as usize {
        let s = match work {
            "ink" => bench::ink_frame(n, rows),
            "dense" => bench::dense_frame(n, cols, rows),
            _ => ((b'a' + (n % 26) as u8) as char).to_string(),
        };
        out.write_all(s.as_bytes()).and_then(|_| out.flush()).ok();
        let next = t0 + Duration::from_secs_f64((n + 1) as f64 / hz);
        std::thread::sleep(next.saturating_duration_since(Instant::now()));
    }
}

fn main() -> glib::ExitCode {
    let (mut engine, mut font, mut font_size) = (Engine::ALL[0], "JetBrainsMono Nerd Font".to_owned(), 9.);
    let (mut probe, mut work, mut secs, mut grid, mut size) = (false, None, 6., None, None);
    let (mut open, mut terminal, mut shot, mut after, mut title) = (None, false, None, 6., "Gjetr probe".to_owned());
    let (mut no_pages, mut float, mut still, mut separate, mut fullscreen, mut run) = (false, false, false, false, false, vec![]);
    let mut args = std::env::args().skip(1);
    while let Some(k) = args.next() {
        let mut v = || args.next().unwrap_or_else(|| panic!("{k} needs a value\n{HELP}"));
        let num = |s: String| s.parse::<f64>().unwrap_or_else(|_| panic!("{s} is no number\n{HELP}"));
        let pair = |s: String| {
            s.split_once('x')
                .and_then(|(a, b)| Some((a.parse::<u16>().ok()?, b.parse::<u16>().ok()?)))
                .unwrap_or_else(|| panic!("{s} is not AxB\n{HELP}"))
        };
        match k.as_str() {
            "--emit" => {
                let work = v();
                emit(&work, num(v()));
                return glib::ExitCode::SUCCESS;
            }
            "--engine" => {
                engine = {
                    let n = v();
                    Engine::named(&n).unwrap_or_else(|| panic!("no engine {n}"))
                }
            }
            "--font" => font = v(),
            "--font-size" => font_size = num(v()),
            "--open" => open = Some(v()),
            "--terminal" => terminal = true,
            "--probe" => probe = true,
            "--bench" => work = Some(v()),
            "--secs" => secs = num(v()),
            "--after" => after = num(v()),
            "--grid" => grid = Some(pair(v())).map(|(cols, rows)| Grid { cols, rows }),
            "--size" => size = Some(pair(v())).map(|(w, h)| (w as i32, h as i32)),
            "--shot" => shot = Some(std::path::PathBuf::from(v())),
            "--title" => title = v(),
            "--no-pages" => no_pages = true,
            "--float" => float = true,
            "--still" => still = true,
            "--separate" => separate = true,
            "--fullscreen" => fullscreen = true,
            "--" => {
                probe = true;
                run = args.by_ref().collect();
            }
            _ => {
                eprintln!("{HELP}");
                return glib::ExitCode::FAILURE;
            }
        }
    }
    let look = look(&font, font_size);
    let share = !separate;
    let app = gtk::Application::builder().application_id("no.nyta.gjetr.linux").flags(gio::ApplicationFlags::NON_UNIQUE).build();
    app.connect_activate(move |app| {
        if probe || work.is_some() {
            let bench = work.clone().map(|w| (w, secs));
            probe::open(
                app,
                probe::Options {
                    engine,
                    look: look.clone(),
                    bench,
                    grid,
                    size,
                    pages: !no_pages,
                    float,
                    still,
                    share,
                    fullscreen,
                    shot: shot.clone(),
                    title: title.clone(),
                    run: run.clone(),
                },
            );
        } else {
            let shot = shot.clone().map(|p| (p, after));
            shell::open(
                app,
                shell::Options {
                    engine,
                    look: look.clone(),
                    open: open.clone(),
                    terminal,
                    size: size.unwrap_or((1400, 900)),
                    share,
                    shot,
                    log: std::env::var_os("GJETR_LOG").is_some(),
                },
            );
        }
    });
    app.run_with_args::<&str>(&[])
}
