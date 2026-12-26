//! gtkghostty: libghostty-vt's emulator drawn with GtkSnapshot and Pango. It does its own keys, input
//! methods, selection, clipboard and scrolling.
use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_void};
use std::rc::Rc;

use gtk::gdk;
use gtk::glib::{self, translate::*};
use gtk::prelude::*;

use crate::{Event, Grid, Look, Terminal};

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
    fn gtk_ghostty_terminal_select_all(t: *mut Raw);
    fn gtk_ghostty_terminal_copy_clipboard(t: *mut Raw);
    fn gtk_ghostty_terminal_paste_clipboard(t: *mut Raw);
    fn gtk_ghostty_terminal_set_colors(
        t: *mut Raw,
        fg: *const gdk::ffi::GdkRGBA,
        bg: *const gdk::ffi::GdkRGBA,
        cursor: *const gdk::ffi::GdkRGBA,
        palette: *const gdk::ffi::GdkRGBA,
        n: usize,
    );
}

/// Widths by grapheme cluster, as Ghostty has it by default; libghostty-vt starts without it.
const CLUSTERS: &[u8] = b"\x1b[?2027h";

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
        let t = GtkGhostty { widget, outer, listener: Rc::default(), dark: Rc::default(), asking: Rc::default() };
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
}
