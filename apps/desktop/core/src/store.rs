//! What the host sends to follow, kept for the pages (design 11, section 4), after Subs3.kt and Subs3.swift.
//!
//! - One subscription per what: a second page on the same session shares it, and gets what is held first.
//! - The last page gone: the subscription ends 30 s later; a page back before that gets it at once.
//! - A patch that does not follow, 200 patches, or patches longer than their snapshot: the whole again.
//! - The link gone: what is held stays, and the next hello names it with its epoch and rev, so the host
//!   sends only what changed.
use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::bridge::SubMessage;
use crate::wire::Control;
use crate::{Ms, PageId};

/// The what of the workspace, as every page that follows it spells it.
pub const WORKSPACE: &str = r#"{"kind":"workspace"}"#;

const MAX_PATCHES: usize = 200;
/// The host takes 8 sessions a link.
const MAX_HELD: usize = 6;
const RELEASE: Ms = 30_000;
/// The first number the store uses; the host's own are below.
const FIRST: u64 = 16;

struct Held {
    sub: u64,
    epoch: Option<Value>,
    rev: Option<u64>,
    snap: Option<SubMessage>,
    patches: Vec<SubMessage>,
    patch_bytes: usize,
    /// The whole has been asked for and has not come.
    asked: bool,
    pages: Vec<PageId>,
    idle_since: Ms,
}

/// What to send the host, and what to tell which page.
#[derive(Default)]
pub struct Done {
    pub send: Vec<(Map<String, Value>, String)>,
    pub tell: Vec<(PageId, SubMessage)>,
}

#[derive(Default)]
pub struct Store {
    held: BTreeMap<String, Held>,
    count: u64,
}

fn header(t: &str, sub: u64) -> Map<String, Value> {
    Map::from_iter([("t".into(), t.into()), ("sub".into(), sub.into())])
}

impl Store {
    pub fn follow(&mut self, now: Ms, what: &str, page: PageId) -> Done {
        let mut done = Done::default();
        if !self.held.contains_key(what) {
            while self.held.len() >= MAX_HELD
                && let Some(old) =
                    self.held.iter().filter(|(_, h)| h.pages.is_empty()).min_by_key(|(_, h)| h.idle_since).map(|(w, _)| w.clone())
            {
                self.end(&old, &mut done);
            }
            let sub = FIRST + self.count;
            self.count += 1;
            done.send.push((header("sub", sub), what.into()));
            let new = Held {
                sub,
                epoch: None,
                rev: None,
                snap: None,
                patches: vec![],
                patch_bytes: 0,
                asked: true,
                pages: vec![],
                idle_since: now,
            };
            self.held.insert(what.into(), new);
        }
        let h = self.held.get_mut(what).expect("held above");
        if !h.pages.contains(&page) {
            h.pages.push(page);
        }
        if !h.asked {
            done.tell.extend(h.snap.iter().chain(&h.patches).map(|m| (page, m.clone())));
        }
        done
    }

    pub fn leave(&mut self, now: Ms, page: PageId) {
        for h in self.held.values_mut().filter(|h| h.pages.contains(&page)) {
            h.pages.retain(|p| *p != page);
            if h.pages.is_empty() {
                h.idle_since = now;
            }
        }
    }

    fn end(&mut self, what: &str, done: &mut Done) {
        if let Some(h) = self.held.remove(what) {
            done.send.push((header("unsub", h.sub), String::new()));
        }
    }

    /// Ends what nobody has followed for a while. Returns when to look again.
    pub fn tick(&mut self, now: Ms) -> (Done, Option<Ms>) {
        let mut done = Done::default();
        let due: Vec<String> =
            self.held.iter().filter(|(_, h)| h.pages.is_empty() && now >= h.idle_since + RELEASE).map(|(w, _)| w.clone()).collect();
        due.iter().for_each(|w| self.end(w, &mut done));
        (done, self.held.values().filter(|h| h.pages.is_empty()).map(|h| h.idle_since + RELEASE).min())
    }

    /// The `subs` of a hello. What no page follows is let go first.
    pub fn hello(&mut self) -> Vec<Value> {
        self.held.retain(|_, h| !h.pages.is_empty());
        let mut subs: Vec<(u64, Value)> = self
            .held
            .iter()
            .map(|(what, h)| {
                let mut o = json!({"sub": h.sub, "what": serde_json::from_str::<Value>(what).unwrap_or_default()});
                if let (false, Some(epoch), Some(rev)) = (h.asked, &h.epoch, h.rev) {
                    o["epoch"] = epoch.clone();
                    o["rev"] = rev.into();
                }
                (h.sub, o)
            })
            .collect();
        subs.sort_by_key(|(n, _)| *n);
        subs.into_iter().map(|(_, o)| o).collect()
    }

    /// The terminal that the workspace has on a line (the Chief of Staff's own, while it runs). It is looked for only
    /// when someone asks, and only where the line or the one found so far is named.
    pub fn terminal_on(&self, line: &str) -> Option<String> {
        let h = self.held.get(WORKSPACE)?;
        let quoted = |s: &str| Value::from(s).to_string();
        let mut found: Option<String> = None;
        for m in h.snap.iter().chain(&h.patches) {
            let names = |s: &str| m.body.contains(&quoted(s));
            if !names(line) && !found.as_deref().is_some_and(names) {
                continue;
            }
            let Ok(body) = serde_json::from_str::<Value>(&m.body) else { continue };
            let gone = |addr: &str| body["removed"].as_array().is_some_and(|all| all.iter().any(|a| a == addr));
            found = found.filter(|addr| !gone(addr));
            for t in body["terms"].as_array().into_iter().flatten() {
                let Some(addr) = t["addr"].as_str() else { continue };
                if t["lineId"] == line {
                    found = Some(addr.to_owned());
                } else if found.as_deref() == Some(addr) {
                    found = None;
                }
            }
        }
        found
    }

    /// Another host: nothing held is its.
    pub fn clear(&mut self) {
        self.held.clear();
    }

    /// A `sub.*` message.
    pub fn take(&mut self, m: Control) -> Done {
        let mut done = Done::default();
        let Some((what, h)) = m.num("sub").and_then(|n| self.held.iter_mut().find(|(_, h)| h.sub == n)) else {
            return done;
        };
        let (epoch, rev, body) = (m.header.get("epoch").cloned(), m.num("rev"), m.text());
        let ended = m.t() == "sub.end";
        let whole = (header("sub", h.sub), what.clone());
        let patch = m.t() == "sub.patch";
        if patch {
            if h.asked {
                return done;
            }
            if h.snap.is_none() || epoch != h.epoch || rev != h.rev.map(|r| r + 1) {
                h.asked = true;
                done.send.push(whole);
                return done;
            }
        }
        let mut head = m.header;
        head.remove("sub");
        let said = SubMessage { head, body };
        done.tell.extend(h.pages.iter().map(|p| (*p, said.clone())));
        if ended {
            let what = what.clone();
            self.held.remove(&what);
            return done;
        }
        h.rev = rev;
        if !patch {
            (h.asked, h.epoch, h.snap, h.patch_bytes) = (false, epoch, Some(said), 0);
            h.patches.clear();
            return done;
        }
        h.patch_bytes += said.body.len();
        h.patches.push(said);
        if h.patches.len() > MAX_PATCHES || h.patch_bytes > h.snap.as_ref().map_or(0, |s| s.body.len()) {
            h.asked = true;
            done.send.push(whole);
        }
        done
    }
}
