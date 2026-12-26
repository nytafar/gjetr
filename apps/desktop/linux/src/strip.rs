//! The call, over what is in the middle: who is on the line, how it goes, and what can be done about it. The
//! same strip as the panels draw on the Chief of Staff's row (`voiceStrip` in `apps/ui/src/gallery/lib.js`).
use gtk::prelude::*;
use serde_json::Value;

use crate::bar::{CHEVRON, HANG_UP, HOLD, Icon, MIC, MIC_OFF, PLAY, button};

mod imp {
    use std::cell::Cell;

    use gtk::prelude::*;
    use gtk::subclass::prelude::*;
    use gtk::{glib, graphene, gsk};

    const BARS: [f32; 5] = [0.45, 0.8, 1., 0.7, 0.4];

    /// Five bars, as tall as the sound is loud: whether the microphone hears anything is seen here.
    #[derive(Default)]
    pub struct Meter {
        pub level: Cell<f32>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for Meter {
        const NAME: &'static str = "GjetrMeter";
        type Type = super::Meter;
        type ParentType = gtk::Widget;
    }

    impl ObjectImpl for Meter {}

    impl WidgetImpl for Meter {
        fn measure(&self, _: gtk::Orientation, _: i32) -> (i32, i32, i32, i32) {
            (18, 18, -1, -1)
        }

        fn snapshot(&self, s: &gtk::Snapshot) {
            let w = self.obj();
            let (tall, step) = (w.height() as f32, w.width() as f32 / BARS.len() as f32);
            for (i, share) in BARS.iter().enumerate() {
                let h = (tall * share * self.level.get()).max(3.);
                let bar = graphene::Rect::new(i as f32 * step + (step - 2.) / 2., (tall - h) / 2., 2., h);
                s.push_rounded_clip(&gsk::RoundedRect::from_rect(bar, 1.));
                s.append_color(&w.color(), &bar);
                s.pop();
            }
        }
    }
}

gtk::glib::wrapper! {
    pub struct Meter(ObjectSubclass<imp::Meter>) @extends gtk::Widget, @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}

pub struct Strip {
    pub widget: gtk::Box,
    meter: Meter,
    line: gtk::Label,
    state: gtk::Label,
    go: Icon,
    time: gtk::Label,
    mute: (gtk::Button, Icon),
    hold: (gtk::Button, Icon),
    caption: gtk::Label,
}

impl Strip {
    pub fn new() -> Strip {
        let label = |class: &str| gtk::Label::builder().css_classes([class]).build();
        let act = |icon: &str, tip: &str, does: &str| {
            let i = Icon::new(icon);
            (button(&i, tip, does), i)
        };
        let meter: Meter = gtk::glib::Object::builder().property("valign", gtk::Align::Center).property("css-name", "GjetrMeter").build();
        let s = Strip {
            widget: gtk::Box::builder().orientation(gtk::Orientation::Vertical).css_classes(["strip"]).visible(false).build(),
            meter,
            line: label("title"),
            state: label("sub"),
            go: Icon::new(CHEVRON),
            time: label("time"),
            mute: act(MIC, "Mute", "call.mute"),
            hold: act(HOLD, "Hold", "call.hold"),
            caption: gtk::Label::builder().css_classes(["caption"]).xalign(0.).wrap(true).lines(2).build(),
        };
        s.line.set_ellipsize(gtk::pango::EllipsizeMode::End);
        s.caption.set_ellipsize(gtk::pango::EllipsizeMode::End);
        let who = gtk::Box::new(gtk::Orientation::Horizontal, 6);
        let parts: [&gtk::Widget; 4] = [s.meter.upcast_ref(), s.line.upcast_ref(), s.state.upcast_ref(), s.go.upcast_ref()];
        parts.iter().for_each(|w| who.append(*w));
        let end = act(HANG_UP, "Hang up", "call.end").0;
        end.add_css_class("end");
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 2);
        row.append(&button(&who, "Go to the one on the line", "call.open"));
        row.append(&gtk::Box::builder().hexpand(true).build());
        let rest: [&gtk::Widget; 4] = [s.time.upcast_ref(), s.mute.0.upcast_ref(), s.hold.0.upcast_ref(), end.upcast_ref()];
        rest.iter().for_each(|w| row.append(*w));
        s.widget.append(&row);
        s.widget.append(&s.caption);
        s
    }

    /// `voice` is what the panels are told ([`gjetr_core::Core::voice`]); null takes the strip away.
    pub fn show(&self, line: &str, voice: &Value) {
        self.widget.set_visible(voice.is_object());
        let state = voice["state"].as_str().unwrap_or_default();
        let word = match state {
            "ringing" => "Ringing…",
            "listening" => "Listening",
            "speaking" => "Speaking",
            "muted" => "Muted",
            "hold" => "On hold",
            "parked" => "Parked",
            _ => "",
        };
        self.widget.set_css_classes(&["strip", state]);
        self.line.set_text(line);
        self.state.set_text(word);
        self.go.set_visible(voice["elsewhere"] == true);
        self.time.set_text(voice["time"].as_str().unwrap_or_default());
        let turn = |(b, i): &(gtk::Button, Icon), on: bool, off: (&str, &str), done: (&str, &str)| {
            let (icon, tip) = if on { done } else { off };
            i.set(icon);
            b.set_tooltip_text(Some(tip));
            b.set_sensitive(state != "ringing");
        };
        turn(&self.mute, state == "muted", (MIC, "Mute"), (MIC_OFF, "Unmute"));
        turn(&self.hold, matches!(state, "hold" | "parked"), (HOLD, "Hold"), (PLAY, "Resume"));
        let said = &voice["caption"];
        let text = said["text"].as_str().unwrap_or_default();
        self.caption.set_visible(!text.is_empty());
        self.caption.set_text(&if said["you"] == true { format!("You: {text}") } else { text.to_owned() });
    }

    /// How loud it is on the line, as root mean square.
    pub fn level(&self, rms: f32) {
        use gtk::subclass::prelude::ObjectSubclassIsExt;
        // Speech is around a tenth of full scale; the ear hears by steps of ten.
        let level = if rms > 0. { (1. + rms.log10() / 2.5).clamp(0., 1.) } else { 0. };
        if self.meter.imp().level.replace(level) != level {
            self.meter.queue_draw();
        }
    }
}
