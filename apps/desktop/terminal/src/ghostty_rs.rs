//! ghostty-rs: Ghostty 1.3.1 ported to Rust, in our fork. This is Ghostty's own surface (`ghostty-core`), with
//! its marking, clipboard, mouse, links, key bindings and search, in a GL area of ours. The program runs
//! elsewhere: its bytes come in through [`Terminal::feed`], and what the surface writes for it comes out as
//! events, the person's input apart from the terminal's answers.
//!
//! What a GTK runtime does for a surface (sizes, the clipboard, the input method, the pointer) is done here,
//! after the port's own GTK app (`ghostty-apprt-gtk`), which we do not build.
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::rc::{Rc, Weak};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ghostty_apprt::action::{Action, MouseVisibility, Target};
use ghostty_apprt::runtime_api::{
    ClipboardError, CoreApp, CoreSurface, DesiredFontSize, ExternalIo, InputEffect, RtApp, RtSurface, SurfaceId, Waker, WriteOrigin,
};
use ghostty_apprt::structs::{Clipboard, ClipboardRequest, ColorScheme, ContentScale, CursorPos, SurfaceSize};
use ghostty_config::cli_args::VecIterator;
use ghostty_config::config::Config;
use ghostty_core::{App, Surface};
use ghostty_input::binding::Action as Binding;
use ghostty_input::key::Action as KeyAction;
use ghostty_input::{Key, KeyEvent, Mods, MouseButton, MouseButtonState, ScrollMods, keycodes};
use ghostty_terminal::point::{Coordinate, Point};
use ghostty_vt::mouse_shape::MouseShape;
use gtk::prelude::*;
use gtk::{gdk, gio, glib};

use crate::{Ask, Event, Grid, Look, Terminal, dark};

/// Shared, so the listener may set a new one while it runs.
type Listener = Rc<dyn Fn(Event)>;

/// What Ghostty's keys do here: what belongs to a terminal, and nothing that opens windows, tabs or splits.
/// The user's own config comes after and may add to it or take from it.
const KEYS: &[&str] = &[
    "keybind=clear",
    "keybind=ctrl+shift+c=copy_to_clipboard",
    "keybind=ctrl+shift+v=paste_from_clipboard",
    "keybind=ctrl+insert=copy_to_clipboard",
    // Ghostty pastes the selection with it. The desktops' own Super+V (Omarchy's) sends it and means the clipboard.
    "keybind=shift+insert=paste_from_clipboard",
    "keybind=ctrl+shift+a=select_all",
    "keybind=shift+page_up=scroll_page_up",
    "keybind=shift+page_down=scroll_page_down",
    "keybind=shift+home=scroll_to_top",
    "keybind=shift+end=scroll_to_bottom",
    "keybind=performable:shift+arrow_left=adjust_selection:left",
    "keybind=performable:shift+arrow_right=adjust_selection:right",
    "keybind=performable:shift+arrow_up=adjust_selection:up",
    "keybind=performable:shift+arrow_down=adjust_selection:down",
];

/// The whole of Ghostty's configuration for a look: Ghostty's defaults, our keys, the user's
/// `~/.config/ghostty/config` (keys, scrolling, the cursor and the rest that belongs to the terminal), and
/// over that the look, which is the app's. `GJETR_NO_GHOSTTY_CONFIG` leaves the user's file out (tests).
fn config(l: &Look) -> Config {
    let hex = |c: &gdk::RGBA| {
        let b = |x: f32| (x * 255.).round() as u8;
        format!("#{:02x}{:02x}{:02x}", b(c.red()), b(c.green()), b(c.blue()))
    };
    let mut c = Config::new_default();
    // Light or dark is the look's: for `theme = light:…,dark:…` in the user's file, and for the answer to a
    // program that asks (the core takes it from here when the config has no conditions of its own).
    c.conditional_state.theme = if dark(l) { ghostty_config::conditional::Theme::Dark } else { ghostty_config::conditional::Theme::Light };
    let mut ours: Vec<String> = vec!["--config-default-files=false".into()];
    ours.extend(KEYS.iter().map(|k| format!("--{k}")));
    c.load_iter(&mut VecIterator::new(ours)).expect("arguments of ours");
    if std::env::var_os("GJETR_NO_GHOSTTY_CONFIG").is_none()
        && has_ghostty_config()
        && let Err(e) = c.load_default_files()
    {
        eprintln!("ghostty-rs: the user's config: {e}");
    }
    let pad = padding(l);
    let mut look = vec![
        "--font-family=".to_owned(),
        format!("--font-family={}", l.font),
        format!("--font-size={}", l.size),
        format!("--foreground={}", hex(&l.fg)),
        format!("--background={}", hex(&l.bg)),
        format!("--cursor-color={}", hex(&l.cursor)),
        format!("--window-padding-x={pad}"),
        format!("--window-padding-y={pad}"),
        "--window-padding-balance=false".to_owned(),
        "--background-opacity=1".to_owned(),
        "--custom-shader=".to_owned(),
        "--linux-cgroup=never".to_owned(),
    ];
    let optional = [("cursor-text", l.cursor_text), ("selection-background", l.selection_bg), ("selection-foreground", l.selection_fg)];
    look.extend(optional.iter().filter_map(|(k, c)| c.as_ref().map(|c| format!("--{k}={}", hex(c)))));
    look.extend(l.palette.iter().enumerate().map(|(i, c)| format!("--palette={i}={}", hex(c))));
    c.load_iter(&mut VecIterator::new(look)).expect("a look of ours");
    c.finalize().expect("a configuration of ours");
    c
}

/// Whether the user has a config for Ghostty. Without one, loading it would write Ghostty's template there.
fn has_ghostty_config() -> bool {
    use ghostty_config::file_load::{default_xdg_path, legacy_default_xdg_path};
    [default_xdg_path(), legacy_default_xdg_path()].iter().flatten().any(|p| std::path::Path::new(&p.to_text_lossy()).exists())
}

/// The look's padding, which is in logical pixels, as Ghostty has it: whole points, 72 to 96 pixels.
fn padding(l: &Look) -> u32 {
    (l.padding * 72).div_ceil(96)
}

/// And what Ghostty makes of that on a screen of this scale, in the screen's own pixels.
fn inset(l: &Look, scale: f64) -> u32 {
    (padding(l) as f64 * 96. * scale / 72.).floor() as u32
}

/// GTK's own libepoxy knows every GL function by a variable `epoxy_<name>`.
fn gl_function(name: &str) -> *const c_void {
    let symbol = std::ffi::CString::new(format!("epoxy_{name}")).expect("a function's name");
    unsafe {
        let at = libc::dlsym(libc::RTLD_DEFAULT, symbol.as_ptr()) as *const *const c_void;
        if at.is_null() { std::ptr::null() } else { *at }
    }
}

// ---- One app for all terminals: one font atlas, one mailbox ----

struct Shared {
    app: App,
    rt: Rc<Rt>,
    /// A tick is on its way to the main loop.
    ticking: Arc<AtomicBool>,
    /// A GL context of no window, for a terminal fed before it is shown. Its GPU state moves to the terminal's
    /// own context when that is realized.
    parking: OnceCell<gdk::GLContext>,
    next: Cell<SurfaceId>,
}

thread_local!(static SHARED: OnceCell<&'static Shared> = const { OnceCell::new() });

fn shared() -> &'static Shared {
    SHARED.with(|s| {
        *s.get_or_init(|| {
            let ticking = Arc::new(AtomicBool::new(false));
            let app = App::new(Arc::new(Wake(ticking.clone()))).expect("FreeType starts");
            // It lives as long as the main thread; terminals hold on to it.
            Box::leak(Box::new(Shared { app, rt: Rc::default(), ticking, parking: OnceCell::new(), next: Cell::new(1) }))
        })
    })
}

impl Shared {
    fn parking(&self) -> &gdk::GLContext {
        self.parking.get_or_init(|| {
            let display = gdk::Display::default().expect("a display");
            let c = display.create_gl_context().expect("a GL context");
            c.set_required_version(4, 3);
            c.set_allowed_apis(gdk::GLAPI::GL);
            c.realize().expect("a GL context of no window");
            c
        })
    }
}

/// Other threads ask for a tick: the app drains its mailbox on the main loop.
struct Wake(Arc<AtomicBool>);

impl Waker for Wake {
    fn wake(&self) {
        if !self.0.swap(true, Ordering::AcqRel) {
            glib::timeout_add_once(Duration::ZERO, tick);
        }
    }
}

fn tick() {
    let s = shared();
    s.ticking.store(false, Ordering::Release);
    if let Err(e) = s.app.tick(s.rt.as_ref()) {
        eprintln!("ghostty-rs: {e}");
    }
}

/// The runtime for the app: what the surfaces ask the app to do goes to the terminal it is for.
#[derive(Default)]
struct Rt {
    terminals: RefCell<HashMap<SurfaceId, Weak<Inner>>>,
}

impl Rt {
    fn get(&self, id: SurfaceId) -> Option<Rc<Inner>> {
        self.terminals.borrow().get(&id).and_then(Weak::upgrade)
    }
}

impl RtApp for Rt {
    fn perform_action(&self, target: Target<SurfaceId>, action: Action) -> bool {
        match target {
            Target::Surface(id) => self.get(id).is_some_and(|i| i.action(action)),
            Target::App => false,
        }
    }
}

/// What the surface writes for the program, from its IO thread, to the main loop in order. It never waits:
/// some writes come with the terminal locked.
struct Sink {
    id: SurfaceId,
    queue: Mutex<VecDeque<Out>>,
    scheduled: AtomicBool,
}

enum Out {
    Write(WriteOrigin, Vec<u8>),
    /// Everything before it was asked before the [`Terminal::reset`] of this number.
    Fence(u64),
}

impl Sink {
    fn put(&self, out: Out) {
        self.queue.lock().expect("no panic under it").push_back(out);
        if !self.scheduled.swap(true, Ordering::AcqRel) {
            let id = self.id;
            glib::timeout_add_once(Duration::ZERO, move || {
                if let Some(i) = shared().rt.get(id) {
                    i.deliver();
                }
            });
        }
    }
}

impl ExternalIo for Sink {
    fn write(&self, data: &[u8], origin: WriteOrigin) {
        self.put(Out::Write(origin, data.to_vec()));
    }
    fn fence(&self, token: u64) {
        self.put(Out::Fence(token));
    }
}

/// A debug callback of a GL context that keeps no pointer once the renderer's own handle to it is gone:
/// glow lets go of its callback in whatever context is current when the handle is dropped, which for a
/// terminal moved out of the parking context is not that one.
fn forget_debug_callback() {
    type SetCallback = unsafe extern "system" fn(Option<unsafe extern "system" fn()>, *const c_void);
    let f = gl_function("glDebugMessageCallback");
    if !f.is_null() {
        unsafe { std::mem::transmute::<*const c_void, SetCallback>(f)(None, std::ptr::null()) }
    }
}

/// Makes `c` current, or none.
fn current(c: &Option<gdk::GLContext>) {
    match c {
        Some(c) => c.make_current(),
        None => gdk::GLContext::clear_current(),
    }
}

/// The runtime for one surface.
struct Face {
    size: Cell<SurfaceSize>,
    scale: Cell<f32>,
    cursor: Cell<CursorPos>,
    title: RefCell<Option<String>>,
    sink: Arc<Sink>,
    inner: RefCell<Weak<Inner>>,
}

impl RtSurface for Face {
    fn close(&self, _process_active: bool) {}
    fn cgroup(&self) -> Option<String> {
        None
    }
    fn get_title(&self) -> Option<ghostty_os::osbytes::EncodedOs> {
        self.title.borrow().clone().map(Into::into)
    }
    fn get_content_scale(&self) -> ContentScale {
        ContentScale { x: self.scale.get(), y: self.scale.get() }
    }
    fn get_size(&self) -> SurfaceSize {
        self.size.get()
    }
    fn get_cursor_pos(&self) -> CursorPos {
        self.cursor.get()
    }
    fn clipboard_request(&self, clipboard: Clipboard, state: ClipboardRequest) -> bool {
        self.inner.borrow().upgrade().is_some_and(|i| i.read_clipboard(clipboard, state))
    }
    fn set_clipboard(&self, clipboard: Clipboard, contents: &[(String, Vec<u8>)], confirm: bool) {
        let Some(i) = self.inner.borrow().upgrade() else { return };
        let Some((_, text)) = contents.iter().find(|(mime, _)| mime == "text/plain") else { return };
        let text = String::from_utf8_lossy(text).into_owned();
        if confirm {
            i.ask(ClipboardRequest::Osc52Write(clipboard), text);
        } else {
            i.clipboard(clipboard).set_text(&text);
        }
    }
    fn default_termio_env(&self) -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
        vec![]
    }
    fn gl_proc_address(&self, name: &str) -> *const c_void {
        gl_function(name)
    }
    fn external_io(&self) -> Option<Arc<dyn ExternalIo>> {
        Some(self.sink.clone())
    }
}

/// The input method's part in the key being handled, as the port's GTK app keeps it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum InKey {
    No,
    Composing,
    NotComposing,
}

struct Inner {
    id: SurfaceId,
    area: gtk::GLArea,
    face: Rc<Face>,
    /// Made when first needed, at the grid asked for.
    core: RefCell<Option<Rc<Surface>>>,
    /// The renderer's GPU state lives in the area's context (else in none).
    gpu: Cell<bool>,
    look: RefCell<Look>,
    config: RefCell<Arc<Config>>,
    grid: Cell<Grid>,
    listener: RefCell<Option<Listener>>,
    im: gtk::IMMulticontext,
    composing: Cell<bool>,
    in_key: Cell<InKey>,
    im_text: RefCell<String>,
    /// A touchpad is scrolling (pixels, not wheel steps).
    precision: Cell<bool>,
    /// A touchpad's flick, still moving: pixels a second, and the frame callback that moves it.
    kinetic: Cell<f64>,
    kinetic_tick: RefCell<Option<gtk::TickCallbackId>>,
    /// What waits for the person's yes.
    asking: RefCell<Option<(ClipboardRequest, String)>>,
    /// The first left click into an unfocused terminal only takes the keyboard, as in Ghostty.
    swallow_release: Cell<bool>,
    search: Cell<(Option<usize>, Option<usize>)>,
    /// The surface is being made: what it asks the app to do waits, so no listener can ask for it again.
    creating: Cell<bool>,
    held: RefCell<Vec<Action>>,
    /// Writes are being given to the listener; one that runs a main loop of its own does not start another.
    delivering: Cell<bool>,
    /// The number of the last reset, and while its fence has not come: what was asked before it is dropped.
    generation: Cell<u64>,
    fenced: Cell<Option<u64>>,
}

pub struct GhosttyRs(Rc<Inner>);

fn mods(m: gdk::ModifierType) -> Mods {
    Mods {
        shift: m.contains(gdk::ModifierType::SHIFT_MASK),
        ctrl: m.contains(gdk::ModifierType::CONTROL_MASK),
        alt: m.contains(gdk::ModifierType::ALT_MASK),
        super_: m.contains(gdk::ModifierType::SUPER_MASK),
        caps_lock: m.contains(gdk::ModifierType::LOCK_MASK),
        ..Mods::default()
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

fn shape_name(shape: MouseShape) -> &'static str {
    match shape {
        MouseShape::Default => "default",
        MouseShape::Help => "help",
        MouseShape::Pointer => "pointer",
        MouseShape::ContextMenu => "context-menu",
        MouseShape::Progress => "progress",
        MouseShape::Wait => "wait",
        MouseShape::Cell => "cell",
        MouseShape::Crosshair => "crosshair",
        MouseShape::Text => "text",
        MouseShape::VerticalText => "vertical-text",
        MouseShape::Alias => "alias",
        MouseShape::Copy => "copy",
        MouseShape::NoDrop => "no-drop",
        MouseShape::Move => "move",
        MouseShape::NotAllowed => "not-allowed",
        MouseShape::Grab => "grab",
        MouseShape::Grabbing => "grabbing",
        MouseShape::AllScroll => "all-scroll",
        MouseShape::ColResize => "col-resize",
        MouseShape::RowResize => "row-resize",
        MouseShape::NResize => "n-resize",
        MouseShape::EResize => "e-resize",
        MouseShape::SResize => "s-resize",
        MouseShape::WResize => "w-resize",
        MouseShape::NeResize => "ne-resize",
        MouseShape::NwResize => "nw-resize",
        MouseShape::SeResize => "se-resize",
        MouseShape::SwResize => "sw-resize",
        MouseShape::EwResize => "ew-resize",
        MouseShape::NsResize => "ns-resize",
        MouseShape::NeswResize => "nesw-resize",
        MouseShape::NwseResize => "nwse-resize",
        MouseShape::ZoomIn => "zoom-in",
        MouseShape::ZoomOut => "zoom-out",
    }
}

fn button(n: u32) -> MouseButton {
    match n {
        1 => MouseButton::Left,
        2 => MouseButton::Middle,
        3 => MouseButton::Right,
        4 => MouseButton::Four,
        5 => MouseButton::Five,
        6 => MouseButton::Six,
        7 => MouseButton::Seven,
        8 => MouseButton::Eight,
        9 => MouseButton::Nine,
        10 => MouseButton::Ten,
        11 => MouseButton::Eleven,
        _ => MouseButton::Unknown,
    }
}

/// How fast a flick dies down, in seconds, and the speed below which it stops (logical pixels a second).
const KINETIC_DECAY: f64 = 0.325;
const KINETIC_STOP: f64 = 20.;

impl Inner {
    fn say(&self, e: Event) {
        let f = self.listener.borrow().clone();
        if let Some(f) = f {
            f(e);
        }
    }

    fn scale(&self) -> f64 {
        self.area.scale_factor() as f64
    }

    /// The surface, made on first need: before the area is shown it is made in the parking context and its
    /// GPU state let go, to be made again in the area's own.
    fn core(&self) -> Rc<Surface> {
        if let Some(c) = &*self.core.borrow() {
            return c.clone();
        }
        assert!(!self.creating.replace(true), "ghostty-rs: the surface was asked for while it was being made");
        let s = shared();
        let config = self.config.borrow().clone();
        let scale = self.scale() as f32;
        self.face.scale.set(scale);
        let dpi = (96. * scale) as u16;
        let cell = s
            .app
            .cell_size(&config, DesiredFontSize { points: config.font_size, xdpi: dpi, ydpi: dpi })
            .expect("a font, or the one built in");
        if self.face.size.get().width == 0 {
            let g = self.grid.get();
            let pad = 2 * inset(&self.look.borrow(), scale as f64);
            self.face.size.set(SurfaceSize { width: g.cols as u32 * cell.width + pad, height: g.rows as u32 * cell.height + pad });
        }
        let in_area = self.area.is_realized();
        if in_area {
            self.area.make_current();
        } else {
            s.parking().make_current();
        }
        let rt: Rc<dyn RtApp> = s.rt.clone();
        let core = s.app.create_surface(self.id, (*config).clone(), rt, self.face.clone()).expect("a terminal surface");
        if in_area {
            self.gpu.set(true);
        } else {
            core.renderer_unrealized();
            forget_debug_callback();
            gdk::GLContext::clear_current();
        }
        *self.core.borrow_mut() = Some(core.clone());
        self.creating.set(false);
        for action in self.held.take() {
            self.action(action);
        }
        let scheme = if dark(&self.look.borrow()) { ColorScheme::Dark } else { ColorScheme::Light };
        core.color_scheme_callback(scheme).ok();
        core.focus_callback(self.area.has_focus()).ok();
        core.occlusion_callback(self.area.is_mapped()).ok();
        core
    }

    fn realized(&self) {
        self.im.set_client_widget(Some(&self.area));
        let Some(core) = self.core.borrow().clone() else { return };
        if !self.gpu.get() {
            self.area.make_current();
            match core.renderer_realized() {
                Ok(()) => self.gpu.set(true),
                Err(e) => eprintln!("ghostty-rs: {e}"),
            }
        }
    }

    fn unrealized(&self) {
        if let Some(core) = self.core.borrow().clone()
            && self.gpu.replace(false)
        {
            self.area.make_current();
            core.renderer_unrealized();
        }
        self.im.set_client_widget(gtk::Widget::NONE);
    }

    /// The area has been given so many device pixels.
    fn resized(&self, width: i32, height: i32) {
        let size = SurfaceSize { width: width as u32, height: height as u32 };
        let scale = self.scale() as f32;
        let new = self.core.borrow().is_none();
        if new {
            self.face.size.set(size);
        }
        let core = self.core();
        if self.face.scale.replace(scale) != scale {
            core.content_scale_callback(ContentScale { x: scale, y: scale }).ok();
        }
        self.face.size.set(size);
        core.size_callback(size).ok();
        self.grid_now(&core);
    }

    /// Says the grid if it changed.
    fn grid_now(&self, core: &Surface) {
        let g = core.size().grid();
        let grid = Grid { cols: g.columns.max(1), rows: g.rows.max(1) };
        if self.grid.replace(grid) != grid {
            self.say(Event::Grid(grid));
        }
    }

    /// One write at a time, taken from the queue as it is given, so a listener that runs a main loop of its
    /// own cannot have a later write given before an earlier one.
    fn deliver(&self) {
        self.face.sink.scheduled.store(false, Ordering::Release);
        if self.delivering.replace(true) {
            return;
        }
        loop {
            let next = self.face.sink.queue.lock().expect("no panic under it").pop_front();
            match next {
                None => break,
                Some(Out::Fence(n)) => {
                    if self.fenced.get() == Some(n) {
                        self.fenced.set(None);
                    }
                }
                Some(Out::Write(..)) if self.fenced.get().is_some() => {}
                Some(Out::Write(WriteOrigin::Input, bytes)) => self.say(Event::Keys(&bytes)),
                Some(Out::Write(WriteOrigin::Reply, bytes)) => self.say(Event::Reply(&bytes)),
            }
        }
        self.delivering.set(false);
    }

    fn action(&self, action: Action) -> bool {
        if self.creating.get() {
            self.held.borrow_mut().push(action);
            return true;
        }
        match action {
            Action::Render => self.area.queue_render(),
            Action::SetTitle(t) => {
                let title = t.title.to_text_lossy();
                *self.face.title.borrow_mut() = Some(title.clone());
                self.say(Event::Title(&title));
            }
            Action::Pwd(p) => self.say(Event::Folder(&p.pwd.to_text_lossy())),
            Action::RingBell => self.say(Event::Bell),
            Action::OpenUrl(u) => self.say(Event::Link(&u.url.to_text_lossy())),
            Action::MouseShape(s) => self.area.set_cursor_from_name(Some(shape_name(s))),
            Action::MouseVisibility(v) => match v {
                MouseVisibility::Hidden => self.area.set_cursor_from_name(Some("none")),
                MouseVisibility::Visible => self.area.set_cursor_from_name(Some("text")),
            },
            Action::StartSearch(_) => self.found((None, None)),
            Action::EndSearch => self.found((None, None)),
            Action::SearchTotal(t) => self.found((t.total, self.search.get().1)),
            Action::SearchSelected(s) => self.found((self.search.get().0, s.selected)),
            // A change of light and dark: the same config again, under the new conditions. At once, so the
            // program's report that follows already has it.
            Action::ReloadConfig(r) if r.soft => {
                let (core, config) = (self.core.borrow().clone(), self.config.borrow().clone());
                if let Some(core) = core {
                    core.update_config(&config).ok();
                }
            }
            Action::CellSize(_) | Action::SizeLimit(_) | Action::InitialSize(_) | Action::Scrollbar(_) => {}
            Action::ColorChange(_) | Action::ConfigChange(_) | Action::RendererHealth(_) | Action::MouseOverLink(_) => {}
            _ => return false,
        }
        true
    }

    fn found(&self, f: (Option<usize>, Option<usize>)) {
        self.search.set(f);
        self.say(Event::Found { total: f.0, selected: f.1 });
    }

    fn clipboard(&self, c: Clipboard) -> gdk::Clipboard {
        match c {
            Clipboard::Standard => self.area.clipboard(),
            Clipboard::Selection | Clipboard::Primary => self.area.primary_clipboard(),
        }
    }

    fn read_clipboard(&self, c: Clipboard, req: ClipboardRequest) -> bool {
        let clipboard = self.clipboard(c);
        if req == ClipboardRequest::Paste && !clipboard.formats().contains_type(glib::Type::STRING) {
            return false;
        }
        let id = self.id;
        clipboard.read_text_async(None::<&gio::Cancellable>, move |r| {
            if let (Ok(Some(text)), Some(i)) = (r, shared().rt.get(id)) {
                i.complete(req, text.to_string());
            }
        });
        true
    }

    fn complete(&self, req: ClipboardRequest, text: String) {
        match self.core().complete_clipboard_request(req, text.as_bytes(), false) {
            Err(ClipboardError::UnsafePaste | ClipboardError::UnauthorizedPaste) => self.ask(req, text),
            Err(e) => eprintln!("ghostty-rs: the clipboard: {e}"),
            Ok(()) => {}
        }
    }

    fn ask(&self, req: ClipboardRequest, text: String) {
        *self.asking.borrow_mut() = Some((req, text));
        let asking = self.asking.borrow().clone();
        let Some((req, text)) = asking else { return };
        self.say(Event::Ask(match req {
            ClipboardRequest::Paste => Ask::Paste(&text),
            ClipboardRequest::Osc52Read(_) => Ask::ClipboardRead,
            ClipboardRequest::Osc52Write(_) => Ask::ClipboardWrite(&text),
        }));
    }

    fn bind(&self, action: &str) -> bool {
        match Binding::parse(action) {
            Ok(a) => self.core().perform_binding_action(&a).unwrap_or(false),
            Err(_) => false,
        }
    }

    fn focused(&self, yes: bool) {
        if yes {
            self.im.focus_in()
        } else {
            self.im.focus_out()
        }
        if let Some(core) = self.core.borrow().clone() {
            core.focus_callback(yes).ok();
        }
    }

    fn stop_kinetic(&self) {
        self.kinetic.set(0.);
        if let Some(id) = self.kinetic_tick.take() {
            id.remove();
        }
    }

    /// Scroll by logical pixels (touchpad) or wheel steps, as the port's GTK app does: inverted for natural
    /// scrolling, in device pixels, and ten times a touchpad's pixels.
    fn scroll(&self, dy: f64, precision: bool) {
        let m = if precision { 10. } else { 1. };
        let s = self.scale();
        self.core().scroll_callback(0., -dy * s * m, ScrollMods { precision, ..ScrollMods::default() }).ok();
    }

    // ---- the input method, after the port's GTK app ----

    fn key(&self, ev: &gdk::KeyEvent, action: KeyAction) -> bool {
        let core = self.core();
        let p = core.ime_point();
        let s = self.scale();
        self.im.set_cursor_location(&gdk::Rectangle::new((p.x as f64 / s) as i32, (p.y as f64 / s) as i32, 1, 1));
        self.in_key.set(if self.composing.get() { InKey::Composing } else { InKey::NotComposing });
        let handled = self.im.filter_keypress(ev);
        let was = self.in_key.replace(InKey::No);
        if handled && (self.composing.get() || was == InKey::Composing || self.im_text.borrow().is_empty()) {
            return true;
        }
        let code = ev.keycode();
        let physical = keycodes::entries().iter().find(|e| e.native == code).map_or(Key::Unidentified, |e| e.key);
        let key = meant(ev.keyval(), physical);
        let mut m = mods(ev.modifier_state());
        // GTK leaves out the modifier a modifier key is; Ghostty's core counts on it.
        let down = action != KeyAction::Release;
        match key {
            Key::ShiftLeft | Key::ShiftRight => m.shift = down,
            Key::ControlLeft | Key::ControlRight => m.ctrl = down,
            Key::AltLeft | Key::AltRight => m.alt = down,
            Key::MetaLeft | Key::MetaRight => m.super_ = down,
            _ => {}
        }
        if self.im_text.borrow().is_empty()
            && let Some(c) = ev.keyval().to_unicode().filter(|c| *c >= ' ')
        {
            self.im_text.borrow_mut().push(c);
        }
        let plain =
            self.area.display().map_keycode(code).into_iter().flatten().find(|(k, _)| k.group() == ev.layout() as i32 && k.level() == 0);
        let text = self.im_text.take();
        let effect = core.key_callback(KeyEvent {
            action,
            key,
            mods: m,
            consumed_mods: mods(ev.consumed_modifiers() & gdk::MODIFIER_MASK),
            composing: self.composing.get(),
            utf8: text.as_bytes(),
            unshifted_codepoint: plain.and_then(|(_, k)| k.to_unicode()).map_or(0, |c| c as u32),
        });
        match effect {
            Ok(InputEffect::Consumed | InputEffect::Closed) if down => {
                self.stop_kinetic();
                if self.composing.get() {
                    self.im.reset();
                    core.preedit_callback(None).ok();
                }
                true
            }
            _ => false,
        }
    }

    fn committed(&self, text: &str) {
        if self.in_key.get() == InKey::NotComposing {
            *self.im_text.borrow_mut() = text.to_owned();
            return;
        }
        self.composing.set(false);
        let core = self.core();
        core.preedit_callback(None).ok();
        core.key_callback(KeyEvent { action: KeyAction::Press, key: Key::Unidentified, utf8: text.as_bytes(), ..KeyEvent::default() }).ok();
    }

    fn preedit(&self, text: Option<&str>) {
        self.composing.set(text.is_some());
        if let Some(core) = self.core.borrow().clone() {
            core.preedit_callback(text.map(str::as_bytes)).ok();
        }
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.stop_kinetic();
        let s = shared();
        s.rt.terminals.borrow_mut().remove(&self.id);
        if let Some(core) = self.core.take() {
            // Its GPU state goes in the context it lives in.
            let context = if self.gpu.get() { self.area.context() } else { Some(s.parking().clone()) };
            current(&context);
            s.app.delete_surface(self.id);
            if Rc::strong_count(&core) > 1 {
                // The app is still handling a message for it, further up the stack: the last of it goes when
                // the main loop is back, in its context then too.
                glib::idle_add_local_once(move || {
                    current(&context);
                    drop(core);
                    gdk::GLContext::clear_current();
                });
            } else {
                drop(core);
            }
            gdk::GLContext::clear_current();
        }
    }
}

impl GhosttyRs {
    pub fn new(look: &Look) -> Self {
        let s = shared();
        let id = s.next.get();
        s.next.set(id + 1);
        let area = gtk::GLArea::builder().focusable(true).hexpand(true).vexpand(true).build();
        area.set_required_version(4, 3);
        area.set_allowed_apis(gdk::GLAPI::GL);
        area.set_cursor_from_name(Some("text"));
        let sink = Arc::new(Sink { id, queue: Mutex::default(), scheduled: AtomicBool::new(false) });
        let face = Rc::new(Face {
            size: Cell::new(SurfaceSize { width: 0, height: 0 }),
            scale: Cell::new(1.),
            cursor: Cell::new(CursorPos { x: -1., y: -1. }),
            title: RefCell::default(),
            sink,
            inner: RefCell::default(),
        });
        let i = Rc::new(Inner {
            id,
            area: area.clone(),
            face: face.clone(),
            core: RefCell::default(),
            gpu: Cell::new(false),
            look: RefCell::new(look.clone()),
            config: RefCell::new(Arc::new(config(look))),
            grid: Cell::new(Grid { cols: 80, rows: 24 }),
            listener: RefCell::default(),
            im: gtk::IMMulticontext::new(),
            composing: Cell::new(false),
            in_key: Cell::new(InKey::No),
            im_text: RefCell::default(),
            precision: Cell::new(false),
            kinetic: Cell::new(0.),
            kinetic_tick: RefCell::default(),
            asking: RefCell::default(),
            swallow_release: Cell::new(false),
            search: Cell::new((None, None)),
            creating: Cell::new(false),
            held: RefCell::default(),
            delivering: Cell::new(false),
            generation: Cell::new(0),
            fenced: Cell::new(None),
        });
        *face.inner.borrow_mut() = Rc::downgrade(&i);
        s.rt.terminals.borrow_mut().insert(id, Rc::downgrade(&i));
        // The widget outlives nothing here: each handler holds the inside weakly.
        let me = Rc::downgrade(&i);
        macro_rules! with {
            ($i:ident => $body:expr) => {{
                let me = me.clone();
                move || {
                    if let Some($i) = me.upgrade() {
                        $body
                    }
                }
            }};
        }
        area.connect_resize({
            let f = me.clone();
            move |_, w, h| {
                if let Some(i) = f.upgrade() {
                    i.resized(w, h)
                }
            }
        });
        area.connect_render({
            let f = me.clone();
            move |_, _| {
                if let Some(i) = f.upgrade()
                    && let Some(core) = i.core.borrow().clone()
                    && i.gpu.get()
                    && let Err(e) = core.draw_frame(0)
                {
                    eprintln!("ghostty-rs: {e}");
                }
                glib::Propagation::Stop
            }
        });
        let realize = with!(i => i.realized());
        area.connect_realize(move |_| realize());
        let unrealize = with!(i => i.unrealized());
        area.connect_unrealize(move |_| unrealize());
        let map = with!(i => if let Some(c) = i.core.borrow().clone() { c.occlusion_callback(true).ok(); });
        area.connect_map(move |_| map());
        let unmap = with!(i => if let Some(c) = i.core.borrow().clone() { c.occlusion_callback(false).ok(); });
        area.connect_unmap(move |_| unmap());
        area.connect_scale_factor_notify({
            let f = me.clone();
            move |a| {
                if let Some(i) = f.upgrade()
                    && let Some(c) = i.core.borrow().clone()
                {
                    let s = a.scale_factor() as f32;
                    i.face.scale.set(s);
                    c.content_scale_callback(ContentScale { x: s, y: s }).ok();
                }
            }
        });

        // The input method.
        i.im.connect_commit({
            let f = me.clone();
            move |_, text| {
                if let Some(i) = f.upgrade() {
                    i.committed(text)
                }
            }
        });
        i.im.connect_preedit_start({
            let f = me.clone();
            move |_| {
                if let Some(i) = f.upgrade() {
                    i.composing.set(true);
                    i.im_text.borrow_mut().clear();
                }
            }
        });
        i.im.connect_preedit_changed({
            let f = me.clone();
            move |im| {
                if let Some(i) = f.upgrade() {
                    let (text, _, _) = im.preedit_string();
                    i.preedit(Some(&text));
                }
            }
        });
        i.im.connect_preedit_end({
            let f = me.clone();
            move |_| {
                if let Some(i) = f.upgrade() {
                    i.preedit(None);
                }
            }
        });

        // Focus.
        let focus = gtk::EventControllerFocus::new();
        let enter = with!(i => i.focused(true));
        focus.connect_enter(move |_| enter());
        let leave = with!(i => i.focused(false));
        focus.connect_leave(move |_| leave());
        area.add_controller(focus);

        // Keys.
        area.add_controller({
            let keys = gtk::EventControllerKey::new();
            let on = |action: KeyAction| {
                let w = me.clone();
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

        // Buttons: marking, the middle click's paste, Ctrl and click on a link, the program's own mouse.
        area.add_controller({
            let click = gtk::GestureClick::new();
            click.set_button(0);
            let f = me.clone();
            click.connect_pressed(move |g, _, x, y| {
                let Some(i) = f.upgrade() else { return };
                i.stop_kinetic();
                // Whether it is this window's focus, active or not: a click that brings the whole window
                // forward still marks.
                let had = i.area.is_focus();
                if !had {
                    i.area.grab_focus();
                }
                let b = button(g.current_button());
                if !had && b == MouseButton::Left {
                    i.swallow_release.set(true);
                    return;
                }
                let s = i.scale();
                let pos = CursorPos { x: (x * s) as f32, y: (y * s) as f32 };
                i.face.cursor.set(pos);
                let core = i.core();
                let m = mods(g.current_event_state());
                core.cursor_pos_callback(pos, Some(m)).ok();
                core.mouse_button_callback(MouseButtonState::Press, b, m).ok();
            });
            let f = me.clone();
            click.connect_released(move |g, _, _, _| {
                let Some(i) = f.upgrade() else { return };
                let b = button(g.current_button());
                if b == MouseButton::Left && i.swallow_release.replace(false) {
                    return;
                }
                i.core().mouse_button_callback(MouseButtonState::Release, b, mods(g.current_event_state())).ok();
            });
            click
        });
        area.add_controller({
            let motion = gtk::EventControllerMotion::new();
            let f = me.clone();
            motion.connect_motion(move |c, x, y| {
                let Some(i) = f.upgrade() else { return };
                let s = i.scale();
                let pos = CursorPos { x: (x * s) as f32, y: (y * s) as f32 };
                let was = i.face.cursor.get();
                if (was.x - pos.x).abs() < 1. && (was.y - pos.y).abs() < 1. {
                    return;
                }
                i.face.cursor.set(pos);
                i.core().cursor_pos_callback(pos, Some(mods(c.current_event_state()))).ok();
            });
            let f = me.clone();
            motion.connect_leave(move |c| {
                let Some(i) = f.upgrade() else { return };
                let pos = CursorPos { x: -1., y: -1. };
                i.face.cursor.set(pos);
                i.core().cursor_pos_callback(pos, Some(mods(c.current_event_state()))).ok();
            });
            motion
        });

        // The wheel in steps, the touchpad in pixels, and a flick that runs on and dies down.
        area.add_controller({
            let wheel =
                gtk::EventControllerScroll::new(gtk::EventControllerScrollFlags::VERTICAL | gtk::EventControllerScrollFlags::KINETIC);
            let begin = with!(i => { i.stop_kinetic(); i.precision.set(true); });
            wheel.connect_scroll_begin(move |_| begin());
            let end = with!(i => i.precision.set(false));
            wheel.connect_scroll_end(move |_| end());
            let f = me.clone();
            wheel.connect_scroll(move |c, _, dy| {
                if let Some(i) = f.upgrade() {
                    let precision = i.precision.get() || c.unit() == gdk::ScrollUnit::Surface;
                    i.scroll(dy, precision);
                }
                glib::Propagation::Stop
            });
            let f = me.clone();
            wheel.connect_decelerate(move |_, _, vy| {
                let Some(i) = f.upgrade() else { return };
                i.stop_kinetic();
                i.kinetic.set(vy);
                let last = Cell::new(None::<i64>);
                let g = f.clone();
                let id = i.area.add_tick_callback(move |_, clock| {
                    let Some(i) = g.upgrade() else { return glib::ControlFlow::Break };
                    let now = clock.frame_time();
                    let dt = last.replace(Some(now)).map_or(0., |t| (now - t) as f64 / 1e6);
                    let v = i.kinetic.get();
                    if v.abs() < KINETIC_STOP {
                        i.kinetic_tick.take();
                        return glib::ControlFlow::Break;
                    }
                    if dt > 0. {
                        i.scroll(v * dt, true);
                        i.kinetic.set(v * (-dt / KINETIC_DECAY).exp());
                    }
                    glib::ControlFlow::Continue
                });
                *i.kinetic_tick.borrow_mut() = Some(id);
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
        // CAN ends whatever sequence was cut off; RIS is a new terminal. Answers still on their way were asked
        // by what came before: the fence drops them.
        let i = &self.0;
        let core = i.core();
        core.feed(b"\x18\x1bc");
        let n = i.generation.get() + 1;
        i.generation.set(n);
        i.fenced.set(Some(n));
        core.fence(n);
    }
    fn feed(&self, bytes: &[u8]) {
        self.0.core().feed(bytes);
    }
    fn set_look(&self, look: &Look) {
        *self.0.look.borrow_mut() = look.clone();
        let c = Arc::new(config(look));
        *self.0.config.borrow_mut() = c.clone();
        let Some(core) = self.0.core.borrow().clone() else { return };
        if let Err(e) = core.update_config(&c) {
            eprintln!("ghostty-rs: {e}");
        }
        let scheme = if dark(look) { ColorScheme::Dark } else { ColorScheme::Light };
        core.color_scheme_callback(scheme).ok();
        self.0.grid_now(&core);
        self.0.area.queue_render();
    }
    fn want_grid(&self, g: Grid) {
        let i = &self.0;
        i.grid.set(g);
        let s = i.scale();
        let pad = 2 * inset(&i.look.borrow(), s);
        let cell = match i.core.borrow().clone() {
            Some(c) => {
                let cell = c.size().cell;
                (cell.width, cell.height)
            }
            None => {
                let config = i.config.borrow().clone();
                let dpi = (96. * s) as u16;
                let c = shared()
                    .app
                    .cell_size(&config, DesiredFontSize { points: config.font_size, xdpi: dpi, ydpi: dpi })
                    .expect("a font, or the one built in");
                (c.width, c.height)
            }
        };
        let px = |cells: u16, one: u32| ((cells as u32 * one + pad) as f64 / s).ceil() as i32;
        i.area.set_size_request(px(g.cols, cell.0), px(g.rows, cell.1));
        let device = SurfaceSize { width: g.cols as u32 * cell.0 + pad, height: g.rows as u32 * cell.1 + pad };
        match i.core.borrow().clone() {
            Some(c) => {
                i.face.size.set(device);
                c.size_callback(device).ok();
            }
            None => i.face.size.set(device),
        }
    }
    fn grid(&self) -> Grid {
        self.0.grid.get()
    }
    fn text(&self) -> String {
        let core = self.0.core();
        let t = core.lock_terminal();
        let all = t.screen().dump_string_alloc(Point::Screen(Coordinate::default())).unwrap_or_default();
        all.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().into()
    }
    fn on_event(&self, f: Box<dyn Fn(Event)>) {
        *self.0.listener.borrow_mut() = Some(Rc::from(f));
    }
    fn selection(&self) -> Option<String> {
        self.0.core().selection_string().filter(|s| !s.is_empty())
    }
    fn select_all(&self) {
        self.0.bind("select_all");
    }
    fn copy(&self) {
        self.0.bind("copy_to_clipboard");
    }
    fn paste(&self) {
        self.0.bind("paste_from_clipboard");
    }
    fn answer(&self, yes: bool) {
        let i = &self.0;
        let Some((req, text)) = i.asking.take() else { return };
        if !yes {
            return;
        }
        match req {
            ClipboardRequest::Osc52Write(c) => i.clipboard(c).set_text(&text),
            _ => {
                if let Err(e) = i.core().complete_clipboard_request(req, text.as_bytes(), true) {
                    eprintln!("ghostty-rs: the clipboard: {e}");
                }
            }
        }
    }
    fn search(&self, needle: &str) {
        if needle.is_empty() {
            self.0.bind("end_search");
        } else {
            // Ghostty's "next" goes from the newest hit to older ones; the first is the one nearest the bottom.
            self.0.bind(&format!("search:{needle}"));
            self.0.bind("navigate_search:next");
        }
    }
    fn search_next(&self, older: bool) {
        self.0.bind(if older { "navigate_search:next" } else { "navigate_search:previous" });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ghostty takes whole points only, and would keep its own two without a word.
    #[test]
    fn the_padding_is_the_looks() {
        for px in [0, 8, 14] {
            let look = Look { padding: px, ..Look::from_ghostty_theme("monospace", 12., "").expect("an empty theme") };
            let c = config(&look);
            assert_eq!((c.window_padding_x.top_left, c.window_padding_y.bottom_right), (padding(&look), padding(&look)));
            assert!((px..=px + 1).contains(&inset(&look, 1.)));
        }
    }
}
