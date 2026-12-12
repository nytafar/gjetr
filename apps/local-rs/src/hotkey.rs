//! macOS: a global toggle key (Linux binds `gjetr-live toggle` in the window manager instead).
//! The key needs an AppKit event loop on the main thread; local mode itself runs on another.

use anyhow::{Result, anyhow};
use global_hotkey::hotkey::HotKey;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use tokio::sync::mpsc;

use crate::driver::Event;

/// Keeps the key registered while alive.
pub struct Registered {
    _manager: GlobalHotKeyManager,
}

/// Registers an Electron-style accelerator such as `Control+Alt+Space`. Call on the main thread.
pub fn register(accelerator: &str, events: mpsc::UnboundedSender<Event>) -> Result<Registered> {
    let key: HotKey = accelerator.parse().map_err(|e| anyhow!("{e}"))?;
    let manager = GlobalHotKeyManager::new().map_err(|e| anyhow!("{e}"))?;
    manager.register(key).map_err(|e| anyhow!("{e}"))?;
    let id = key.id();
    GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
        if e.id() == id && e.state() == HotKeyState::Pressed {
            let _ = events.send(Event::Toggle);
        }
    }));
    Ok(Registered { _manager: manager })
}

/// Runs the AppKit event loop (no Dock icon, no menu). Never returns.
pub fn run_main_loop() {
    let mtm = MainThreadMarker::new().expect("run_main_loop on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.run();
}
