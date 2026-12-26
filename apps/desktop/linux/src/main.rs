//! Gjetr on Linux: GTK 4, the pages in WebKitGTK and a native terminal. See ../README.md.
mod bar;
mod confirm;
mod desktop;
mod files;
mod find;
mod http;
mod images;
mod link;
mod notes;
mod pages;
mod pair;
mod shell;
mod shortcuts;
mod sound;
mod strip;
mod style;
mod window;

use std::cell::RefCell;
use std::rc::Rc;

use gjetr_terminal::{Engine, Look};
use gtk::prelude::*;
use gtk::{gio, glib};

use shell::Shell;

/// Also the icon's name, the `.desktop` file's, and what Hyprland knows the window by.
pub const APP_ID: &str = "no.nyta.gjetr";

const HELP: &str = "gjetr-app                       opens Gjetr, or brings it to the front
gjetr-app open term:<addr>      opens an agent
gjetr-app <action>              what a key does: agent.find, view.toggle, agent.approve, voice.dictate, … (keys.json)
gjetr-app gjetr://pair?e=…      fills in the form for pairing with a host
  --engine E    what draws the terminals, this time (Settings, Views has the lasting choice)
  --size WxH    the window's first size";

/// The words of a command line, after the program's own name.
struct Said {
    engine: Option<Engine>,
    size: Option<(i32, i32)>,
    words: Vec<String>,
}

fn read(args: impl Iterator<Item = String>) -> Result<Said, String> {
    let mut said = Said { engine: None, size: None, words: vec![] };
    let mut args = args;
    while let Some(k) = args.next() {
        match k.as_str() {
            "--engine" => {
                let n = args.next().unwrap_or_default();
                let names = || Engine::ALL.iter().map(|e| e.name()).collect::<Vec<_>>().join(", ");
                said.engine = Some(Engine::named(&n).ok_or_else(|| format!("No engine {n}. There are: {}.", names()))?);
            }
            "--size" => {
                let v = args.next().unwrap_or_default();
                let read = v.split_once('x').and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?)));
                said.size = Some(read.ok_or_else(|| format!("{v} is not WxH."))?);
            }
            "-h" | "--help" => return Err(HELP.into()),
            k if k.starts_with('-') => return Err(format!("{k}?\n{HELP}")),
            _ => said.words.push(k),
        }
    }
    Ok(said)
}

/// What the words ask of the app that runs.
fn obey(shell: &Rc<Shell>, words: &[String]) {
    match words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => shell.raise(None),
        ["open", key] => {
            shell.raise(None);
            shell.show(key, None);
        }
        [uri] if uri.starts_with("gjetr:") => {
            shell.raise(None);
            if let Some(e) = pair::of_link(uri) {
                shell.open_pairing(&e);
            }
        }
        // An answer or a word to the agent needs no window; the rest is to look at.
        [action] => {
            if !action.starts_with("agent.approve") && !action.starts_with("agent.deny") && !action.starts_with("call.") {
                shell.raise(None);
            }
            shell.perform(action);
        }
        _ => eprintln!("{HELP}"),
    }
}

fn actions(app: &gtk::Application, shell: &Rc<Shell>) {
    let add = |name: &str, f: fn(&Rc<Shell>, &str)| {
        let a = gio::SimpleAction::new(name, Some(glib::VariantTy::STRING));
        let s = shell.clone();
        a.connect_activate(move |_, v| f(&s, v.and_then(|v| v.str()).unwrap_or_default()));
        app.add_action(&a);
    };
    add("do", |s, action| s.perform(action));
    add("open", |s, key| s.show(key, None));
}

/// Clears this process's words where others on the machine can read them (`/proc/<pid>/cmdline`): a pairing link
/// holds a key. Afterwards they are only in `args`.
fn forget_the_words(args: &[String]) {
    if !args.iter().any(|a| a.starts_with("gjetr:")) {
        return;
    }
    let stat = std::fs::read_to_string("/proc/self/stat").unwrap_or_default();
    // Counted from after the program's name, which can hold anything.
    let fields: Vec<&str> = stat.rsplit_once(')').map_or(vec![], |s| s.1.split_whitespace().collect());
    let at = |i: usize| fields.get(i).and_then(|f| f.parse::<usize>().ok());
    // arg_start and arg_end are fields 48 and 49, and the first here is number 3.
    if let (Some(start), Some(end)) = (at(45), at(46))
        && start != 0
        && end > start
    {
        // SAFETY: the kernel's own word for where this process's arguments are, in writable memory of its stack.
        // Nothing holds a reference to them: `args` is a copy, and GTK is given that.
        unsafe { std::ptr::write_bytes(start as *mut u8, 0, end - start) };
    }
}

fn main() -> glib::ExitCode {
    let args: Vec<String> = std::env::args().collect();
    forget_the_words(&args);
    // Said here, before there is an app to send it to.
    if let Err(e) = read(args.iter().skip(1).cloned()) {
        eprintln!("{e}");
        return if e == HELP { glib::ExitCode::SUCCESS } else { glib::ExitCode::FAILURE };
    }
    // `GJETR_APP_ID` is for one beside the one that runs, with what it remembers for itself.
    let id = std::env::var("GJETR_APP_ID").unwrap_or_else(|_| APP_ID.into());
    glib::set_prgname(Some(id.as_str()));
    let app = gtk::Application::builder().application_id(id).flags(gio::ApplicationFlags::HANDLES_COMMAND_LINE).build();
    let shell: Rc<RefCell<Option<Rc<Shell>>>> = Rc::default();
    let held = shell.clone();
    app.connect_command_line(move |app, line| {
        let args = line.arguments().into_iter().skip(1).map(|a| a.to_string_lossy().into_owned());
        let Ok(said) = read(args) else { return glib::ExitCode::FAILURE };
        let first = held.borrow().is_none();
        if first {
            let o = shell::Options {
                engine: said.engine,
                look: Look::from_ghostty_theme("monospace", 9., "").expect("no theme is one"),
                size: said.size.unwrap_or((1400, 900)),
                share: true,
                log: std::env::var_os("GJETR_LOG").is_some(),
            };
            let s = shell::open(app, o);
            actions(app, &s);
            let (s2, h) = (Rc::downgrade(&s), held.clone());
            s.window().connect_close_request(move |w| {
                let Some(s2) = s2.upgrade() else { return glib::Propagation::Proceed };
                s2.rest();
                if s2.stays() {
                    w.set_visible(false);
                    return glib::Propagation::Stop;
                }
                s2.close();
                h.take();
                glib::Propagation::Proceed
            });
            *held.borrow_mut() = Some(s);
        }
        let s = held.borrow().clone();
        if let Some(s) = s.filter(|_| !first || !said.words.is_empty()) {
            obey(&s, &said.words);
        }
        glib::ExitCode::SUCCESS
    });
    app.run_with_args(&args)
}
