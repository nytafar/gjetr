//! Where the side panels go (#10): docked beside the middle or lying over it, how wide, and what the middle
//! keeps. The fourth port of apps/ui/src/frame/layout.ts, held to fixtures/frame/layout.json as the others are.
use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// On the left.
    Workspace,
    /// On the right.
    Agents,
}

impl Side {
    pub const BOTH: [Side; 2] = [Side::Workspace, Side::Agents];

    pub fn name(self) -> &'static str {
        match self {
            Side::Workspace => "workspace",
            Side::Agents => "agents",
        }
    }
    pub fn other(self) -> Side {
        Side::BOTH[(self as usize + 1) % 2]
    }
}

/// The reader's own picks, kept with the settings.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FramePrefs {
    pub dock: [bool; 2],
    pub width: [i32; 2],
    /// The one docked last wins when there is room for one.
    pub last: Side,
}

impl Default for FramePrefs {
    fn default() -> Self {
        FramePrefs { dock: [true, true], width: [320, 340], last: Side::Workspace }
    }
}

const DOCK_FROM: i32 = 600;
const MIN_MIDDLE: i32 = 320;
const MIN_PANEL: i32 = 240;
const MAX_PANEL: i32 = 480;
const OVERLAY_MAX: i32 = 400;
const OVERLAY_GUTTER: i32 = 48;
const SNAPS: [i32; 3] = [280, 340, 420];
const SNAP_REACH: i32 = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub width: i32,
    /// Why it is not docked: `off`, `narrow` or `no-room`.
    pub over: Option<&'static str>,
}

impl Place {
    pub fn docked(self) -> bool {
        self.over.is_none()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Frame {
    pub panels: [Place; 2],
    pub middle: i32,
    pub can_dock: bool,
}

impl Frame {
    pub fn of(window: i32, p: &FramePrefs) -> Frame {
        let over = |why| Place { width: OVERLAY_MAX.min(window - OVERLAY_GUTTER), over: Some(why) };
        if window < DOCK_FROM {
            return Frame { panels: [over("narrow"); 2], middle: window, can_dock: false };
        }
        let room = window - MIN_MIDDLE;
        let mut want: [Option<i32>; 2] = std::array::from_fn(|i| p.dock[i].then(|| p.width[i].clamp(MIN_PANEL, MAX_PANEL)));
        if let [Some(w), Some(a)] = want
            && w + a > room
        {
            let (too_much, give) = (w + a - room, w + a - 2 * MIN_PANEL);
            if give >= too_much {
                let keep = 1. - too_much as f64 / give as f64;
                want = want.map(|x| x.map(|x| MIN_PANEL + ((x - MIN_PANEL) as f64 * keep).floor() as i32));
            } else {
                want[p.last.other() as usize] = None;
            }
        }
        want[0] = want[0].map(|w| w.min(room - want[1].unwrap_or(0)));
        want[1] = want[1].map(|a| a.min(room - want[0].unwrap_or(0)));
        let want = want.map(|x| x.filter(|x| *x >= MIN_PANEL));
        let place = |i: usize| match want[i] {
            Some(width) => Place { width, over: None },
            None => over(if p.dock[i] { "no-room" } else { "off" }),
        };
        Frame { panels: [place(0), place(1)], middle: window - want.iter().flatten().sum::<i32>(), can_dock: true }
    }

    pub fn place(&self, s: Side) -> Place {
        self.panels[s as usize]
    }

    /// What a panel's pin offers: `dock`, `undock`, or nothing where the window cannot dock.
    pub fn pin_offer(&self, s: Side) -> Option<&'static str> {
        self.can_dock.then(|| if self.place(s).docked() { "undock" } else { "dock" })
    }

    /// The picks after a tap on a panel's pin.
    pub fn pin(&self, p: &FramePrefs, s: Side) -> FramePrefs {
        let mut p = *p;
        if let Some(offer) = self.pin_offer(s) {
            p.dock[s as usize] = offer == "dock";
            if offer == "dock" {
                p.last = s;
            }
        }
        p
    }

    /// A docked panel's width while its seam is dragged there: in bounds, and settled on a snap within reach.
    pub fn drag(&self, window: i32, s: Side, to: f64) -> i32 {
        let other = self.place(s.other());
        let taken = if other.docked() { other.width } else { 0 };
        let most = (window - MIN_MIDDLE - taken).clamp(MIN_PANEL, MAX_PANEL);
        let w = (to.round() as i32).clamp(MIN_PANEL, MAX_PANEL);
        let snap = SNAPS.into_iter().filter(|x| (x - w).abs() <= SNAP_REACH).min_by_key(|x| (x - w).abs());
        snap.unwrap_or(w).min(most)
    }
}

impl FramePrefs {
    /// From the settings file; what does not hold is the default.
    pub fn read(v: &Value) -> FramePrefs {
        let d = FramePrefs::default();
        let width = |s: Side| v[s.name()]["width"].as_i64().map(|w| w as i32).filter(|w| (MIN_PANEL..=MAX_PANEL).contains(w));
        FramePrefs {
            dock: Side::BOTH.map(|s| v[s.name()]["docked"].as_bool().unwrap_or(d.dock[s as usize])),
            width: Side::BOTH.map(|s| width(s).unwrap_or(d.width[s as usize])),
            last: if v["last"] == "agents" { Side::Agents } else { d.last },
        }
    }

    pub fn write(&self) -> Value {
        let one = |s: Side| json!({"docked": self.dock[s as usize], "width": self.width[s as usize]});
        json!({"workspace": one(Side::Workspace), "agents": one(Side::Agents), "last": self.last.name()})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picks(v: &Value) -> FramePrefs {
        FramePrefs {
            dock: Side::BOTH.map(|s| v["dock"][s.name()].as_bool().unwrap()),
            width: Side::BOTH.map(|s| v["width"][s.name()].as_i64().unwrap() as i32),
            last: if v["last"] == "agents" { Side::Agents } else { Side::Workspace },
        }
    }

    #[test]
    fn the_shared_cases() {
        let all = crate::fixtures::json("frame/layout.json");
        for c in all["cases"].as_array().unwrap() {
            let f = Frame::of(c["window"]["width"].as_i64().unwrap() as i32, &picks(&c["prefs"]));
            let place = |s| match f.place(s) {
                Place { width, over: None } => json!({"mode": "docked", "width": width}),
                Place { width, over: Some(why) } => json!({"mode": "overlay", "width": width, "why": why}),
            };
            for s in Side::BOTH {
                assert_eq!(place(s), c["expect"][s.name()], "{} {s:?}", c["name"]);
            }
            assert_eq!(
                (json!(f.middle), json!(f.can_dock)),
                (c["expect"]["middle"].clone(), c["expect"]["canDock"].clone()),
                "{}",
                c["name"]
            );
        }
        for c in all["pins"].as_array().unwrap() {
            let (p, s) = (picks(&c["prefs"]), if c["side"] == "agents" { Side::Agents } else { Side::Workspace });
            let f = Frame::of(c["window"]["width"].as_i64().unwrap() as i32, &p);
            assert_eq!(json!(f.pin_offer(s)), c["offer"], "{}", c["name"]);
            if c["then"].is_object() {
                assert_eq!(f.pin(&p, s), picks(&c["then"]), "{}", c["name"]);
            }
        }
    }

    #[test]
    fn pins_drags_and_the_file() {
        let p = FramePrefs::default();
        let f = Frame::of(1400, &p);
        assert_eq!(f.pin_offer(Side::Agents), Some("undock"));
        let off = f.pin(&p, Side::Agents);
        assert_eq!((off.dock, Frame::of(1400, &off).place(Side::Agents).over), ([true, false], Some("off")));
        assert_eq!(Frame::of(1400, &off).pin(&off, Side::Agents).last, Side::Agents);
        assert_eq!(Frame::of(500, &p).pin_offer(Side::Agents), None);
        assert_eq!([f.drag(1400, Side::Agents, 351.), f.drag(1400, Side::Agents, 380.), f.drag(1400, Side::Agents, 9.)], [340, 380, 240]);
        assert_eq!(Frame::of(900, &p).drag(900, Side::Workspace, 470.), 900 - 320 - Frame::of(900, &p).place(Side::Agents).width);
        assert_eq!(FramePrefs::read(&off.write()), off);
        assert_eq!(FramePrefs::read(&json!({"agents": {"width": 9000, "docked": "no"}})), p);
    }
}
