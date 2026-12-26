//! A terminal as a GTK widget, whichever engine draws it. The engines are told apart in [`Engine`] and
//! nowhere else; `tests/contract.rs` holds each of them to the same.
//!
//! An engine knows nothing of the host: bytes go in, what the person types and what the emulator answers
//! come out.
#[cfg(feature = "ghostty-rs")]
mod ghostty_rs;
mod gtkghostty;

use gtk::gdk::RGBA;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Grid {
    pub cols: u16,
    pub rows: u16,
}

/// How a terminal looks, in our words and not an engine's.
#[derive(Debug, Clone, PartialEq)]
pub struct Look {
    pub font: String,
    /// In points.
    pub size: f64,
    /// Between the text and the edge, in logical pixels.
    pub padding: u32,
    pub fg: RGBA,
    pub bg: RGBA,
    pub cursor: RGBA,
    pub palette: [RGBA; 16],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Event<'a> {
    /// What the person typed or pasted, as the program is to read it.
    Keys(&'a [u8]),
    /// The emulator's own answers to the program's questions.
    Reply(&'a [u8]),
    /// The grid the widget has room for now.
    Grid(Grid),
}

/// Main thread only, as GTK is.
pub trait Terminal {
    /// All there is to place, the same every time, with its own scrollbar if it has one.
    fn widget(&self) -> gtk::Widget;
    /// Gives the terminal the keyboard.
    fn focus(&self);
    /// Start clean: the screen, the history and the modes, as a new terminal.
    fn reset(&self);
    /// The program's bytes, cut anywhere. They are in the emulator when this returns; drawing comes with the
    /// next frame. The program's questions are answered through [`Event::Reply`] before then too.
    fn feed(&self, bytes: &[u8]);
    fn set_look(&self, look: &Look);
    /// The grid until the widget has been given room, and the size it asks for. After that the grid follows
    /// the room.
    fn want_grid(&self, grid: Grid);
    fn grid(&self) -> Grid;
    /// What the screen and its history say, one line per row, without trailing blanks.
    fn text(&self) -> String;
    /// One listener; a new one takes the place of the last.
    fn on_event(&self, f: Box<dyn Fn(Event)>);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    /// libghostty-vt drawn by GTK, with Pango's text (github.com/mfat/gtkghostty).
    GtkGhostty,
    /// A Rust port of Ghostty 1.3.1, its own renderer drawing in a GL area.
    #[cfg(feature = "ghostty-rs")]
    GhosttyRs,
}

impl Engine {
    pub const ALL: &[Engine] = &[
        Engine::GtkGhostty,
        #[cfg(feature = "ghostty-rs")]
        Engine::GhosttyRs,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Engine::GtkGhostty => "gtkghostty",
            #[cfg(feature = "ghostty-rs")]
            Engine::GhosttyRs => "ghostty-rs",
        }
    }
    pub fn named(name: &str) -> Option<Engine> {
        Self::ALL.iter().copied().find(|e| e.name() == name)
    }
    pub fn open(self, look: &Look) -> Box<dyn Terminal> {
        match self {
            Engine::GtkGhostty => Box::new(gtkghostty::GtkGhostty::new(look)),
            #[cfg(feature = "ghostty-rs")]
            Engine::GhosttyRs => Box::new(ghostty_rs::GhosttyRs::new(look)),
        }
    }
}

impl Look {
    /// Ghostty's own theme file format, over a font: `foreground`, `background`, `cursor-color`, `palette`.
    pub fn from_ghostty_theme(font: &str, size: f64, text: &str) -> Option<Look> {
        let mut l = Look {
            font: font.into(),
            size,
            padding: 14,
            fg: RGBA::WHITE,
            bg: RGBA::BLACK,
            cursor: RGBA::WHITE,
            palette: [RGBA::BLACK; 16],
        };
        let mut cursor = None;
        for (k, v) in text.lines().filter_map(|l| l.split_once('=')) {
            let v = v.trim();
            match k.trim() {
                "foreground" => l.fg = v.parse().ok()?,
                "background" => l.bg = v.parse().ok()?,
                "cursor-color" => cursor = v.parse().ok(),
                "palette" => {
                    let (i, c) = v.split_once('=')?;
                    if let Some(slot) = l.palette.get_mut(i.trim().parse::<usize>().ok()?) {
                        *slot = c.trim().parse().ok()?;
                    }
                }
                _ => {}
            }
        }
        l.cursor = cursor.unwrap_or(l.fg);
        Some(l)
    }
}
