//! A mouse for the hidden screen (../nested.sh), as wtype is its keyboard: wlroots' virtual pointer.
//!   gjetr-pointer <W>x<H> <what…>      in the screen's own pixels
//!   move X Y | down [button] | up [button] | click X Y [button] | twice X Y | drag X Y X Y | scroll LINES | wait MS
use std::time::{Duration, Instant};

use wayland_client::protocol::wl_pointer::{Axis, ButtonState};
use wayland_client::protocol::{wl_registry, wl_seat};
use wayland_client::{Connection, Dispatch, QueueHandle, delegate_noop};
use wayland_protocols_wlr::virtual_pointer::v1::client::{zwlr_virtual_pointer_manager_v1 as manager, zwlr_virtual_pointer_v1 as pointer};

#[derive(Default)]
struct Found {
    manager: Option<manager::ZwlrVirtualPointerManagerV1>,
}

impl Dispatch<wl_registry::WlRegistry, ()> for Found {
    fn event(me: &mut Self, r: &wl_registry::WlRegistry, e: wl_registry::Event, _: &(), _: &Connection, q: &QueueHandle<Self>) {
        if let wl_registry::Event::Global { name, interface, .. } = e
            && interface == "zwlr_virtual_pointer_manager_v1"
        {
            me.manager = Some(r.bind(name, 1, q, ()));
        }
    }
}
delegate_noop!(Found: ignore wl_seat::WlSeat);
delegate_noop!(Found: manager::ZwlrVirtualPointerManagerV1);
delegate_noop!(Found: pointer::ZwlrVirtualPointerV1);

fn main() {
    let mut args = std::env::args().skip(1);
    let size = args.next().and_then(|s| s.split_once('x').and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?))));
    let (w, h) = size.expect("gjetr-pointer <W>x<H> <what…>");
    let conn = Connection::connect_to_env().expect("a Wayland screen");
    let mut queue = conn.new_event_queue();
    let q = queue.handle();
    conn.display().get_registry(&q, ());
    let mut found = Found::default();
    queue.roundtrip(&mut found).expect("an answer");
    let p = found.manager.as_ref().expect("this screen takes no virtual pointer").create_virtual_pointer(None, &q, ());
    let t0 = Instant::now();
    let send = |f: &dyn Fn(u32)| {
        f(t0.elapsed().as_millis() as u32);
        p.frame();
        conn.flush().expect("the screen is there");
        std::thread::sleep(Duration::from_millis(16));
    };
    // The seat has just got a mouse; the windows need a moment to take it.
    send(&|t| p.motion_absolute(t, 0, 0, w, h));
    std::thread::sleep(Duration::from_millis(200));

    let to = |x: u32, y: u32| send(&|t| p.motion_absolute(t, x, y, w, h));
    // Linux's numbers: 1 left, 2 right, 3 middle.
    let press = |b: u32, s: ButtonState| send(&|t| p.button(t, 0x110 + b - 1, s));
    let click = |b: u32| {
        press(b, ButtonState::Pressed);
        press(b, ButtonState::Released);
    };
    let mut args = args.peekable();
    while let Some(what) = args.next() {
        let mut n = || args.next_if(|a| a.parse::<i32>().is_ok()).and_then(|a| a.parse::<i32>().ok());
        let mut must = || n().expect("a number") as u32;
        match what.as_str() {
            "move" => to(must(), must()),
            "down" => press(n().unwrap_or(1) as u32, ButtonState::Pressed),
            "up" => press(n().unwrap_or(1) as u32, ButtonState::Released),
            "click" => {
                to(must(), must());
                click(n().unwrap_or(1) as u32);
            }
            "twice" => {
                to(must(), must());
                click(1);
                click(1);
            }
            "drag" => {
                let (x, y, x2, y2) = (must() as i32, must() as i32, must() as i32, must() as i32);
                to(x as u32, y as u32);
                press(1, ButtonState::Pressed);
                for i in 1..=12 {
                    to((x + (x2 - x) * i / 12) as u32, (y + (y2 - y) * i / 12) as u32);
                }
                press(1, ButtonState::Released);
            }
            "scroll" => {
                let lines = n().expect("a number");
                for _ in 0..lines.abs() {
                    send(&|t| p.axis_discrete(t, Axis::VerticalScroll, 15. * lines.signum() as f64, lines.signum()));
                }
            }
            "wait" => std::thread::sleep(Duration::from_millis(must() as u64)),
            other => panic!("{other}?"),
        }
    }
    std::thread::sleep(Duration::from_millis(50));
}
