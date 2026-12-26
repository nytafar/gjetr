//! A terminal as a GTK widget, whichever engine draws it. The engines are told apart in [`Engine`] and
//! nowhere else; `tests/contract.rs` holds each of them to the same.
//!
//! An engine knows nothing of the host: bytes go in, what the person types and what the emulator answers
//! come out.
#[cfg(feature = "ghostty-rs")]
mod ghostty_rs;
#[cfg(feature = "gtkghostty")]
mod gtkghostty;

#[cfg(not(any(feature = "gtkghostty", feature = "ghostty-rs")))]
compile_error!("gjetr-terminal needs an engine: the feature gtkghostty, ghostty-rs or both");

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
    /// The letter under the cursor; none: the engine's choice.
    pub cursor_text: Option<RGBA>,
    /// Marked text; none: the engine's choice, as for `selection_fg`.
    pub selection_bg: Option<RGBA>,
    pub selection_fg: Option<RGBA>,
    pub palette: [RGBA; 16],
}

/// More will come; whoever listens lets the ones it does not know pass.
#[derive(Debug, Clone, Copy, PartialEq)]
#[non_exhaustive]
pub enum Event<'a> {
    /// What the person typed or pasted, as the program is to read it.
    Keys(&'a [u8]),
    /// The emulator's own answers to the program's questions.
    Reply(&'a [u8]),
    /// The grid the widget has room for now.
    Grid(Grid),
    /// What the program calls itself (OSC 0 and 2).
    Title(&'a str),
    /// The working folder the program reports (OSC 7), as it gave it: a path or a `file://` URL.
    Folder(&'a str),
    /// The program rang the bell.
    Bell,
    /// The person asked to open a link (Ctrl and click, or a key): a URL or a file path. The app opens it.
    Link(&'a str),
    /// Something waits for the person's yes; [`Terminal::answer`] gives it.
    Ask(Ask<'a>),
    /// Search in the history: how many hits, and which one is selected. `selected` counts from the hit nearest
    /// the bottom (the newest), which is 0, up toward the oldest, `total - 1`: show it as `selected + 1` of
    /// `total`. `None`: not known (yet), or nothing selected.
    Found { total: Option<usize>, selected: Option<usize> },
}

/// What a terminal asks before it does it.
#[derive(Debug, Clone, Copy, PartialEq)]
#[non_exhaustive]
pub enum Ask<'a> {
    /// A paste that could run commands by itself (a line break, or the end of a bracketed paste); the text.
    Paste(&'a str),
    /// The program wants to read the clipboard (OSC 52).
    ClipboardRead,
    /// The program wants to put this on the clipboard (OSC 52).
    ClipboardWrite(&'a str),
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

    /// The marked text as it is copied: no trailing blanks, a wrapped line whole. None: nothing is marked.
    fn selection(&self) -> Option<String> {
        None
    }
    /// Marks the screen and all its history.
    fn select_all(&self) {}
    /// The marked text to the clipboard.
    fn copy(&self) {}
    /// The clipboard to the program, as a paste (bracketed if it asked), with the usual care for unsafe text.
    fn paste(&self) {}
    /// The person's answer to the last [`Event::Ask`].
    fn answer(&self, _yes: bool) {}
    /// Finds `needle` in the screen and the history and selects the hit nearest the bottom (`selected` 0),
    /// each time the needle changes; empty ends the search. Counts and the selection come as [`Event::Found`],
    /// once the search has them: the selection as soon as there is a hit on the screen, the total when the
    /// history has been searched.
    fn search(&self, _needle: &str) {}
    /// The next hit up, toward older ones (`older`), or down. It stops at the oldest and at the newest hit and
    /// does not wrap around, as in Ghostty 1.3.1 (libghostty-vt, from 1.4 on, wraps; our engines do not).
    fn search_next(&self, _older: bool) {}
}

/// A ground darker than the middle is a dark look, as a program asking with mode 2031 is to hear it.
pub(crate) fn dark(l: &Look) -> bool {
    0.299 * l.bg.red() + 0.587 * l.bg.green() + 0.114 * l.bg.blue() < 0.5
}

/// `CSI ? 997 ; 1 n` for dark, `2` for light.
#[cfg(feature = "gtkghostty")]
pub(crate) fn scheme_report(dark: bool) -> &'static [u8] {
    if dark { b"\x1b[?997;1n" } else { b"\x1b[?997;2n" }
}

/// The link in `line` at `column` (counted in characters), as Ctrl and a click finds it where the program
/// gave none (OSC 8): a URL with a scheme (`https://`, `mailto:` and the like) or a path (`/…`, `~/…`, `./…`,
/// `../…`). Brackets, quotes and a full stop around it are not part of it.
#[allow(dead_code)]
pub(crate) fn link_at(line: &str, column: usize) -> Option<String> {
    let chars: Vec<char> = line.chars().collect();
    let column = column.min(chars.len().checked_sub(1)?);
    let edge = |c: char| c.is_whitespace() || "\"'`<>()[]{}|".contains(c);
    if edge(chars[column]) {
        return None;
    }
    let start = (0..column).rev().find(|&i| edge(chars[i])).map_or(0, |i| i + 1);
    let end = (column..chars.len()).find(|&i| edge(chars[i])).unwrap_or(chars.len());
    let word: String = chars[start..end].iter().collect();
    let word = word.trim_end_matches(['.', ',', ';', ':', '!', '?']);
    let scheme = word.split_once(':').is_some_and(|(s, rest)| {
        let named = !s.is_empty() && s.chars().next().is_some_and(|c| c.is_ascii_alphabetic());
        let ok = s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c));
        named && ok && (rest.starts_with("//") || s == "mailto") && rest.len() > 2
    });
    let path = ["/", "~/", "./", "../"].iter().any(|p| word.starts_with(p)) && word.len() > 1;
    (scheme || path).then(|| word.to_owned())
}

/// The character in `line` that covers cell `cell`: wide characters take two cells, combining ones none.
#[allow(dead_code)]
pub(crate) fn char_at_cell(line: &str, cell: usize) -> usize {
    use gtk::glib::ffi::{g_unichar_iswide, g_unichar_iszerowidth};
    let mut at = 0;
    for (i, c) in line.chars().enumerate() {
        let width = if unsafe { g_unichar_iszerowidth(c as u32) } != 0 {
            0
        } else if unsafe { g_unichar_iswide(c as u32) } != 0 {
            2
        } else {
            1
        };
        if width > 0 && cell < at + width {
            return i;
        }
        at += width;
    }
    line.chars().count()
}

/// A folder as a program names it (OSC 7, `file://host/path`), as a path; another scheme as it is.
#[allow(dead_code)]
pub(crate) fn folder_of(uri: &str) -> String {
    gtk::glib::filename_from_uri(uri).map(|(p, _)| p.to_string_lossy().into_owned()).unwrap_or_else(|_| uri.to_owned())
}

#[cfg(test)]
mod tests {
    use super::{char_at_cell, link_at};

    #[test]
    fn links_in_plain_text() {
        let line = "see https://example.org/a?b=1. or (/tmp/x.log) and ~/notes, not this";
        let at = |s: &str| line.find(s).unwrap() + 2;
        assert_eq!(link_at(line, at("https")).as_deref(), Some("https://example.org/a?b=1"));
        assert_eq!(link_at(line, at("/tmp")).as_deref(), Some("/tmp/x.log"));
        assert_eq!(link_at(line, at("~/")).as_deref(), Some("~/notes"));
        assert_eq!(link_at(line, at("this")), None);
        assert_eq!(link_at(line, 1), None);
        assert_eq!(link_at(line, 3), None, "a blank");
        assert_eq!(link_at("mailto:someone@example.org", 3).as_deref(), Some("mailto:someone@example.org"));
        assert_eq!(link_at("a: b", 0), None);
        assert_eq!(link_at("", 0), None);
    }

    #[test]
    fn cells_to_characters() {
        let line = "漢字 see /tmp/x";
        assert_eq!(char_at_cell(line, 0), 0);
        assert_eq!(char_at_cell(line, 1), 0, "the second half of a wide one");
        assert_eq!(char_at_cell(line, 2), 1);
        assert_eq!(char_at_cell(line, 9), 7, "the slash");
        assert_eq!(link_at(line, char_at_cell(line, 11)).as_deref(), Some("/tmp/x"));
        assert_eq!(char_at_cell("e\u{301}x", 1), 2, "a combining accent takes no cell");
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    /// libghostty-vt drawn by GTK, with Pango's text (github.com/mfat/gtkghostty).
    #[cfg(feature = "gtkghostty")]
    GtkGhostty,
    /// A Rust port of Ghostty 1.3.1 (our fork): Ghostty's own surface, fed by us, drawing in a GL area.
    #[cfg(feature = "ghostty-rs")]
    GhosttyRs,
}

impl Engine {
    /// The first is the default: ghostty-rs, which draws as Ghostty does.
    pub const ALL: &[Engine] = &[
        #[cfg(feature = "ghostty-rs")]
        Engine::GhosttyRs,
        #[cfg(feature = "gtkghostty")]
        Engine::GtkGhostty,
    ];

    pub fn name(self) -> &'static str {
        match self {
            #[cfg(feature = "gtkghostty")]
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
            #[cfg(feature = "gtkghostty")]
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
            cursor_text: None,
            selection_bg: None,
            selection_fg: None,
            palette: [RGBA::BLACK; 16],
        };
        let mut cursor = None;
        for (k, v) in text.lines().filter_map(|l| l.split_once('=')) {
            let v = v.trim();
            match k.trim() {
                "foreground" => l.fg = v.parse().ok()?,
                "background" => l.bg = v.parse().ok()?,
                "cursor-color" => cursor = v.parse().ok(),
                "cursor-text" => l.cursor_text = v.parse().ok(),
                "selection-background" => l.selection_bg = v.parse().ok(),
                "selection-foreground" => l.selection_fg = v.parse().ok(),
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
