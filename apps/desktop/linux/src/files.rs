//! The files the reader may edit, in `~/.config/gjetr/` as on the Mac: `settings.json` and `keys.json`.
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use gtk::prelude::*;
use gtk::{gio, glib};

/// `GJETR_CONFIG_DIR` is for trying things without touching one's own.
pub fn dir() -> PathBuf {
    std::env::var_os("GJETR_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| glib::user_config_dir().join("gjetr"))
}

/// The text; empty when there is no file yet.
pub fn read(name: &str) -> std::io::Result<String> {
    match std::fs::read_to_string(dir().join(name)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        r => r,
    }
}

/// Whole or not at all, and through a link to where the file really is (dotfiles are often links).
pub fn write(name: &str, text: &str) -> std::io::Result<()> {
    let at = dir().join(name);
    let at = at.canonicalize().unwrap_or(at);
    std::fs::create_dir_all(at.parent().unwrap_or(Path::new(".")))?;
    let new = at.with_extension(format!("{}.new", std::process::id()));
    std::fs::write(&new, text).and_then(|()| std::fs::rename(&new, &at)).inspect_err(|_| drop(std::fs::remove_file(&new)))
}

/// Calls back with a file's name shortly after it changed. Kept as long as what is returned is.
pub fn watch(changed: impl Fn(&str) + 'static) -> Option<gio::FileMonitor> {
    std::fs::create_dir_all(dir()).ok()?;
    let m = gio::File::for_path(dir()).monitor_directory(gio::FileMonitorFlags::WATCH_MOVES, gio::Cancellable::NONE).ok()?;
    let changed = Rc::new(changed);
    let waiting: Rc<RefCell<Vec<String>>> = Rc::default();
    m.connect_changed(move |_, file, other, _| {
        for name in [Some(file), other].into_iter().flatten().filter_map(|f| f.basename()) {
            let name = name.to_string_lossy().into_owned();
            if !name.ends_with(".json") || waiting.borrow().contains(&name) {
                continue;
            }
            waiting.borrow_mut().push(name.clone());
            let (changed, waiting) = (changed.clone(), waiting.clone());
            glib::timeout_add_local_once(Duration::from_millis(100), move || {
                waiting.borrow_mut().retain(|n| *n != name);
                changed(&name);
            });
        }
    });
    Some(m)
}
