//! The few calls of gtkghostty the prototype needs. The widget is libghostty-vt drawn with
//! GtkSnapshot and Pango: bytes go in with `feed`, keys and answers come out of its signals.
use std::ffi::{CString, c_char, c_void};
use std::ptr;

use gtk::gdk::{self, RGBA};
use gtk::glib::{self, translate::*};
use gtk::prelude::*;

type Raw = c_void;

unsafe extern "C" {
    fn gtk_ghostty_terminal_new() -> *mut gtk::ffi::GtkWidget;
    fn gtk_ghostty_terminal_feed_data(t: *mut Raw, data: *const u8, len: usize);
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
    fn gtk_ghostty_pty_spawn(
        argv: *const *const c_char,
        envp: *const *const c_char,
        cwd: *const c_char,
        cols: u32,
        rows: u32,
        error: *mut *mut glib::ffi::GError,
    ) -> *mut Raw;
    fn gtk_ghostty_pty_attach(pty: *mut Raw, t: *mut Raw);
}

#[derive(Clone)]
pub struct Terminal(pub gtk::Widget);

impl Terminal {
    pub fn new(font: &str, theme: Option<&Theme>) -> Self {
        let w: gtk::Widget = unsafe { from_glib_none(gtk_ghostty_terminal_new()) };
        let t = Terminal(w);
        let desc = gtk::pango::FontDescription::from_string(font);
        unsafe {
            gtk_ghostty_terminal_set_font_desc(t.raw(), desc.to_glib_none().0);
            gtk_ghostty_terminal_set_padding(t.raw(), 14, 14);
            gtk_ghostty_terminal_set_scrollback_lines(t.raw(), 5000);
            gtk_ghostty_terminal_set_cursor_blink(t.raw(), 0);
        }
        // Widths by grapheme cluster, as Ghostty has it by default; libghostty-vt starts without it.
        t.feed(b"\x1b[?2027h");
        if let Some(c) = theme {
            let palette: Vec<gdk::ffi::GdkRGBA> = c.palette.iter().map(|p| unsafe { *p.to_glib_none().0 }).collect();
            unsafe {
                gtk_ghostty_terminal_set_colors(
                    t.raw(),
                    c.fg.to_glib_none().0,
                    c.bg.to_glib_none().0,
                    c.cursor.to_glib_none().0,
                    palette.as_ptr(),
                    palette.len(),
                )
            };
        }
        t
    }

    fn raw(&self) -> *mut Raw {
        self.0.as_ptr() as *mut Raw
    }
    pub fn feed(&self, data: &[u8]) {
        unsafe { gtk_ghostty_terminal_feed_data(self.raw(), data.as_ptr(), data.len()) }
    }
    pub fn set_grid(&self, cols: u32, rows: u32) {
        unsafe { gtk_ghostty_terminal_set_grid_size(self.raw(), cols, rows) }
    }
    pub fn grid(&self) -> (u32, u32) {
        unsafe { (gtk_ghostty_terminal_get_columns(self.raw()), gtk_ghostty_terminal_get_rows(self.raw())) }
    }

    /// Runs a program in the terminal; it ends when the widget goes.
    pub fn spawn(&self, argv: &[String]) -> Result<(), glib::Error> {
        let args: Vec<CString> = argv.iter().map(|a| CString::new(a.as_str()).unwrap()).collect();
        let mut argv: Vec<*const c_char> = args.iter().map(|a| a.as_ptr()).collect();
        argv.push(ptr::null());
        let env: Vec<CString> = std::env::vars()
            .filter(|(k, _)| k != "TERM" && k != "COLORTERM" && !k.starts_with("HERDR") && k != "GSK_RENDERER")
            .chain([("TERM".into(), "xterm-256color".into()), ("COLORTERM".into(), "truecolor".into())])
            .filter_map(|(k, v)| CString::new(format!("{k}={v}")).ok())
            .collect();
        let mut envp: Vec<*const c_char> = env.iter().map(|a| a.as_ptr()).collect();
        envp.push(ptr::null());
        let mut error = ptr::null_mut();
        let (c, r) = self.grid();
        unsafe {
            let pty = gtk_ghostty_pty_spawn(argv.as_ptr(), envp.as_ptr(), ptr::null(), c.max(2), r.max(2), &mut error);
            if pty.is_null() {
                return Err(from_glib_full(error));
            }
            gtk_ghostty_pty_attach(pty, self.raw());
            let pty: glib::Object = from_glib_full(pty as *mut glib::gobject_ffi::GObject);
            self.0.set_data("pty", pty);
        }
        Ok(())
    }
}

/// Ghostty's own theme file format, as Omarchy writes it for the current theme.
pub struct Theme {
    pub fg: RGBA,
    pub bg: RGBA,
    pub cursor: RGBA,
    pub palette: Vec<RGBA>,
}

impl Theme {
    pub fn omarchy() -> Option<Theme> {
        let path = glib::home_dir().join(".local/state/omarchy/current/theme/ghostty.conf");
        let text = std::fs::read_to_string(path).ok()?;
        let (mut fg, mut bg, mut cursor) = (RGBA::WHITE, RGBA::BLACK, None);
        let mut palette = vec![RGBA::BLACK; 16];
        for line in text.lines() {
            let Some((k, v)) = line.split_once('=') else { continue };
            let v = v.trim();
            match k.trim() {
                "foreground" => fg = v.parse().ok()?,
                "background" => bg = v.parse().ok()?,
                "cursor-color" => cursor = v.parse().ok(),
                "palette" => {
                    let (i, c) = v.split_once('=')?;
                    *palette.get_mut(i.trim().parse::<usize>().ok()?)? = c.trim().parse().ok()?;
                }
                _ => {}
            }
        }
        Some(Theme { fg, bg, cursor: cursor.unwrap_or(fg), palette })
    }
}
