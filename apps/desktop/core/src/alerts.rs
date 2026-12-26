//! What the host says needs the reader (its alert set, design 11 §6), as notifications, and what can be answered.
//! The rules are android's (notify/AlertGate.kt, AlertNotes.kt); done agents are one notification each, since a
//! desktop has room for them.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::Ms;
use crate::prefs::Prefs;

/// A hand on its way to a button does not see that the question changed under it.
const SEEN: Ms = 700;

/// A notification. The same `id` again takes the place of the one before.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub body: String,
    /// The agent to open.
    pub addr: Option<String>,
    /// The request that Allow and Deny from it answer ([`crate::Core::decide`]).
    pub decide: Option<String>,
    /// It waits for the reader, rather than telling that something is over.
    pub waits: bool,
}

/// What the gate looks at besides the alert.
pub(crate) struct Around<'a> {
    pub prefs: &'a Prefs,
    /// The agent in the middle with the window in front.
    pub looking: Option<&'a str>,
    pub in_call: bool,
    pub now: Ms,
    /// Local time, in minutes since midnight.
    pub minute: u32,
}

#[derive(Default)]
pub(crate) struct Alerts {
    /// By id, as the host last said. None until it has said anything.
    last: Option<BTreeMap<String, Value>>,
    /// The requests answered from here: a second press is no answer to the next question.
    answered: BTreeSet<String>,
    /// When each request that waits was first heard of.
    since: BTreeMap<String, Ms>,
}

/// What a new set leads to.
#[derive(Default, Debug, PartialEq)]
pub(crate) struct Changes {
    pub show: Vec<Note>,
    pub gone: Vec<String>,
    /// Agents whose turn ended: address and name.
    pub finished: Vec<(String, String)>,
}

fn quiet_at(minute: u32) -> bool {
    !(7 * 60..23 * 60).contains(&minute)
}

fn text<'a>(a: &'a Value, name: &str) -> Option<&'a str> {
    a[name].as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn waits(a: &Value) -> bool {
    matches!(a["kind"].as_str(), Some("permission" | "question" | "error"))
}

/// The one an agent's (or a machine's) notification goes by.
fn tag(a: &Value) -> Option<String> {
    let of = match a["kind"].as_str()? {
        "machine-down" => return Some(format!("machine:{}", text(a, "machine")?)),
        "done" => "done",
        "permission" | "question" | "error" => "agent",
        _ => return None,
    };
    Some(format!("{of}:{}", text(a, "addr")?))
}

/// The request Allow and Deny would answer.
fn request(a: &Value) -> Option<&str> {
    let can = a["kind"] == "permission" && a["request"]["decidable"] == true;
    let offered = a["actions"].as_array().is_some_and(|l| l.iter().any(|x| x == "approve"));
    a["request"]["id"].as_str().filter(|_| can && offered)
}

fn allows(a: &Value, g: &Around) -> bool {
    let kind = match a["kind"].as_str() {
        Some("machine-down") => "machineDown",
        Some(k) => k,
        None => return false,
    };
    let p = g.prefs;
    let muted = p.own("muteUntil").as_u64().is_some_and(|until| until > g.now);
    if !p.on("notify") || muted || !p.on(kind) {
        return false;
    }
    let addr = text(a, "addr");
    if addr.is_some() && ((!a["parent"].is_null() && !p.on("workers")) || (addr == g.looking && !p.on("onScreen"))) {
        return false;
    }
    let needs = matches!(kind, "permission" | "question");
    !(g.in_call && p.on("inCall") || p.on("quiet") && quiet_at(g.minute) && !(needs && p.on("quietNeeds")))
}

fn note(a: &Value, answers: bool) -> Option<Note> {
    let name = text(a, "name").or(text(a, "addr")).unwrap_or("An agent");
    let summary = text(&a["request"], "summary");
    let (title, body) = match a["kind"].as_str()? {
        "permission" => (
            match a["request"]["kind"].as_str() {
                Some("plan") => format!("{name} has a plan for you"),
                Some("trust") => format!("{name} asks to trust a folder"),
                _ => format!("{name} needs permission"),
            },
            summary.unwrap_or("Waiting for you"),
        ),
        "question" => (format!("{name} asks"), summary.unwrap_or("Waiting for you")),
        "error" => (format!("{name} stopped"), text(a, "message").unwrap_or("Stopped on an error")),
        "done" => (format!("{name} is done"), text(a, "last").unwrap_or("Finished its turn")),
        _ => (format!("{} is unreachable", text(a, "machine")?), text(a, "why").unwrap_or("Its agents are out of reach until it is back")),
    };
    Some(Note {
        id: tag(a)?,
        title,
        body: body.to_owned(),
        addr: text(a, "addr").map(str::to_owned),
        decide: request(a).filter(|_| answers).map(str::to_owned),
        waits: waits(a),
    })
}

impl Alerts {
    pub fn next(&mut self, set: &Map<String, Value>, g: &Around) -> Changes {
        let list = set.get("alerts").and_then(Value::as_array).cloned().unwrap_or_default();
        let now: BTreeMap<String, Value> =
            list.into_iter().filter(|a| tag(a).is_some()).filter_map(|a| Some((a["id"].as_str()?.to_owned(), a))).collect();
        let mut c = Changes::default();
        // What already stood at the start is in the list; it is not news.
        if let Some(before) = &self.last {
            let still: BTreeSet<String> = now.values().filter_map(tag).collect();
            let gone: BTreeSet<String> = before.values().filter_map(tag).filter(|t| !still.contains(t)).collect();
            c.gone.extend(gone);
            for (id, a) in &now {
                let old = before.get(id);
                if old.is_none() && a["kind"] == "done" {
                    let addr = text(a, "addr").unwrap_or_default();
                    c.finished.push((addr.into(), text(a, "name").unwrap_or(addr).into()));
                }
                // The same request can come to say more; its time alone is no change.
                let answers = g.prefs.on("actions");
                let same = old.is_some_and(|o| !waits(a) || note(o, answers) == note(a, answers));
                if same {
                    continue;
                }
                if allows(a, g) {
                    c.show.extend(note(a, answers));
                } else if old.is_none() {
                    c.gone.extend(tag(a));
                }
            }
        }
        let mut before = std::mem::take(&mut self.since);
        let asked = now.values().filter_map(request);
        self.since = asked.map(|r| (r.to_owned(), before.remove(r).unwrap_or(g.now))).collect();
        self.last = Some(now);
        c
    }

    /// The request an agent waits on that can be answered with yes or no.
    pub fn decidable(&self, addr: &str) -> Option<&str> {
        let mine = self.last.iter().flat_map(|l| l.values()).filter(|a| a["addr"] == addr);
        mine.filter_map(request).find(|r| !self.answered.contains(*r))
    }

    /// Whether it has stood long enough for the reader to have seen that it is this one they answer.
    pub fn seen(&self, request: &str, now: Ms) -> bool {
        self.since.get(request).is_some_and(|at| now >= at + SEEN)
    }

    /// `yes` when an answer is on its way, and not when it turned out that it was not given.
    pub fn answered(&mut self, request: &str, yes: bool) {
        if yes {
            self.answered.insert(request.to_owned());
        } else {
            self.answered.remove(request);
        }
    }

    /// How many wait for the reader.
    pub fn waiting(&self) -> usize {
        self.last.iter().flat_map(|l| l.values()).filter(|a| waits(a)).count()
    }

    /// Another host: its set starts anew. Returns what is shown of the old one.
    pub fn clear(&mut self) -> Vec<String> {
        self.last.take().into_iter().flat_map(|l| l.into_values()).filter_map(|a| tag(&a)).collect()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn around(prefs: &Prefs) -> Around<'_> {
        Around { prefs, looking: None, in_call: false, now: 1_000, minute: 12 * 60 }
    }

    fn set() -> Map<String, Value> {
        crate::fixtures::json("protocol3/valid/host.sub.snap.alerts.json")["body"].as_object().unwrap().clone()
    }

    fn after_start(g: &Around) -> (Alerts, Changes) {
        let mut a = Alerts::default();
        assert_eq!(a.next(&Map::new(), g), Changes::default());
        let c = a.next(&set(), g);
        (a, c)
    }

    #[test]
    fn what_is_new_is_shown_and_what_went_is_taken_away() {
        let p = Prefs::default();
        let g = around(&p);
        let (mut a, c) = after_start(&g);
        let shown: Vec<_> = c.show.iter().map(|n| (n.id.as_str(), n.title.as_str(), n.decide.is_some())).collect();
        // The done one is a worker's: its parent reports for it.
        assert_eq!(
            shown,
            [
                ("agent:t4", "build stopped", false),
                ("machine:mac", "mac is unreachable", false),
                ("agent:t2", "tests needs permission", false),
                ("agent:t7", "parser fix needs permission", true),
                ("agent:mac/t3", "design asks", false),
            ]
        );
        assert_eq!(c.finished, [("t9".to_owned(), "docs".to_owned())]);
        assert_eq!((a.decidable("t7"), a.decidable("t2"), a.waiting()), (Some("toolu_5"), None, 4));
        assert_eq!(a.next(&set(), &g), Changes::default());
        let c = a.next(&Map::new(), &g);
        assert_eq!((c.show.len(), c.gone.len()), (0, 6));
        assert_eq!(a.decidable("t7"), None);
    }

    #[test]
    fn the_first_set_is_no_news() {
        let p = Prefs::default();
        let mut a = Alerts::default();
        assert_eq!(a.next(&set(), &around(&p)), Changes::default());
        assert_eq!(a.decidable("t7"), Some("toolu_5"));
        assert_eq!(a.clear().len(), 6);
        assert_eq!(a.next(&set(), &around(&p)), Changes::default());
    }

    #[test]
    fn the_settings_hold_back() {
        let t = crate::theme::Tables::default();
        let shown = |change: &[(&str, bool)], f: fn(&mut Around)| {
            let mut p = Prefs::default();
            for (name, on) in change {
                assert!(p.set(name, Some((*on).into()), &t));
            }
            let mut g = around(&p);
            f(&mut g);
            after_start(&g).1.show.into_iter().map(|n| n.id).collect::<Vec<_>>()
        };
        assert_eq!(shown(&[], |_| {}).len(), 5);
        assert_eq!(shown(&[("notify", false)], |_| {}), [""; 0]);
        assert_eq!(shown(&[], |g| g.in_call = true), [""; 0]);
        assert_eq!(shown(&[("inCall", false)], |g| g.in_call = true).len(), 5);
        assert_eq!(shown(&[("workers", true)], |_| {}).len(), 6);
        assert_eq!(shown(&[("permission", false), ("machineDown", false)], |_| {}), ["agent:t4", "agent:mac/t3"]);
        assert_eq!(shown(&[], |g| g.looking = Some("t7")).len(), 4);
        assert_eq!(shown(&[("onScreen", true)], |g| g.looking = Some("t7")).len(), 5);
        let night = |g: &mut Around| g.minute = 2 * 60;
        assert_eq!(shown(&[("quiet", true)], night), ["agent:t2", "agent:t7", "agent:mac/t3"]);
        assert_eq!(shown(&[("quiet", true), ("quietNeeds", false)], night), [""; 0]);
        assert_eq!(shown(&[("quiet", true)], |_| {}).len(), 5);
    }

    #[test]
    fn a_request_that_says_more_is_drawn_again() {
        let p = Prefs::default();
        let g = around(&p);
        let one = |summary: &str, at: &str| {
            let r = json!({"id": "x", "kind": "permission", "summary": summary, "decidable": true});
            json!({"alerts": [{"id": "p", "kind": "permission", "at": at, "addr": "t1", "name": "a", "request": r, "actions": ["approve", "deny"]}]})
        };
        let mut a = Alerts::default();
        a.next(&Map::new(), &g);
        assert_eq!(a.next(one("Bash", "1").as_object().unwrap(), &g).show.len(), 1);
        assert_eq!(a.next(one("Bash", "2").as_object().unwrap(), &g).show.len(), 0);
        assert_eq!(a.next(one("Bash: npm test", "2").as_object().unwrap(), &g).show[0].body, "Bash: npm test");
    }
}
