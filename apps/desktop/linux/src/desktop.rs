//! What the desktop says about itself: Omarchy's theme and font, and Hyprland's corners. Elsewhere it is the
//! toolkit's dark setting and nothing more.
use std::cell::RefCell;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gjetr_core::theme::{Desktop, DesktopTheme};
use gtk::prelude::*;
use gtk::{gio, glib};
use webkit6::javascriptcore as jsc;

/// Omarchy's own, for what is current: `theme.name` and `theme/colors.toml` (the folder is swapped whole).
/// `GJETR_OMARCHY` is another such folder, to see a theme without changing the desktop's.
fn current() -> PathBuf {
    std::env::var_os("GJETR_OMARCHY").map(PathBuf::from).unwrap_or_else(|| glib::home_dir().join(".local/state/omarchy/current"))
}

/// Omarchy's theme as one of ours, by the script the pages' build leaves (pages/theme.ts). The engine is there
/// for WebKit already, and is let go again: a theme changes a few times a day at most.
fn theme(script: &str) -> Option<DesktopTheme> {
    let colors = std::fs::read_to_string(current().join("theme/colors.toml")).ok().filter(|t| t.len() < 64 * 1024)?;
    let name = std::fs::read_to_string(current().join("theme.name")).unwrap_or_default();
    let js = jsc::Context::new();
    js.evaluate(script);
    let arg = |s: &str| serde_json::Value::from(s).to_string();
    let made = js.evaluate(&format!("gjetrOmarchy({}, {})", arg(&name), arg(&colors)));
    if let Some(e) = js.exception() {
        eprintln!("theme: {}: {}", name.trim(), e.message().unwrap_or_default());
        return None;
    }
    DesktopTheme::read(&made?.to_str())
}

/// One question to Hyprland, on its own socket. It answers at once or is not there.
pub fn hyprland(ask: &str) -> Option<String> {
    let instance = std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE")?;
    let at = glib::user_runtime_dir().join("hypr").join(instance).join(".socket.sock");
    let mut s = std::os::unix::net::UnixStream::connect(at).ok()?;
    s.set_read_timeout(Some(Duration::from_millis(300))).ok()?;
    s.write_all(ask.as_bytes()).ok()?;
    let mut said = String::new();
    s.read_to_string(&mut said).ok()?;
    Some(said)
}

/// Tags this window as a terminal, by the name Omarchy's copy and paste keys go by (default/hypr/apps/terminals.lua).
pub fn be_a_terminal() {
    let Some(windows) = hyprland("j/clients").and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) else { return };
    let me = std::process::id();
    let mine = windows.as_array().into_iter().flatten().filter(|w| w["pid"] == me).filter_map(|w| w["address"].as_str());
    for address in mine {
        // Hyprland with its settings in Lua, and before that.
        let lua = format!("/dispatch hl.dsp.window.tag({{ tag = \"+terminal\", window = \"address:{address}\" }})");
        if hyprland(&lua).is_none_or(|said| said.trim() != "ok") {
            hyprland(&format!("/dispatch tagwindow +terminal address:{address}"));
        }
    }
}

fn rounding() -> Option<u32> {
    let said: serde_json::Value = serde_json::from_str(&hyprland("j/getoption decoration:rounding")?).ok()?;
    said["int"].as_u64().map(|n| n as u32)
}

/// What `monospace` is here; Omarchy's font setting is that.
fn mono() -> Option<String> {
    let context = gtk::Label::new(None).create_pango_context();
    let font = context.load_font(&gtk::pango::FontDescription::from_string("monospace 12"))?;
    font.describe().family().map(Into::into)
}

fn dark() -> bool {
    let known = gio::SettingsSchemaSource::default().and_then(|s| s.lookup("org.gnome.desktop.interface", true));
    known.is_some_and(|s| s.has_key("color-scheme"))
        && gio::Settings::new("org.gnome.desktop.interface").string("color-scheme") == "prefer-dark"
}

pub fn read(script: &str) -> Desktop {
    Desktop { dark: dark(), theme: theme(script), rounding: rounding(), mono: mono(), notifies: true }
}

/// Calls back a moment after something it says may have changed. Kept as long as what is returned is.
pub struct Watch {
    _files: Vec<gio::FileMonitor>,
    _settings: Option<gio::Settings>,
}

pub fn watch(changed: impl Fn() + 'static) -> Watch {
    let changed = Rc::new(changed);
    let waiting: Rc<RefCell<Option<glib::SourceId>>> = Rc::default();
    let soon = move || {
        if let Some(t) = waiting.take() {
            t.remove();
        }
        let (changed, done) = (changed.clone(), waiting.clone());
        // Omarchy writes many files for one theme; the last of them is what counts.
        *waiting.borrow_mut() = Some(glib::timeout_add_local_once(Duration::from_millis(150), move || {
            done.take();
            changed();
        }));
    };
    let soon = Rc::new(soon);
    let dirs = [current(), current().join("theme"), glib::user_config_dir().join("fontconfig")];
    let files = dirs.iter().filter_map(|d| {
        let m = gio::File::for_path(d).monitor_directory(gio::FileMonitorFlags::WATCH_MOVES, gio::Cancellable::NONE).ok()?;
        let soon = soon.clone();
        m.connect_changed(move |_, _, _, _| soon());
        Some(m)
    });
    let files = files.collect();
    let schema = gio::SettingsSchemaSource::default().and_then(|s| s.lookup("org.gnome.desktop.interface", true));
    let settings = schema.map(|_| {
        let s = gio::Settings::new("org.gnome.desktop.interface");
        s.connect_changed(Some("color-scheme"), move |_, _| soon());
        s
    });
    Watch { _files: files, _settings: settings }
}
