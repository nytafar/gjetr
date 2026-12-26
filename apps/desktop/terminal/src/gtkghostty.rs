//! gtkghostty: libghostty-vt's emulator drawn with GtkSnapshot and Pango. It does its own keys, input
//! methods, selection, clipboard and scrolling; this adapter adds search counts, links on Ctrl and a click,
//! the question before an unsafe paste, and the title, folder and bell as events.
use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_void};
use std::rc::Rc;

use gtk::gdk;
use gtk::glib::{self, translate::*};
use gtk::prelude::*;

use crate::{Ask, Event, Grid, Look, Terminal};

type Raw = c_void;

unsafe extern "C" {
    fn gtk_ghostty_terminal_new() -> *mut gtk::ffi::GtkWidget;
    fn gtk_ghostty_terminal_feed_data(t: *mut Raw, data: *const u8, len: usize);
    fn gtk_ghostty_terminal_reset(t: *mut Raw);
    fn gtk_ghostty_terminal_get_text(t: *mut Raw) -> *mut c_char;
    fn gtk_ghostty_terminal_set_grid_size(t: *mut Raw, cols: u32, rows: u32);
    fn gtk_ghostty_terminal_get_columns(t: *mut Raw) -> u32;
    fn gtk_ghostty_terminal_get_rows(t: *mut Raw) -> u32;
    fn gtk_ghostty_terminal_set_font_desc(t: *mut Raw, d: *const gtk::pango::ffi::PangoFontDescription);
    fn gtk_ghostty_terminal_set_padding(t: *mut Raw, x: u32, y: u32);
    fn gtk_ghostty_terminal_set_scrollback_lines(t: *mut Raw, lines: u32);
    fn gtk_ghostty_terminal_set_cursor_blink(t: *mut Raw, blink: glib::ffi::gboolean);
    fn gtk_ghostty_terminal_get_selected_text(t: *mut Raw) -> *mut c_char;
    fn gtk_ghostty_terminal_unselect_all(t: *mut Raw);
    fn gtk_ghostty_terminal_select_all(t: *mut Raw);
    fn gtk_ghostty_terminal_copy_clipboard(t: *mut Raw);
    fn gtk_ghostty_terminal_paste_clipboard(t: *mut Raw);
    fn gtk_ghostty_terminal_paste_text(t: *mut Raw, text: *const c_char);
    fn gtk_ghostty_terminal_search_set_pattern(
        t: *mut Raw,
        pattern: *const c_char,
        regex: glib::ffi::gboolean,
        case_sensitive: glib::ffi::gboolean,
    ) -> glib::ffi::gboolean;
    fn gtk_ghostty_terminal_search_find(t: *mut Raw, backwards: glib::ffi::gboolean) -> glib::ffi::gboolean;
    fn gtk_ghostty_terminal_hyperlink_at(t: *mut Raw, x: f64, y: f64) -> *mut c_char;
    fn gtk_ghostty_terminal_get_line_at(t: *mut Raw, x: f64, y: f64, column: *mut u32) -> *mut c_char;
    fn gtk_ghostty_terminal_get_title(t: *mut Raw) -> *const c_char;
    fn gtk_ghostty_terminal_get_current_directory_uri(t: *mut Raw) -> *const c_char;
    fn gtk_ghostty_terminal_set_colors(
        t: *mut Raw,
        fg: *const gdk::ffi::GdkRGBA,
        bg: *const gdk::ffi::GdkRGBA,
        cursor: *const gdk::ffi::GdkRGBA,
        palette: *const gdk::ffi::GdkRGBA,
        n: usize,
    );
}

/// A font with symbols drawn as text, after the terminal's own.
const TEXT_SYMBOLS: &str = "Noto Sans Symbols 2";

/// Widths by grapheme cluster, as Ghostty has it by default; libghostty-vt starts without it.
const CLUSTERS: &[u8] = b"\x1b[?2027h";

/// The keys that belong to the terminal and not to the program in it, as `KEYS` in ghostty_rs.rs has them. The
/// widget has none of its own: without these, Ctrl+Shift+C is Ctrl+C to the program.
#[derive(Clone, Copy)]
enum Key {
    Copy,
    Paste,
    SelectAll,
    /// By this many screens; infinite is all the way.
    Scroll(f64),
}

fn key_of(key: gdk::Key, held: gdk::ModifierType) -> Option<Key> {
    use gdk::ModifierType as M;
    let held = held & (M::SHIFT_MASK | M::CONTROL_MASK | M::ALT_MASK | M::SUPER_MASK);
    let (shift, ctrl, both) = (M::SHIFT_MASK, M::CONTROL_MASK, M::SHIFT_MASK | M::CONTROL_MASK);
    Some(match key.to_lower() {
        gdk::Key::c if held == both => Key::Copy,
        gdk::Key::v if held == both => Key::Paste,
        gdk::Key::a if held == both => Key::SelectAll,
        gdk::Key::Insert | gdk::Key::KP_Insert if held == ctrl => Key::Copy,
        gdk::Key::Insert | gdk::Key::KP_Insert if held == shift => Key::Paste,
        gdk::Key::Page_Up | gdk::Key::KP_Page_Up if held == shift => Key::Scroll(-1.),
        gdk::Key::Page_Down | gdk::Key::KP_Page_Down if held == shift => Key::Scroll(1.),
        gdk::Key::Home | gdk::Key::KP_Home if held == shift => Key::Scroll(f64::NEG_INFINITY),
        gdk::Key::End | gdk::Key::KP_End if held == shift => Key::Scroll(f64::INFINITY),
        _ => return None,
    })
}

/// The listener is taken out before it is called, so it may set a new one while it runs.
type Listener = Rc<RefCell<Option<Rc<dyn Fn(Event)>>>>;

fn tell(l: &Listener, e: Event) {
    let f = l.borrow().clone();
    if let Some(f) = f {
        f(e);
    }
}

pub struct GtkGhostty {
    widget: gtk::Widget,
    /// It scrolls as GTK's own widgets do, from outside.
    outer: gtk::ScrolledWindow,
    listener: Listener,
    /// Whether the look is dark, once there is one.
    dark: Rc<Cell<Option<bool>>>,
    /// Replies to our own questions, kept from the program while we ask.
    asking: Rc<RefCell<Option<Vec<u8>>>>,
    /// A paste that waits for the person's yes.
    waiting: Rc<RefCell<Option<String>>>,
    /// The search: its needle, how many hits, and which is selected (from the bottom, as `Event::Found`).
    /// libghostty-vt counts too, but the widget keeps its search to itself.
    search: RefCell<(String, usize, Option<usize>)>,
}

impl GtkGhostty {
    pub fn new(look: &Look) -> Self {
        let widget: gtk::Widget = unsafe { from_glib_none(gtk_ghostty_terminal_new()) };
        let outer = gtk::ScrolledWindow::builder()
            .hscrollbar_policy(gtk::PolicyType::Never)
            .propagate_natural_width(true)
            .propagate_natural_height(true)
            .hexpand(true)
            .vexpand(true)
            .child(&widget)
            .build();
        let t = GtkGhostty {
            widget,
            outer,
            listener: Rc::default(),
            dark: Rc::default(),
            asking: Rc::default(),
            waiting: Rc::default(),
            search: RefCell::default(),
        };
        unsafe {
            gtk_ghostty_terminal_set_scrollback_lines(t.raw(), 5000);
            gtk_ghostty_terminal_set_cursor_blink(t.raw(), 0);
        }
        t.set_look(look);
        t.feed(CLUSTERS);
        let to = |make: fn(&[u8]) -> Event| {
            let l = t.listener.clone();
            move |v: &[glib::Value]| {
                let bytes = v[1].get::<glib::Bytes>().expect("input and reply carry bytes");
                tell(&l, make(&bytes));
                None
            }
        };
        t.widget.connect_local("input", false, to(|b| Event::Keys(b)));
        t.widget.connect_local("reply", false, {
            let (asking, pass) = (t.asking.clone(), to(|b| Event::Reply(b)));
            move |v| {
                if let Some(kept) = &mut *asking.borrow_mut() {
                    kept.extend(&*v[1].get::<glib::Bytes>().expect("a reply carries bytes"));
                    return None;
                }
                pass(v)
            }
        });
        let l = t.listener.clone();
        t.widget.connect_local("bell", false, move |_| {
            tell(&l, Event::Bell);
            None
        });
        let l = t.listener.clone();
        t.widget.connect_notify_local(Some("title"), move |w, _| {
            let title = unsafe { glib::GStr::from_ptr_checked(gtk_ghostty_terminal_get_title(w.as_ptr() as *mut Raw)) };
            tell(&l, Event::Title(title.map_or("", |t| t.as_str())));
        });
        let l = t.listener.clone();
        t.widget.connect_notify_local(Some("current-directory-uri"), move |w, _| {
            let raw = unsafe { gtk_ghostty_terminal_get_current_directory_uri(w.as_ptr() as *mut Raw) };
            if let Some(uri) = unsafe { glib::GStr::from_ptr_checked(raw) } {
                tell(&l, Event::Folder(&crate::folder_of(uri.as_str())));
            }
        });
        // A paste that could run a command by itself waits for the person's yes, as in ghostty-rs.
        let (l, waiting) = (t.listener.clone(), t.waiting.clone());
        t.widget.connect_local("unsafe-paste", false, move |v| {
            let text = v[1].get::<String>().expect("a paste is text");
            *waiting.borrow_mut() = Some(text.clone());
            tell(&l, Event::Ask(Ask::Paste(&text)));
            Some(true.to_value())
        });
        // Ctrl and a click opens a link: the program's own (OSC 8), else a URL or path in the line's text.
        let click = gtk::GestureClick::builder().button(1).propagation_phase(gtk::PropagationPhase::Capture).build();
        let (l, w) = (t.listener.clone(), t.widget.downgrade());
        click.connect_pressed(move |g, _, x, y| {
            let Some(w) = w.upgrade() else { return };
            if !g.current_event_state().contains(gdk::ModifierType::CONTROL_MASK) {
                return;
            }
            let raw = w.as_ptr() as *mut Raw;
            let mut link: Option<String> = unsafe { from_glib_full(gtk_ghostty_terminal_hyperlink_at(raw, x, y)) };
            if link.is_none() {
                let mut column = 0u32;
                let line: Option<String> = unsafe { from_glib_full(gtk_ghostty_terminal_get_line_at(raw, x, y, &mut column)) };
                // The column counts cells; the line's text has characters, and a wide one covers two cells.
                link = line.and_then(|line| crate::link_at(&line, crate::char_at_cell(&line, column as usize)));
            }
            if let Some(link) = link {
                g.set_state(gtk::EventSequenceState::Claimed);
                tell(&l, Event::Link(&link));
            }
        });
        t.widget.add_controller(click);
        let keys = gtk::EventControllerKey::builder().propagation_phase(gtk::PropagationPhase::Capture).build();
        let (w, outer) = (t.widget.downgrade(), t.outer.downgrade());
        keys.connect_key_pressed(move |_, key, _, held| {
            let (Some(key), Some(w), Some(outer)) = (key_of(key, held), w.upgrade(), outer.upgrade()) else {
                return glib::Propagation::Proceed;
            };
            let raw = w.as_ptr() as *mut Raw;
            match key {
                Key::Copy => unsafe { gtk_ghostty_terminal_copy_clipboard(raw) },
                Key::Paste => unsafe { gtk_ghostty_terminal_paste_clipboard(raw) },
                Key::SelectAll => unsafe { gtk_ghostty_terminal_select_all(raw) },
                Key::Scroll(screens) => {
                    let v = outer.vadjustment();
                    v.set_value((v.value() + screens * v.page_size()).clamp(v.lower(), v.upper() - v.page_size()));
                }
            }
            glib::Propagation::Stop
        });
        t.widget.add_controller(keys);
        let l = t.listener.clone();
        t.widget.connect_local("size-changed", false, move |v| {
            let n = |i: usize| v[i].get::<u32>().expect("a grid of numbers") as u16;
            tell(&l, Event::Grid(Grid { cols: n(1), rows: n(2) }));
            None
        });
        t
    }

    fn raw(&self) -> *mut Raw {
        self.widget.as_ptr() as *mut Raw
    }
}

impl Terminal for GtkGhostty {
    fn widget(&self) -> gtk::Widget {
        self.outer.clone().upcast()
    }
    fn focus(&self) {
        self.widget.grab_focus();
    }
    fn reset(&self) {
        unsafe { gtk_ghostty_terminal_reset(self.raw()) }
        self.feed(CLUSTERS);
    }
    fn feed(&self, bytes: &[u8]) {
        unsafe { gtk_ghostty_terminal_feed_data(self.raw(), bytes.as_ptr(), bytes.len()) }
    }
    fn set_look(&self, l: &Look) {
        let mut font = gtk::pango::FontDescription::from_string(&l.font);
        // Symbols that are text unless asked to be emoji (⏺, U+23FA) come as text, as in Ghostty: a symbol font
        // before the fallback Pango would take, which is the colour emoji one. Missing, it changes nothing.
        font.set_family(&format!("{},{TEXT_SYMBOLS}", font.family().unwrap_or_default()));
        font.set_size((l.size * gtk::pango::SCALE as f64) as i32);
        let palette: Vec<gdk::ffi::GdkRGBA> = l.palette.iter().map(|p| unsafe { *p.to_glib_none().0 }).collect();
        unsafe {
            gtk_ghostty_terminal_set_font_desc(self.raw(), font.to_glib_none().0);
            gtk_ghostty_terminal_set_padding(self.raw(), l.padding, l.padding);
            let (fg, bg, cursor) = (l.fg.to_glib_none(), l.bg.to_glib_none(), l.cursor.to_glib_none());
            gtk_ghostty_terminal_set_colors(self.raw(), fg.0, bg.0, cursor.0, palette.as_ptr(), palette.len());
        }
        // libghostty-vt answers `CSI ? 996 n` from the ground itself, but leaves the news of a change to us: we
        // ask the emulator whether the program wants it (mode 2031), out of the program's sight.
        let dark = crate::dark(l);
        if self.dark.replace(Some(dark)).is_some_and(|was| was != dark) {
            *self.asking.borrow_mut() = Some(vec![]);
            unsafe { gtk_ghostty_terminal_feed_data(self.raw(), b"\x1b[?2031$p".as_ptr(), 9) }
            let said = self.asking.take().unwrap_or_default();
            if said.windows(8).any(|w| w == b"2031;1$y") {
                tell(&self.listener, Event::Reply(crate::scheme_report(dark)));
            }
        }
    }
    fn want_grid(&self, g: Grid) {
        unsafe { gtk_ghostty_terminal_set_grid_size(self.raw(), g.cols as u32, g.rows as u32) }
    }
    fn grid(&self) -> Grid {
        unsafe {
            Grid { cols: gtk_ghostty_terminal_get_columns(self.raw()) as u16, rows: gtk_ghostty_terminal_get_rows(self.raw()) as u16 }
        }
    }
    fn text(&self) -> String {
        let s: Option<glib::GString> = unsafe { from_glib_full(gtk_ghostty_terminal_get_text(self.raw())) };
        s.unwrap_or_default().lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().into()
    }
    fn on_event(&self, f: Box<dyn Fn(Event)>) {
        *self.listener.borrow_mut() = Some(Rc::from(f));
    }
    fn selection(&self) -> Option<String> {
        let raw = unsafe { gtk_ghostty_terminal_get_selected_text(self.raw()) };
        if raw.is_null() {
            return None;
        }
        let text: String = unsafe { from_glib_full(raw) };
        Some(text.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().to_owned()).filter(|t| !t.is_empty())
    }
    fn select_all(&self) {
        unsafe { gtk_ghostty_terminal_select_all(self.raw()) }
    }
    fn copy(&self) {
        unsafe { gtk_ghostty_terminal_copy_clipboard(self.raw()) }
    }
    fn paste(&self) {
        unsafe { gtk_ghostty_terminal_paste_clipboard(self.raw()) }
    }
    fn answer(&self, yes: bool) {
        if let Some(text) = self.waiting.take()
            && yes
        {
            let text = std::ffi::CString::new(text.replace('\0', "")).expect("no NUL left");
            unsafe { gtk_ghostty_terminal_paste_text(self.raw(), text.as_ptr()) }
        }
    }
    fn search(&self, needle: &str) {
        let pattern = std::ffi::CString::new(needle.replace('\0', "")).expect("no NUL left");
        // libghostty-vt's own search: history included, ASCII case ignored. Its "next" goes to older hits,
        // from the newest.
        unsafe { gtk_ghostty_terminal_search_set_pattern(self.raw(), pattern.as_ptr(), 0, 0) };
        if needle.is_empty() {
            // The widget shows a hit by selecting it. A selection of the user's own stays.
            if !self.search.take().0.is_empty() {
                unsafe { gtk_ghostty_terminal_unselect_all(self.raw()) }
            }
            return tell(&self.listener, Event::Found { total: None, selected: None });
        }
        let needle = needle.to_ascii_lowercase();
        let total = self.text().to_ascii_lowercase().lines().map(|l| l.matches(needle.as_str()).count()).sum();
        let found = unsafe { gtk_ghostty_terminal_search_find(self.raw(), 1) } != 0;
        let selected = found.then_some(0);
        *self.search.borrow_mut() = (needle, total, selected);
        tell(&self.listener, Event::Found { total: Some(total), selected });
    }
    fn search_next(&self, older: bool) {
        let (needle, total, selected) = self.search.borrow().clone();
        if needle.is_empty() {
            return;
        }
        // No wrap, as the trait has it. libghostty-vt wraps from the oldest hit to the newest, so our count
        // (of the whole text, history too) says where the ends are.
        let to = match (selected, older) {
            (None, _) => 0,
            (Some(n), true) if n + 1 < total => n + 1,
            (Some(n), false) if n > 0 => n - 1,
            _ => return,
        };
        if unsafe { gtk_ghostty_terminal_search_find(self.raw(), older.into_glib()) } != 0 {
            self.search.borrow_mut().2 = Some(to);
            tell(&self.listener, Event::Found { total: Some(total), selected: Some(to) });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copying_never_interrupts_the_program() {
        use gdk::ModifierType as M;
        let both = M::SHIFT_MASK | M::CONTROL_MASK;
        // With Shift the letter comes as a capital, and Caps Lock turns it back.
        for c in [gdk::Key::c, gdk::Key::C] {
            assert!(matches!(key_of(c, both), Some(Key::Copy)) && matches!(key_of(c, both | M::LOCK_MASK), Some(Key::Copy)));
            assert!(key_of(c, M::CONTROL_MASK).is_none() && key_of(c, both | M::ALT_MASK).is_none());
        }
        assert!(matches!(key_of(gdk::Key::Insert, M::SHIFT_MASK), Some(Key::Paste)));
        assert!(key_of(gdk::Key::Insert, M::empty()).is_none() && key_of(gdk::Key::Page_Up, M::empty()).is_none());
    }
}
