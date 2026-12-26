//! ghostty-rs: Ghostty 1.3.1 ported to Rust. Its terminal and its OpenGL renderer, in a GL area of ours; what
//! its app adds around them (keys, input methods, scrolling) is done here, as far as the comparison needs.
//! Not here: selection, the clipboard, mouse reports to the program, links.
use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::Arc;

use ghostty_config::cli_args::VecIterator;
use ghostty_config::config::Config;
use ghostty_font::shared_grid_set::DerivedConfig as FontConfig;
use ghostty_font::{SharedGrid, SharedGridSet, face::DesiredSize};
use ghostty_input::key::{Action as KeyAction, KeyEvent};
use ghostty_input::{Key, Mods, key_encode, keycodes};
use ghostty_renderer::generic::NullHost;
use ghostty_renderer::state::SharedState;
use ghostty_renderer::{CellSize, DerivedConfig, OpenGL, Padding, Renderer, ScreenSize, Size, State, options::Options};
use ghostty_terminal::point::{Coordinate, Point};
use ghostty_terminal::stream_readonly;
use ghostty_terminal::terminal::{Colors, Options as TermOptions, ScrollViewport, Terminal as Emulator};
use ghostty_vt::ansi::DeviceAttributeReq;
use ghostty_vt::color::{DynamicPalette, DynamicRgb};
use ghostty_vt::device_status::Request;
use ghostty_vt::modes::{Mode, ModePacked};
use ghostty_vt::parser::Parser;
use ghostty_vt::stream::{Action, Handler, Stream};
use ghostty_vt::utf8_decoder::Utf8Decoder;
use gtk::prelude::*;
use gtk::{gdk, glib};

use crate::{Event, Grid, Look, Terminal, dark, scheme_report};

type Listener = Box<dyn Fn(Event)>;

thread_local!(static FONTS: SharedGridSet = SharedGridSet::new().expect("FreeType starts"));

/// The look as the port has it, for the scale it was made for.
struct Drawn {
    scale: i32,
    config: Rc<Config>,
    font: Arc<SharedGrid>,
}

struct Inner {
    area: gtk::GLArea,
    look: RefCell<Look>,
    state: SharedState,
    /// Where the stream is, between two calls: they may cut a letter or a sequence in two.
    parsing: RefCell<(Parser, Utf8Decoder)>,
    renderer: RefCell<Option<Arc<Renderer>>>,
    grid: Cell<Grid>,
    drawn: RefCell<Option<Drawn>>,
    /// The renderer takes this for true until told, and asserts that it is told only news.
    has_focus: Cell<bool>,
    im: gtk::IMMulticontext,
    /// What the input method has made of the key being handled.
    typed: RefCell<Option<String>>,
    listener: RefCell<Option<Listener>>,
}

pub struct GhosttyRs(Rc<Inner>);

fn config(l: &Look) -> Config {
    let hex = |c: &gdk::RGBA| {
        let b = |x: f32| (x * 255.).round() as u8;
        format!("#{:02x}{:02x}{:02x}", b(c.red()), b(c.green()), b(c.blue()))
    };
    let mut args = vec![
        "--config-default-files=false".to_owned(),
        format!("--font-family={}", l.font),
        format!("--font-size={}", l.size),
        format!("--foreground={}", hex(&l.fg)),
        format!("--background={}", hex(&l.bg)),
        format!("--cursor-color={}", hex(&l.cursor)),
        "--cursor-style-blink=false".to_owned(),
    ];
    let optional = [("cursor-text", l.cursor_text), ("selection-background", l.selection_bg), ("selection-foreground", l.selection_fg)];
    args.extend(optional.iter().filter_map(|(k, c)| c.as_ref().map(|c| format!("--{k}={}", hex(c)))));
    args.extend(l.palette.iter().enumerate().map(|(i, c)| format!("--palette={i}={}", hex(c))));
    let mut c = Config::new_default();
    c.load_iter(&mut VecIterator::new(args)).expect("arguments of ours");
    c.finalize().expect("a configuration of ours");
    c
}

fn colors(c: &Config) -> Colors {
    Colors {
        background: DynamicRgb::init(c.background.to_terminal_rgb()),
        foreground: DynamicRgb::init(c.foreground.to_terminal_rgb()),
        cursor: c.cursor_color.and_then(|c| c.to_terminal_rgb()).map_or(DynamicRgb::UNSET, DynamicRgb::init),
        palette: DynamicPalette::init(c.palette.value),
    }
}

fn emulator(c: &Config, g: Grid) -> Emulator {
    let mut modes = ModePacked::default();
    modes.set(Mode::GraphemeCluster, true);
    let colors = colors(c);
    Emulator::new(TermOptions { default_modes: modes, colors, max_scrollback: 10_000_000, ..TermOptions::new(g.cols, g.rows) })
        .expect("a terminal")
}

/// The port's own handler leaves what the program asks unanswered; the answers are Ghostty's.
struct Answering<'a> {
    screen: stream_readonly::Handler<'a>,
    replies: &'a mut Vec<u8>,
    dark: bool,
}

impl Handler for Answering<'_> {
    type Error = ghostty_terminal::terminal::Error;

    fn vt(&mut self, action: Action<'_>) -> Result<(), Self::Error> {
        let t = &*self.screen.terminal;
        match action {
            Action::DeviceStatus(s) => match s.request {
                Request::OperatingStatus => self.replies.extend(b"\x1b[0n"),
                Request::CursorPosition => {
                    let c = &t.screen().cursor;
                    self.replies.extend(format!("\x1b[{};{}R", c.y + 1, c.x + 1).bytes());
                }
                Request::ColorScheme => self.replies.extend(scheme_report(self.dark)),
            },
            Action::DeviceAttributes(DeviceAttributeReq::Primary) => self.replies.extend(b"\x1b[?62;22c"),
            Action::DeviceAttributes(DeviceAttributeReq::Secondary) => self.replies.extend(b"\x1b[>1;10;0c"),
            Action::KittyKeyboardQuery => {
                let flags = t.screens.active().kitty_keyboard.current().int();
                self.replies.extend(format!("\x1b[?{flags}u").bytes());
            }
            Action::RequestMode(m) => {
                let on = if t.modes.get(m.mode) { 1 } else { 2 };
                self.replies.extend(format!("\x1b[{}{};{on}$y", if m.mode.ansi() { "" } else { "?" }, m.mode.value()).bytes());
            }
            other => self.screen.vt(other)?,
        }
        Ok(())
    }
}

/// GTK's own libepoxy knows every GL function by a variable `epoxy_<name>`.
fn gl_function(name: &str) -> *const c_void {
    let symbol = std::ffi::CString::new(format!("epoxy_{name}")).expect("a function's name");
    unsafe {
        let at = libc::dlsym(libc::RTLD_DEFAULT, symbol.as_ptr()) as *const *const c_void;
        if at.is_null() { std::ptr::null() } else { *at }
    }
}

/// The key a layout has made of the physical one: Caps Lock set up as Escape is Escape. Two keys that both
/// write text stay physical, as in Ghostty, so another alphabet does not move the shortcuts.
fn meant(keyval: gdk::Key, physical: Key) -> Key {
    macro_rules! same {
        ($($gdk:ident $key:ident),* $(,)?) => { match keyval { $(gdk::Key::$gdk => Some(Key::$key),)* _ => None } };
    }
    let named = same!(
        Escape Escape, Return Enter, Tab Tab, BackSpace Backspace, Insert Insert, Delete Delete, Home Home, End End,
        Page_Up PageUp, Page_Down PageDown, Up ArrowUp, Down ArrowDown, Left ArrowLeft, Right ArrowRight,
        Caps_Lock CapsLock, Num_Lock NumLock, Scroll_Lock ScrollLock, Print PrintScreen, Pause Pause,
        Shift_L ShiftLeft, Shift_R ShiftRight, Control_L ControlLeft, Control_R ControlRight,
        Alt_L AltLeft, Alt_R AltRight, Super_L MetaLeft, Super_R MetaRight, Copy Copy, Cut Cut, Paste Paste,
        F1 F1, F2 F2, F3 F3, F4 F4, F5 F5, F6 F6, F7 F7, F8 F8, F9 F9, F10 F10, F11 F11, F12 F12, F13 F13,
        F14 F14, F15 F15, F16 F16, F17 F17, F18 F18, F19 F19, F20 F20, F21 F21, F22 F22, F23 F23, F24 F24,
        KP_0 Numpad0, KP_1 Numpad1, KP_2 Numpad2, KP_3 Numpad3, KP_4 Numpad4, KP_5 Numpad5, KP_6 Numpad6,
        KP_7 Numpad7, KP_8 Numpad8, KP_9 Numpad9, KP_Decimal NumpadDecimal, KP_Divide NumpadDivide,
        KP_Multiply NumpadMultiply, KP_Subtract NumpadSubtract, KP_Add NumpadAdd, KP_Enter NumpadEnter,
        KP_Equal NumpadEqual, KP_Separator NumpadSeparator, KP_Left NumpadLeft, KP_Right NumpadRight,
        KP_Up NumpadUp, KP_Down NumpadDown, KP_Page_Up NumpadPageUp, KP_Page_Down NumpadPageDown,
        KP_Home NumpadHome, KP_End NumpadEnd, KP_Insert NumpadInsert, KP_Delete NumpadDelete, KP_Begin NumpadBegin,
    );
    let ascii = || keyval.to_unicode().and_then(|c| u8::try_from(c).ok()).and_then(Key::from_ascii);
    match named.or_else(ascii) {
        Some(k) if physical.should_be_remappable() || k.should_be_remappable() => k,
        _ => physical,
    }
}

impl Inner {
    fn say(&self, e: Event) {
        if let Some(f) = &*self.listener.borrow() {
            f(e);
        }
    }

    /// Fonts are drawn for the pixels of the screen the window is on. Says too if they are new.
    fn font(&self) -> (Rc<Config>, Arc<SharedGrid>, bool) {
        let scale = self.area.scale_factor();
        if let Some(d) = self.drawn.borrow().as_ref().filter(|d| d.scale == scale) {
            return (d.config.clone(), d.font.clone(), false);
        }
        let look = self.look.borrow();
        let c = Rc::new(config(&look));
        let dpi = (96 * scale) as u16;
        let size = DesiredSize { points: look.size as f32, xdpi: dpi, ydpi: dpi };
        let (_, f) = FONTS.with(|f| f.ref_(&FontConfig::new(&c), size)).expect("a font, or the one built in");
        *self.drawn.borrow_mut() = Some(Drawn { scale, config: c.clone(), font: f.clone() });
        (c, f, true)
    }

    fn size(&self, width: i32, height: i32, cell: ghostty_font::shared_grid::CellSize) -> Size {
        let p = self.look.borrow().padding * self.area.scale_factor() as u32;
        Size {
            screen: ScreenSize { width: width as u32, height: height as u32 },
            cell: CellSize { width: cell.width, height: cell.height },
            padding: Padding { top: p, bottom: p, left: p, right: p },
        }
    }

    /// The area has been given so many pixels: the grid that fits, and the renderer on the first time.
    fn resized(&self, width: i32, height: i32) {
        let (c, font, new) = self.font();
        let size = self.size(width, height, font.cell_size());
        let g = size.grid();
        let grid = Grid { cols: g.columns.max(2), rows: g.rows.max(1) };
        {
            let mut st = self.state.lock().expect("no panic under it");
            st.terminal.resize(grid.cols, grid.rows).expect("memory for the grid");
            (st.terminal.width_px, st.terminal.height_px) = (grid.cols as u32 * size.cell.width, grid.rows as u32 * size.cell.height);
        }
        let mut renderer = self.renderer.borrow_mut();
        match &*renderer {
            Some(r) => {
                if new {
                    r.set_font_grid(font);
                }
                r.set_screen_size(size);
            }
            None => {
                let mut api = OpenGL::init(c.alpha_blending);
                let made = api
                    .prepare_context(gl_function)
                    .map_err(|e| e.to_string())
                    .and_then(|()| DerivedConfig::new(&c).map_err(|e| format!("{e:?}")))
                    .and_then(|config| {
                        Renderer::new(Options { config, font_grid: font, size, host: Arc::new(NullHost) }, api).map_err(|e| e.to_string())
                    });
                match made {
                    Ok(r) => {
                        if !self.has_focus.get() {
                            r.set_focus(false);
                        }
                        *renderer = Some(Arc::new(r));
                    }
                    Err(e) => {
                        return self.area.set_error(Some(&glib::Error::new(gtk::gio::IOErrorEnum::Failed, &e)));
                    }
                }
            }
        }
        if self.grid.replace(grid) != grid {
            self.say(Event::Grid(grid));
        }
    }

    fn draw(&self) {
        let Some(r) = self.renderer.borrow().clone() else {
            return;
        };
        if let Err(e) = r.update_frame(&self.state, true).and_then(|()| r.draw_frame(false)) {
            eprintln!("ghostty-rs: {e}");
        }
    }

    fn focused(&self, yes: bool) {
        if yes {
            self.im.focus_in()
        } else {
            self.im.focus_out()
        }
        if self.has_focus.replace(yes) != yes
            && let Some(r) = &*self.renderer.borrow()
        {
            r.set_focus(yes);
        }
        self.area.queue_render();
    }

    /// Text from the input method: a part of the key being handled, or something by itself (an emoji picker).
    fn committed(&self, text: &str) {
        if let Some(t) = &mut *self.typed.borrow_mut() {
            return t.push_str(text);
        }
        self.say(Event::Keys(text.as_bytes()));
    }

    fn key(&self, ev: &gdk::KeyEvent, action: KeyAction) -> bool {
        *self.typed.borrow_mut() = Some(String::new());
        let taken = self.im.filter_keypress(ev);
        let mut text = self.typed.take().unwrap_or_default();
        if taken && text.is_empty() {
            // In the middle of a dead key or a longer composition.
            return true;
        }
        if text.is_empty() {
            text.extend(ev.keyval().to_unicode().filter(|c| *c >= ' '));
        }
        let mods = |m: gdk::ModifierType| Mods {
            shift: m.contains(gdk::ModifierType::SHIFT_MASK),
            ctrl: m.contains(gdk::ModifierType::CONTROL_MASK),
            alt: m.contains(gdk::ModifierType::ALT_MASK),
            super_: m.contains(gdk::ModifierType::SUPER_MASK),
            ..Mods::default()
        };
        let code = ev.keycode();
        let plain =
            self.area.display().map_keycode(code).into_iter().flatten().find(|(k, _)| k.group() == ev.layout() as i32 && k.level() == 0);
        let event = KeyEvent {
            action,
            key: meant(ev.keyval(), keycodes::entries().iter().find(|e| e.native == code).map_or(Key::Unidentified, |e| e.key)),
            mods: mods(ev.modifier_state()),
            consumed_mods: mods(ev.consumed_modifiers()),
            composing: false,
            utf8: text.as_bytes(),
            unshifted_codepoint: plain.and_then(|(_, k)| k.to_unicode()).map_or(0, |c| c as u32),
        };
        let mut out = vec![];
        {
            let mut st = self.state.lock().expect("no panic under it");
            let t = &mut st.terminal;
            let opts = key_encode::Options {
                alt_esc_prefix: t.modes.get(Mode::AltEscPrefix),
                cursor_key_application: t.modes.get(Mode::CursorKeys),
                keypad_key_application: t.modes.get(Mode::KeypadKeys),
                ignore_keypad_with_numlock: t.modes.get(Mode::IgnoreKeypadWithNumlock),
                modify_other_keys_state_2: t.flags.modify_other_keys_2,
                kitty_flags: t.screens.active().kitty_keyboard.current(),
                ..key_encode::Options::DEFAULT
            };
            key_encode::encode(&mut out, &event, &opts).ok();
        }
        if !out.is_empty() {
            self.say(Event::Keys(&out));
        }
        !out.is_empty()
    }
}

impl GhosttyRs {
    pub fn new(look: &Look) -> Self {
        let area = gtk::GLArea::builder().focusable(true).hexpand(true).vexpand(true).build();
        area.set_required_version(4, 3);
        area.set_allowed_apis(gdk::GLAPI::GL);
        let grid = Grid { cols: 80, rows: 24 };
        let i = Rc::new(Inner {
            area: area.clone(),
            look: RefCell::new(look.clone()),
            state: State::new(emulator(&config(look), grid)).into_shared(),
            parsing: RefCell::new((Parser::default(), Utf8Decoder::default())),
            renderer: RefCell::default(),
            grid: Cell::new(grid),
            drawn: RefCell::default(),
            has_focus: Cell::new(false),
            im: gtk::IMMulticontext::new(),
            typed: RefCell::default(),
            listener: RefCell::default(),
        });
        // The widget outlives nothing here: each handler holds the inside weakly.
        let me = Rc::downgrade(&i);
        area.connect_resize({
            let me = me.clone();
            move |_, w, h| {
                if let Some(i) = me.upgrade() {
                    i.resized(w, h)
                }
            }
        });
        area.connect_render({
            let me = me.clone();
            move |_, _| {
                if let Some(i) = me.upgrade() {
                    i.draw();
                }
                glib::Propagation::Stop
            }
        });
        area.connect_realize({
            let me = me.clone();
            move |a| {
                if let Some(i) = me.upgrade() {
                    i.im.set_client_widget(Some(a))
                }
            }
        });
        area.connect_unrealize({
            let me = me.clone();
            move |a| {
                let Some(i) = me.upgrade() else { return };
                a.make_current();
                if let Some(r) = i.renderer.take() {
                    r.display_unrealized();
                }
                i.im.set_client_widget(gtk::Widget::NONE);
            }
        });
        i.im.connect_commit({
            let me = me.clone();
            move |_, text| {
                if let Some(i) = me.upgrade() {
                    i.committed(text)
                }
            }
        });
        let focus = gtk::EventControllerFocus::new();
        focus.connect_enter({
            let me = me.clone();
            move |_| {
                if let Some(i) = me.upgrade() {
                    i.focused(true)
                }
            }
        });
        focus.connect_leave({
            let me = me.clone();
            move |_| {
                if let Some(i) = me.upgrade() {
                    i.focused(false)
                }
            }
        });
        area.add_controller(focus);
        area.add_controller({
            let keys = gtk::EventControllerKey::new();
            let on = |action: KeyAction| {
                let w = Rc::downgrade(&i);
                move |c: &gtk::EventControllerKey| {
                    let ev = c.current_event().and_then(|e| e.downcast::<gdk::KeyEvent>().ok());
                    w.upgrade().zip(ev).is_some_and(|(i, ev)| i.key(&ev, action))
                }
            };
            let (press, release) = (on(KeyAction::Press), on(KeyAction::Release));
            keys.connect_key_pressed(move |c, _, _, _| if press(c) { glib::Propagation::Stop } else { glib::Propagation::Proceed });
            keys.connect_key_released(move |c, _, _, _| {
                release(c);
            });
            keys
        });
        area.add_controller({
            let click = gtk::GestureClick::new();
            let area = area.downgrade();
            click.connect_pressed(move |_, _, _, _| {
                if let Some(a) = area.upgrade() {
                    a.grab_focus();
                }
            });
            click
        });
        area.add_controller({
            let wheel = gtk::EventControllerScroll::new(gtk::EventControllerScrollFlags::VERTICAL);
            let w = Rc::downgrade(&i);
            wheel.connect_scroll(move |_, _, dy| {
                if let Some(i) = w.upgrade() {
                    i.state.lock().expect("no panic under it").terminal.scroll_viewport(ScrollViewport::Delta((dy * 3.) as isize));
                    i.area.queue_render();
                }
                glib::Propagation::Stop
            });
            wheel
        });
        GhosttyRs(i)
    }
}

impl Terminal for GhosttyRs {
    fn widget(&self) -> gtk::Widget {
        self.0.area.clone().upcast()
    }
    fn focus(&self) {
        self.0.area.grab_focus();
    }
    fn reset(&self) {
        *self.0.parsing.borrow_mut() = Default::default();
        self.0.state.lock().expect("no panic under it").terminal.full_reset();
        self.0.area.queue_render();
    }
    fn feed(&self, bytes: &[u8]) {
        let mut replies = vec![];
        {
            let mut st = self.0.state.lock().expect("no panic under it");
            let (parser, utf8decoder) = self.0.parsing.take();
            let handler = Answering {
                screen: stream_readonly::Handler::new(&mut st.terminal),
                replies: &mut replies,
                dark: dark(&self.0.look.borrow()),
            };
            let mut s = Stream { handler, parser, utf8decoder };
            if let Err(e) = s.next_slice(bytes) {
                eprintln!("ghostty-rs: {e:?}");
            }
            *self.0.parsing.borrow_mut() = (s.parser, s.utf8decoder);
        }
        self.0.area.queue_render();
        if !replies.is_empty() {
            self.0.say(Event::Reply(&replies));
        }
    }
    fn set_look(&self, look: &Look) {
        let was_dark = dark(&self.0.look.replace(look.clone()));
        self.0.drawn.take();
        let (c, font, _) = self.0.font();
        // The colours drawn are the emulator's: new defaults under what the program has set itself (OSC 4, 10,
        // 11), the history included. A program that asked (mode 2031) hears of a change between light and dark.
        let tell = {
            let mut st = self.0.state.lock().expect("no panic under it");
            let (new, t) = (colors(&c), &mut st.terminal);
            t.colors.background.default = new.background.default;
            t.colors.foreground.default = new.foreground.default;
            t.colors.cursor.default = new.cursor.default;
            t.colors.palette.change_default(new.palette.original);
            was_dark != dark(look) && t.modes.get(Mode::ReportColorScheme)
        };
        if tell {
            self.0.say(Event::Reply(scheme_report(dark(look))));
        }
        if let (Some(r), Ok(config)) = (&*self.0.renderer.borrow(), DerivedConfig::new(&c)) {
            r.set_font_grid(font);
            r.change_config(config).ok();
        }
        let s = self.0.area.scale_factor();
        if self.0.area.width() > 0 {
            self.0.resized(self.0.area.width() * s, self.0.area.height() * s);
        }
        self.0.area.queue_render();
    }
    fn want_grid(&self, g: Grid) {
        let cell = self.0.font().1.cell_size();
        let (s, p) = (self.0.area.scale_factor() as u32, 2 * self.0.look.borrow().padding);
        let px = |cells: u16, one: u32| ((cells as u32 * one).div_ceil(s) + p) as i32;
        self.0.area.set_size_request(px(g.cols, cell.width), px(g.rows, cell.height));
        self.0.grid.set(g);
        self.0.state.lock().expect("no panic under it").terminal.resize(g.cols, g.rows).expect("memory for the grid");
    }
    fn grid(&self) -> Grid {
        self.0.grid.get()
    }
    fn text(&self) -> String {
        let st = self.0.state.lock().expect("no panic under it");
        let all = st.terminal.screen().dump_string_alloc(Point::Screen(Coordinate::default())).unwrap_or_default();
        all.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().into()
    }
    fn on_event(&self, f: Box<dyn Fn(Event)>) {
        *self.0.listener.borrow_mut() = Some(f);
    }
}
