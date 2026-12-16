//! gjetr-live local mode: a native client for this machine's mic and speaker.
//!
//! `protocol` and `session` are the client core (no I/O); `driver` carries out what the session
//! decides over `link` (WebSocket) and `peer` (WebRTC + `audio`), and serves `control`.
pub mod audio;
pub mod control;
pub mod driver;
#[cfg(target_os = "macos")]
pub mod hotkey;
pub mod link;
pub mod paths;
pub mod peer;
pub mod protocol;
pub mod protocol3;
pub mod session;
