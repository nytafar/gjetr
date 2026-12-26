//! gtkghostty: libghostty-vt's emulator drawn with GtkSnapshot and Pango. It does its own keys, input
//! methods, selection, clipboard and scrolling.
use std::cell::RefCell;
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

type Listener = Rc<RefCell<Option<Box<dyn Fn(Event)>>>>;

pub struct GtkGhostty {
    widget: gtk::Widget,
    /// It scrolls as GTK's own widgets do, from outside.
    outer: gtk::ScrolledWindow,
    listener: Listener,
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
        let t = GtkGhostty { widget, outer, listener: Rc::default() };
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
                if let Some(f) = &*l.borrow() {
                    f(make(&bytes));
                }
                None
            }
        };
        t.widget.connect_local("input", false, to(|b| Event::Keys(b)));
        t.widget.connect_local("reply", false, to(|b| Event::Reply(b)));
        let l = t.listener.clone();
        t.widget.connect_local("size-changed", false, move |v| {
            let n = |i: usize| v[i].get::<u32>().expect("a grid of numbers") as u16;
            if let Some(f) = &*l.borrow() {
                f(Event::Grid(Grid { cols: n(1), rows: n(2) }));
            }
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
        *self.listener.borrow_mut() = Some(f);
    }
}
