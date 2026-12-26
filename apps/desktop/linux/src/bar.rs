//! The bar over the middle: which agent it is, and what can be done with it. Its buttons are the app's actions
//! (`app.do`), so a button and its key are the same thing.
use gjetr_core::LinkState;
use gjetr_core::frame::Side;
use gtk::glib;
use gtk::prelude::*;

// Lucide's (ISC), as the pages have them: `apps/ui/src/gallery/icons.js`.
pub const PANEL_LEFT: &str = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-14a2 2 0 0 1 2-2ZM9 3v18";
pub const PANEL_RIGHT: &str = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-14a2 2 0 0 1 2-2ZM15 3v18";
pub const TERMINAL: &str = "m7 11 2-2-2-2M11 13h4M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-14a2 2 0 0 1 2-2Z";
pub const SESSION: &str = "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM13 8H7M17 12H7";
pub const STOP: &str = "M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Z";
pub const GEAR: &str = "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0Z";

pub const MIC: &str = "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3";
pub const MIC_OFF: &str =
    "M2 2 22 22M18.89 13.23A7.12 7.12 0 0 0 19 12v-2M5 10v2a7 7 0 0 0 12 5M15 9.34V5a3 3 0 0 0-5.68-1.33M9 9v3a3 3 0 0 0 5.12 2.12M12 19v3";
pub const HOLD: &str = "M15 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z";
pub const PLAY: &str = "M6 3 20 12 6 21Z";
pub const PHONE: &str = "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z";
pub const HANG_UP: &str = "M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91M22 2 2 22";
pub const UP: &str = "m18 15-6-6-6 6";
pub const DOWN: &str = "m6 9 6 6 6-6";
pub const CHEVRON: &str = "m9 18 6-6-6-6";

mod imp {
    use std::cell::RefCell;

    use gtk::prelude::*;
    use gtk::subclass::prelude::*;
    use gtk::{glib, graphene, gsk};

    /// A line icon in the text's colour, sharp at any scale.
    #[derive(Default)]
    pub struct Icon {
        pub path: RefCell<Option<gsk::Path>>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for Icon {
        const NAME: &'static str = "GjetrIcon";
        type Type = super::Icon;
        type ParentType = gtk::Widget;
    }

    impl ObjectImpl for Icon {}

    impl WidgetImpl for Icon {
        fn measure(&self, _: gtk::Orientation, _: i32) -> (i32, i32, i32, i32) {
            (16, 16, -1, -1)
        }

        fn snapshot(&self, s: &gtk::Snapshot) {
            let w = self.obj();
            let Some(path) = &*self.path.borrow() else { return };
            let side = w.width().min(w.height()) as f32;
            s.translate(&graphene::Point::new((w.width() as f32 - side) / 2., (w.height() as f32 - side) / 2.));
            s.scale(side / 24., side / 24.);
            let stroke = gsk::Stroke::new(2.);
            stroke.set_line_cap(gsk::LineCap::Round);
            stroke.set_line_join(gsk::LineJoin::Round);
            s.append_stroke(path, &stroke, &w.color());
        }
    }
}

glib::wrapper! {
    pub struct Icon(ObjectSubclass<imp::Icon>) @extends gtk::Widget, @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}

impl Icon {
    pub fn new(path: &str) -> Icon {
        let i: Icon = glib::Object::new();
        i.set(path);
        i
    }

    pub fn set(&self, path: &str) {
        use gtk::subclass::prelude::ObjectSubclassIsExt;
        *self.imp().path.borrow_mut() = Some(gtk::gsk::Path::parse(path).expect("the icons above are paths"));
        self.queue_draw();
    }
}

/// A button for an action of the app. A click leaves the keyboard where it is.
pub fn button(content: &impl IsA<gtk::Widget>, tip: &str, does: &str) -> gtk::Button {
    let b = gtk::Button::builder().child(content).tooltip_text(tip).focus_on_click(false).valign(gtk::Align::Center).build();
    b.set_css_classes(&["tool"]);
    b.set_action_name(Some("app.do"));
    b.set_action_target_value(Some(&does.to_variant()));
    b
}

fn word(text: &str, does: &str, class: &str) -> gtk::Button {
    let b = button(&gtk::Label::new(Some(text)), "", does);
    b.set_css_classes(&["tool", "word", class]);
    b
}

/// What the bar says.
#[derive(Default, Clone, PartialEq)]
pub struct Facts {
    pub title: String,
    pub sub: String,
    pub link: LinkState,
    /// The panels that are not docked have their button here.
    pub open: [bool; 2],
    /// The one in the middle has both, and shows its terminal or not.
    pub terminal: Option<bool>,
    pub working: bool,
    pub decide: bool,
    /// It can be called, and there is no call.
    pub call: bool,
}

pub struct Bar {
    pub widget: gtk::Box,
    dot: gtk::Box,
    title: gtk::Label,
    sub: gtk::Label,
    panels: [gtk::Button; 2],
    view: gtk::Button,
    view_icon: Icon,
    gear: gtk::Button,
    stop: gtk::Button,
    call: gtk::Button,
    decide: [gtk::Button; 2],
    said: std::cell::RefCell<Option<Facts>>,
}

impl Bar {
    pub fn new() -> Bar {
        let widget = gtk::Box::new(gtk::Orientation::Horizontal, 2);
        widget.add_css_class("bar");
        let label = |class: &str| {
            let l = gtk::Label::builder().ellipsize(gtk::pango::EllipsizeMode::End).xalign(0.).build();
            l.add_css_class(class);
            l
        };
        let dot = gtk::Box::builder().valign(gtk::Align::Center).css_classes(["dot"]).build();
        let (title, sub) = (label("title"), label("sub"));
        let view_icon = Icon::new(TERMINAL);
        let b = Bar {
            panels: [
                button(&Icon::new(PANEL_LEFT), "Workspace", "focus.workspace"),
                button(&Icon::new(PANEL_RIGHT), "Agents", "focus.agents"),
            ],
            view: button(&view_icon, "Session or terminal", "view.toggle"),
            view_icon,
            gear: button(&Icon::new(GEAR), "Settings", "app.settings"),
            stop: button(&Icon::new(STOP), "Interrupt", "agent.interrupt"),
            call: button(&Icon::new(PHONE), "Call", "call.toggle"),
            decide: [word("Deny", "agent.deny", "deny"), word("Allow", "agent.approve", "allow")],
            said: Default::default(),
            widget,
            dot,
            title,
            sub,
        };
        let fill = gtk::Box::builder().hexpand(true).build();
        let line: [&gtk::Widget; 12] = [
            b.panels[0].upcast_ref(),
            b.dot.upcast_ref(),
            b.title.upcast_ref(),
            b.sub.upcast_ref(),
            fill.upcast_ref(),
            b.decide[0].upcast_ref(),
            b.decide[1].upcast_ref(),
            b.stop.upcast_ref(),
            b.call.upcast_ref(),
            b.view.upcast_ref(),
            b.gear.upcast_ref(),
            b.panels[1].upcast_ref(),
        ];
        line.iter().for_each(|w| b.widget.append(*w));
        b
    }

    pub fn show(&self, f: Facts) {
        if self.said.borrow().as_ref() == Some(&f) {
            return;
        }
        self.title.set_text(&f.title);
        self.sub.set_text(&f.sub);
        self.sub.set_visible(!f.sub.is_empty());
        self.dot.set_css_classes(&["dot", f.link.name()]);
        for s in Side::BOTH {
            self.panels[s as usize].set_visible(f.open[s as usize]);
        }
        self.gear.set_visible(f.open[Side::Workspace as usize]);
        self.view.set_visible(f.terminal.is_some());
        self.view_icon.set(if f.terminal == Some(true) { SESSION } else { TERMINAL });
        self.stop.set_visible(f.working);
        self.call.set_visible(f.call);
        self.decide.iter().for_each(|b| b.set_visible(f.decide));
        *self.said.borrow_mut() = Some(f);
    }
}
