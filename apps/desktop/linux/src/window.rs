//! The window: the middle, a panel on each side, and what can lie over them. Everything is laid over one empty
//! ground and placed by the frame's numbers, so a panel that is docked or let go never moves between parents
//! (a page would be drawn anew).
use std::cell::{Cell, RefCell};
use std::rc::Rc;

use gjetr_core::frame::{Frame, Side};
use gtk::prelude::*;
use gtk::{gdk, glib};

use crate::bar::Bar;
use crate::find::{Find, Search};
use crate::strip::Strip;

const SEAM: i32 = 9;
const SHEET: (i32, i32) = (820, 860);
const FORM: i32 = 480;
const SHEET_GAP: i32 = 24;

/// What the window tells.
pub struct Tells {
    /// Its width is another.
    pub width: Box<dyn Fn(i32)>,
    /// A seam is dragged there: the panel's width; and whether that was the end of it. Says the width it gets.
    pub drag: Box<dyn Fn(Side, f64, bool) -> i32>,
    /// A click beside what lies over the rest.
    pub away: Box<dyn Fn()>,
    /// The line to search with.
    pub search: Rc<dyn Fn(Search)>,
}

/// Where things are.
struct At {
    /// The frame at a width. Asked while the window is laid out, so that it is never a frame behind.
    frame: Box<dyn Fn(i32) -> Frame>,
    width: Cell<i32>,
    /// The panel that is open over the middle.
    open: Cell<Option<Side>>,
    dragged: Cell<Option<(Side, i32)>>,
}

impl At {
    fn width(&self, f: &Frame, s: Side) -> i32 {
        self.dragged.get().filter(|d| d.0 == s).map_or(f.place(s).width, |d| d.1)
    }
}

pub struct Window {
    pub window: gtk::ApplicationWindow,
    over: gtk::Overlay,
    pub bar: Bar,
    /// The call, under the bar.
    pub strip: Strip,
    pub find: Find,
    pub middle: gtk::Stack,
    nothing: gtk::Label,
    problem: gtk::Label,
    panels: [gtk::Box; 2],
    seams: [gtk::Box; 2],
    scrim: gtk::Box,
    sheet: gtk::Box,
    note: gtk::Label,
    note_ends: RefCell<Option<glib::SourceId>>,
    at: Rc<At>,
}

/// What lies over the rest, and where.
#[derive(Clone, Copy, PartialEq)]
pub enum Over {
    /// A page in the middle's place: the panels beside it go on, and open over it.
    Middle,
    /// A page over everything.
    Page,
    /// A form over everything, as tall as it is.
    Form,
}

impl Window {
    pub fn new(app: &gtk::Application, size: (i32, i32), frame: Box<dyn Fn(i32) -> Frame>, tells: Tells) -> Window {
        let tells = Rc::new(tells);
        let at = Rc::new(At { frame, width: Cell::new(0), open: Cell::default(), dragged: Cell::default() });
        let block = |class: &str| gtk::Box::builder().css_classes([class]).overflow(gtk::Overflow::Hidden).build();
        let label = |class: &str| gtk::Label::builder().css_classes([class]).visible(false).wrap(true).build();

        let (bar, strip, find) = (Bar::new(), Strip::new(), Find::new(tells.search.clone()));
        let middle = gtk::Stack::builder().vexpand(true).build();
        let nothing = gtk::Label::builder().css_classes(["nothing"]).wrap(true).justify(gtk::Justification::Center).build();
        middle.add_named(&nothing, Some("nothing"));
        let problem = label("problem");
        let column = gtk::Box::new(gtk::Orientation::Vertical, 0);
        column.append(&bar.widget);
        column.append(&strip.widget);
        column.append(&problem);
        column.append(&find.widget);
        column.append(&middle);

        let over = gtk::Overlay::builder().child(&gtk::Box::new(gtk::Orientation::Horizontal, 0)).build();
        let w = Window {
            window: gtk::ApplicationWindow::builder().application(app).title("Gjetr").decorated(false).child(&over).build(),
            over,
            bar,
            strip,
            find,
            middle,
            nothing,
            problem,
            panels: Side::BOTH.map(|s| block(s.name())),
            seams: Side::BOTH.map(|_| block("seam")),
            scrim: block("scrim"),
            sheet: block("sheet"),
            note: label("note"),
            note_ends: RefCell::default(),
            at,
        };
        w.window.set_default_size(size.0, size.1);
        w.scrim.set_visible(false);
        w.sheet.set_visible(false);
        w.note.set_halign(gtk::Align::Center);
        w.note.set_valign(gtk::Align::End);
        w.note.set_margin_bottom(18);

        // The later lies over the earlier. The panels are under the scrim until one of them is open over the middle.
        w.over.add_overlay(&column);
        w.panels.iter().chain(&w.seams).chain([&w.scrim, &w.sheet]).for_each(|p| w.over.add_overlay(p));
        w.over.add_overlay(&w.note);
        w.place_children(&column, tells.clone());
        for s in Side::BOTH {
            w.make_seam(s, tells.clone());
        }
        let away = gtk::GestureClick::new();
        away.connect_pressed(move |_, _, _, _| (tells.away)());
        w.scrim.add_controller(away);
        w
    }

    fn place_children(&self, column: &gtk::Box, tells: Rc<Tells>) {
        let (at, column) = (self.at.clone(), column.clone().upcast::<gtk::Widget>());
        let panels = self.panels.clone().map(|p| p.upcast::<gtk::Widget>());
        let seams = self.seams.clone().map(|p| p.upcast::<gtk::Widget>());
        let (scrim, sheet) = (self.scrim.clone().upcast::<gtk::Widget>(), self.sheet.clone().upcast::<gtk::Widget>());
        self.over.connect_get_child_position(move |over, child| {
            let (w, h) = (over.width(), over.height());
            if at.width.replace(w) != w {
                // Told once the layout is done: what follows from it may change the layout.
                let tells = tells.clone();
                glib::idle_add_local_once(move || (tells.width)(w));
            }
            let f = (at.frame)(w);
            let rect = |x: i32, y: i32, w: i32, h: i32| Some(gdk::Rectangle::new(x, y, w.max(1), h.max(1)));
            let taken = |s: Side| if f.place(s).docked() { at.width(&f, s) } else { 0 };
            let (left, right) = (taken(Side::Workspace), taken(Side::Agents));
            if *child == column {
                return rect(left, 0, w - left - right, h);
            }
            if *child == scrim {
                return rect(0, 0, w, h);
            }
            if *child == sheet {
                if child.has_css_class("middle") {
                    return rect(left, 0, w - left - right, h);
                }
                // A page takes the room it is given; a form knows how tall it is.
                let form = child.has_css_class("fits");
                let sw = if form { FORM } else { SHEET.0 }.min(w - 2 * SHEET_GAP);
                let tall = if form { child.measure(gtk::Orientation::Vertical, sw).1 } else { SHEET.1 };
                let sh = tall.min(h - 2 * SHEET_GAP);
                return rect((w - sw) / 2, (h - sh) / 2, sw, sh);
            }
            for s in Side::BOTH {
                let wide = at.width(&f, s);
                let edge = if s == Side::Workspace { wide } else { w - wide };
                if *child == panels[s as usize] {
                    return rect(if s == Side::Workspace { 0 } else { edge }, 0, wide, h);
                }
                if *child == seams[s as usize] {
                    return rect(edge - SEAM / 2, 0, SEAM, h);
                }
            }
            None
        });
    }

    /// Drags a docked panel's width; a double click gives it the one it came with.
    fn make_seam(&self, side: Side, tells: Rc<Tells>) {
        let seam = &self.seams[side as usize];
        seam.set_cursor_from_name(Some("col-resize"));
        let g = gtk::GestureDrag::new();
        let from = Rc::new(Cell::new((0, 0.)));
        let (at, start) = (self.at.clone(), from.clone());
        g.connect_drag_begin(move |_, x, _| start.set(((at.frame)(at.width.get()).place(side).width, x)));
        let (at, over, ends) = (self.at.clone(), self.over.clone(), tells.clone());
        let seam_now = seam.clone();
        // The seam moves under the pointer, so what counts is where the pointer is in the window.
        let to = move |g: &gtk::GestureDrag| {
            let (_, y) = g.start_point()?;
            let (dx, _) = g.offset()?;
            let x = seam_now.compute_point(&over, &gtk::graphene::Point::new((from.get().1 + dx) as f32, y as f32))?.x() as f64;
            Some(if side == Side::Workspace { x } else { over.width() as f64 - x })
        };
        let to = Rc::new(to);
        let (over, to2) = (self.over.clone(), to.clone());
        g.connect_drag_update(move |g, _, _| {
            if let Some(x) = to2(g) {
                at.dragged.set(Some((side, (tells.drag)(side, x, false))));
                over.queue_allocate();
            }
        });
        let (at, over) = (self.at.clone(), self.over.clone());
        g.connect_drag_end(move |g, _, _| {
            // Not by the offset: it is counted from the seam, which has come along.
            let moved = at.dragged.take().is_some();
            if let Some(x) = to(g).filter(|_| moved) {
                (ends.drag)(side, x, true);
            }
            over.queue_allocate();
        });
        seam.add_controller(g);
    }

    /// Puts a panel's page in its place, for good.
    pub fn fill(&self, side: Side, page: &impl IsA<gtk::Widget>) {
        self.panels[side as usize].append(page);
    }

    /// The frame changed: shows and hides what follows from it.
    pub fn settle(&self) {
        let f = (self.at.frame)(self.over.width());
        if self.at.open.get().is_some_and(|s| f.place(s).docked()) {
            self.at.open.set(None);
        }
        let open = self.at.open.get();
        for s in Side::BOTH {
            let (docked, panel) = (f.place(s).docked(), &self.panels[s as usize]);
            panel.set_visible(docked || open == Some(s));
            panel.set_css_classes(if docked { &["panel", "docked"] } else { &["panel", "over"] });
            panel.add_css_class(s.name());
            self.seams[s as usize].set_visible(docked);
        }
        let over_all = self.sheet.is_visible() && !self.sheet.has_css_class("middle");
        self.scrim.set_visible(open.is_some() || over_all);
        // What lies over the middle is last but the notes, with the scrim right under it.
        self.sheet.insert_before(&self.over, Some(&self.note));
        if let Some(s) = open {
            let above: &gtk::Widget = if over_all { self.sheet.upcast_ref() } else { self.note.upcast_ref() };
            self.panels[s as usize].insert_before(&self.over, Some(above));
            self.scrim.insert_before(&self.over, Some(&self.panels[s as usize]));
        }
        if over_all {
            self.scrim.insert_before(&self.over, Some(&self.sheet));
        }
        self.over.queue_allocate();
    }

    pub fn docked(&self, s: Side) -> bool {
        (self.at.frame)(self.over.width()).place(s).docked()
    }

    pub fn opened(&self) -> Option<Side> {
        self.at.open.get()
    }

    /// Opens a panel over the middle, or closes the one that is.
    pub fn open(&self, side: Option<Side>) {
        self.at.open.set(side);
        self.settle();
    }

    /// A page or a form over the rest; what was there goes.
    pub fn sheet(&self, content: Option<(&gtk::Widget, Over)>) {
        self.sheet.set_css_classes(match content {
            Some((_, Over::Middle)) => &["sheet", "middle"],
            Some((_, Over::Form)) => &["sheet", "fits"],
            _ => &["sheet"],
        });
        while let Some(old) = self.sheet.first_child() {
            self.sheet.remove(&old);
        }
        if let Some((c, _)) = content {
            self.sheet.append(c);
        }
        self.sheet.set_visible(content.is_some());
        self.settle();
    }

    pub fn sheet_shown(&self) -> bool {
        self.sheet.is_visible()
    }

    /// In the middle while no agent is.
    pub fn say_nothing(&self, title: &str, text: &str) {
        self.nothing.set_markup(&format!("<b>{}</b>\n{}", glib::markup_escape_text(title), glib::markup_escape_text(text)));
    }

    /// A line under the bar, for as long as it is so.
    pub fn problem(&self, text: Option<&str>) {
        self.problem.set_text(text.unwrap_or_default());
        self.problem.set_visible(text.is_some());
    }

    /// Something to read once.
    pub fn note(self: &Rc<Self>, text: &str) {
        self.note.set_text(text);
        self.note.set_visible(true);
        let w = Rc::downgrade(self);
        let after = std::time::Duration::from_millis(2_500 + 50 * text.chars().count() as u64);
        let ends = glib::timeout_add_local_once(after, move || {
            if let Some(w) = w.upgrade() {
                w.note_ends.take();
                w.note.set_visible(false);
            }
        });
        if let Some(before) = self.note_ends.replace(Some(ends)) {
            before.remove();
        }
    }
}
