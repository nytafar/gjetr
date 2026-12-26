//! What a run cost: frame intervals, time spent painting, when frames were shown, CPU and memory.
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use gtk::gdk;
use gtk::glib;
use gtk::prelude::*;
use serde_json::{Value, json};

#[derive(Default)]
struct Data {
    ticks: Vec<i64>,
    paint_start: i64,
    paints: Vec<f64>,
    /// frame counter -> when the compositor asked for the next one, µs. Hyprland 0.57 discards the
    /// presentation feedback, so this stands in for "shown": the frame has been taken by then.
    shown: BTreeMap<i64, i64>,
    last_painted: i64,
    on: bool,
}

#[derive(Clone)]
pub struct Meter(Rc<RefCell<Data>>);

impl Meter {
    /// Keeps the frame clock running and notes every frame, as a requestAnimationFrame loop does.
    pub fn attach(w: &impl IsA<gtk::Widget>, clock: &gdk::FrameClock) -> Meter {
        let m = Meter(Rc::default());
        let d = m.0.clone();
        w.add_tick_callback(move |_, _| {
            let mut d = d.borrow_mut();
            let now = glib::monotonic_time();
            if d.on {
                d.ticks.push(now);
                let n = d.last_painted;
                d.shown.entry(n).or_insert(now);
            }
            glib::ControlFlow::Continue
        });
        let d = m.0.clone();
        clock.connect_before_paint(move |_| d.borrow_mut().paint_start = glib::monotonic_time());
        let d = m.0.clone();
        clock.connect_after_paint(move |c| {
            let mut d = d.borrow_mut();
            if d.on {
                let ms = (glib::monotonic_time() - d.paint_start) as f64 / 1000.;
                d.paints.push(ms);
            }
            d.last_painted = c.frame_counter();
        });
        m
    }
    pub fn start(&self) {
        let mut d = self.0.borrow_mut();
        d.ticks.clear();
        d.paints.clear();
        d.on = true;
    }
    pub fn stop(&self) -> Value {
        let mut d = self.0.borrow_mut();
        d.on = false;
        let intervals: Vec<f64> = d.ticks.windows(2).map(|w| (w[1] - w[0]) as f64 / 1000.).collect();
        let long = intervals.iter().filter(|x| **x > 25.).count();
        json!({"interval": stats(&intervals), "over25ms": long, "work": stats(&d.paints)})
    }
    /// When the first frame from `n` on was shown.
    pub fn shown_from(&self, n: i64) -> Option<i64> {
        self.0.borrow().shown.range(n..).next().map(|(_, t)| *t)
    }
}

pub fn stats(xs: &[f64]) -> Value {
    if xs.is_empty() {
        return json!({"n": 0});
    }
    let mut s = xs.to_vec();
    s.sort_by(f64::total_cmp);
    let q = |p: f64| ((s[((s.len() - 1) as f64 * p) as usize]) * 100.).round() / 100.;
    json!({"n": s.len(), "p50": q(0.5), "p95": q(0.95), "max": q(1.0)})
}

/// This process and everything it started: pid list, CPU so far in ms, PSS in MB.
pub fn tree() -> Vec<u32> {
    let mut parents: Vec<(u32, u32)> = vec![];
    for e in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else { continue };
        if let Some(ppid) = stat(pid).and_then(|f| f.get(1)?.parse().ok()) {
            parents.push((pid, ppid));
        }
    }
    let mut out = vec![std::process::id()];
    let mut i = 0;
    while i < out.len() {
        let p = out[i];
        out.extend(parents.iter().filter(|(_, pp)| *pp == p).map(|(c, _)| *c));
        i += 1;
    }
    out
}

/// Fields after the command name: state, ppid, ... utime is the 12th, stime the 13th.
fn stat(pid: u32) -> Option<Vec<String>> {
    let s = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    Some(s.rsplit_once(')')?.1.split_whitespace().map(str::to_owned).collect())
}

pub fn cpu_ms(pids: &[u32]) -> f64 {
    let ticks: u64 = pids
        .iter()
        .filter_map(|p| stat(*p))
        .map(|f| f[11].parse::<u64>().unwrap_or(0) + f[12].parse::<u64>().unwrap_or(0))
        .sum();
    ticks as f64 * 10.
}

pub fn pss_mb(pids: &[u32]) -> f64 {
    let kb: u64 = pids
        .iter()
        .filter_map(|p| std::fs::read_to_string(format!("/proc/{p}/smaps_rollup")).ok())
        .filter_map(|s| s.lines().find(|l| l.starts_with("Pss:"))?.split_whitespace().nth(1)?.parse::<u64>().ok())
        .sum();
    (kb as f64 / 1024.).round()
}

/// Percent of a core per process name over the process' last `ms`, from a start noted by `mark`.
pub fn by_name(pids: &[u32], ms: f64) -> Value {
    let mut out = BTreeMap::<String, f64>::new();
    MARK.with_borrow(|mark| {
        for p in pids {
            let name = std::fs::read_to_string(format!("/proc/{p}/comm")).unwrap_or_default().trim().to_owned();
            *out.entry(name).or_default() += (cpu_ms(&[*p]) - mark.get(p).copied().unwrap_or(0.)) / ms * 100.;
        }
    });
    json!(out.into_iter().map(|(k, v)| (k, v.round())).collect::<BTreeMap<_, _>>())
}
pub fn mark(pids: &[u32]) {
    MARK.with_borrow_mut(|m| m.extend(pids.iter().map(|p| (*p, cpu_ms(&[*p])))));
}
thread_local!(static MARK: RefCell<BTreeMap<u32, f64>> = const { RefCell::new(BTreeMap::new()) });
