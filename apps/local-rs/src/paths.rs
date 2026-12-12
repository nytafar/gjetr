//! Where the host leaves `local.endpoint` and where the control socket goes. Same rules as the
//! host (`apps/host/src/platform.ts`), so both find each other.

use std::path::PathBuf;

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

fn env(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

pub fn state_dir() -> PathBuf {
    if let Some(d) = env("GJETR_LIVE_STATE_DIR") {
        return d;
    }
    if cfg!(target_os = "macos") {
        return home().join("Library/Application Support/gjetr-live/state");
    }
    env("XDG_STATE_HOME").unwrap_or_else(|| home().join(".local/state")).join("gjetr-live")
}

pub fn runtime_dir() -> PathBuf {
    if let Some(d) = env("GJETR_LIVE_RUNTIME_DIR") {
        return d;
    }
    if !cfg!(target_os = "macos")
        && let Some(d) = env("XDG_RUNTIME_DIR")
    {
        return d.join("gjetr-live");
    }
    state_dir().join("run")
}
