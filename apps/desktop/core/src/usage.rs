//! Usage (design 10) as the pages draw it: the host's `usage` message with the rules applied, the same picture
//! ios/Core/Sources/UsageView.swift and android make of it (fixtures/bridge/shell/app.world.usage.json). Made
//! anew each time, so a window that has reset since claims no figure.
use serde_json::{Map, Value, json};

use crate::Ms;
use crate::bridge::unix_ms;

const MIN: i64 = 60_000;
const STALE: i64 = 15 * MIN;
const OLD: i64 = 120 * MIN;
const LEVELS: [&str; 5] = ["unknown", "ok", "warn", "critical", "full"];

fn level(percent: Option<i64>) -> &'static str {
    match percent {
        None => "unknown",
        Some(100..) => "full",
        Some(90..) => "critical",
        Some(75..) => "warn",
        _ => "ok",
    }
}

fn date(v: &Value) -> Option<i64> {
    unix_ms(v.as_str()?)
}

/// Local clock times: "17:30" today, "Fri 09:00" another day.
struct Clocks<'a> {
    now: i64,
    offset: &'a dyn Fn(Ms) -> i64,
}

impl Clocks<'_> {
    /// Days since 1970 and the minute of the day.
    fn local(&self, at: i64) -> (i64, i64) {
        let mins = (at + (self.offset)(at.max(0) as Ms) * 1000).div_euclid(MIN);
        (mins.div_euclid(1440), mins.rem_euclid(1440))
    }

    fn both(&self, at: i64) -> (String, String) {
        let (day, m) = self.local(at);
        let time = format!("{:02}:{:02}", m / 60, m % 60);
        if day == self.local(self.now).0 {
            return (time.clone(), time);
        }
        let name = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][day.rem_euclid(7) as usize];
        (format!("{name} {time}"), name.into())
    }

    fn long(&self, at: i64) -> String {
        self.both(at).0
    }
}

/// The picture of `body`, which came at `received`, at `now`. A time of the host's (`asOf`, `retryAt`) is moved by
/// how far its clock was from this one when the body came; resets and `usableAt` are the provider's own.
/// `offset` is the local time's distance from UTC in seconds, at a time.
pub(crate) fn view(body: &Map<String, Value>, host: Option<&str>, received: Ms, now: Ms, offset: &dyn Fn(Ms) -> i64) -> Value {
    let now = now as i64;
    let skew = body.get("at").and_then(date).map_or(0, |at| received as i64 - at);
    let hosts = |v: &Value| date(v).map(|d| d + skew);
    let c = Clocks { now, offset };
    let accounts = body.get("accounts").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let newest = accounts.iter().flat_map(windows).filter_map(|w| hosts(&w["asOf"])).max();
    let age = match newest.map(|n| now - n) {
        None => "none",
        Some(p) if p > OLD => "old",
        Some(p) if p > STALE => "aging",
        Some(_) => "fresh",
    };
    json!({
        "readAt": newest.map(|n| c.long(n)), "age": age, "host": host, "total": accounts.len(),
        "accounts": accounts.iter().map(|a| account(a, &c, &hosts, host.unwrap_or("the host"))).collect::<Vec<_>>(),
        "problems": body.get("problems").cloned().unwrap_or_else(|| json!([])),
    })
}

fn windows(a: &Value) -> impl Iterator<Item = &Value> {
    a["windows"].as_array().into_iter().flatten()
}

fn window(w: &Value, c: &Clocks, hosts: &dyn Fn(&Value) -> Option<i64>) -> Value {
    let id = w["id"].as_str().unwrap_or_default();
    let main = matches!(id, "5h" | "7d");
    let resets = date(&w["resetsAt"]);
    let rolled = resets.is_some_and(|r| r <= c.now);
    let percent = w["usedPercent"].as_f64().filter(|_| !rolled).map(|p| p.floor() as i64);
    let pace = match (percent, resets, w["windowMins"].as_i64()) {
        (Some(p), Some(resets), Some(mins)) if mins >= 1440 => {
            let at = (1. - (resets - c.now) as f64 / (mins * MIN) as f64).clamp(0., 1.);
            let at = (at * 100.).round() / 100.;
            Some(json!({"at": at, "ahead": p as f64 > at * 100. + 10.}))
        }
        _ => None,
    };
    let reset = resets.map(|r| c.both(r));
    let (open, over) = if rolled { (None, reset) } else { (reset, None) };
    json!({
        "id": id, "code": if main { id } else { w["label"].as_str().unwrap_or(id) }, "scoped": !main,
        "percent": percent, "level": level(percent),
        "reset": open.as_ref().map(|r| &r.0), "resetShort": open.as_ref().map(|r| &r.1), "rolled": over.map(|r| r.0),
        "stale": hosts(&w["asOf"]).is_none_or(|at| c.now - at > STALE), "pace": pace,
    })
}

fn account(a: &Value, c: &Clocks, hosts: &dyn Fn(&Value) -> Option<i64>, host: &str) -> Value {
    let windows: Vec<Value> = windows(a).map(|w| window(w, c, hosts)).collect();
    let usable_at = date(&a["usableAt"]);
    let usable = usable_at.map(|u| c.long(u));
    let state = match a["state"].as_str() {
        Some("blocked") if usable_at.is_some_and(|u| u <= c.now) => "blockEnded",
        Some(s @ ("ok" | "blocked" | "blockEnded" | "relogin")) => s,
        _ => "unknown",
    };
    let blocked = state == "blocked";
    let by = a["blockedBy"].as_str().filter(|b| ["credits", "workspace", "limit"].contains(b));

    let mut notes = vec![];
    let note = |kind: &str, level: &str, detail: u8, text: String| json!({"kind": kind, "level": level, "detail": detail, "text": text});
    match state {
        "blocked" => {
            let what = match by {
                Some("credits") => "Out of credits",
                Some("workspace") => "Blocked by the workspace",
                Some(_) => "At the limit",
                None => "Blocked",
            };
            let text = usable.as_ref().map_or(what.into(), |u| format!("{what} · usable {u}"));
            notes.push(note("state", "full", 1, text));
        }
        "blockEnded" => {
            notes.push(note("state", "ok", 1, format!("Usable again from {} · not read since", usable.as_deref().unwrap_or_default())))
        }
        "relogin" => notes.push(note("state", "warn", 1, format!("Needs login on {host}"))),
        "unknown" => notes.push(note("state", "unknown", 1, "Not read yet".into())),
        _ => {}
    }
    for w in &windows {
        let (level, code) = (w["level"].as_str().unwrap_or_default(), w["code"].as_str().unwrap_or_default());
        if let Some(reset) = w["reset"].as_str().filter(|_| matches!(level, "warn" | "critical" | "full") && !(blocked && level == "full"))
        {
            let kind = if w["scoped"] == true { "reset-scoped" } else { "reset" };
            let mut n = note(kind, level, 1, format!("{code} resets {reset}"));
            n["only"] = 1.into();
            notes.push(n);
        }
        if w["pace"]["ahead"] == true {
            notes.push(note("pace", "ok", 3, format!("{code} ahead of pace")));
        }
    }
    let credits = a["credits"].as_object();
    if a["credits"]["unlimited"] == true {
        notes.push(note("credits", "ok", 3, "Unlimited credits".into()));
    } else if let Some(balance) = a["credits"]["balance"].as_str() {
        notes.push(note("credits", "ok", 3, format!("{balance} credits")));
    }

    let mut tight = windows.first();
    let mut most = -1;
    for w in &windows {
        if let Some(p) = w["percent"].as_i64().filter(|p| *p > most) {
            (tight, most) = (Some(w), p);
        }
    }
    let rank = |w: &Value| LEVELS.iter().position(|l| w["level"] == *l).unwrap_or(0);
    let worst = windows.iter().map(rank).fold(1, usize::max);
    let word = |name: &str| a[name].as_str().unwrap_or_default().to_owned();
    let (running, is_default) = (a["running"].as_i64().unwrap_or(0), a["isDefault"] == true);
    let failing = a["failing"].as_object().map(|_| {
        let f = &a["failing"];
        json!({"kind": f["kind"].as_str().unwrap_or_default(), "retryAt": hosts(&f["retryAt"]).map(|r| c.long(r))})
    });
    let credits = credits.map(|_| {
        let k = &a["credits"];
        json!({
            "unlimited": k["unlimited"].as_bool(), "balance": k["balance"].as_str(),
            "usedPercent": k["usedPercent"].as_f64().map(|p| p.floor() as i64), "resetsAt": date(&k["resetsAt"]).map(|r| c.long(r)),
        })
    });
    json!({
        "id": word("id"), "provider": word("provider"), "label": word("label"), "plan": word("plan"),
        "running": running, "isDefault": is_default, "inUse": running > 0 || is_default,
        "state": state, "usableAt": usable, "blockedBy": by, "level": if blocked { "full" } else { LEVELS[worst] },
        "tight": tight, "windows": windows, "credits": credits, "failing": failing, "notes": notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;

    fn at(s: &str) -> Ms {
        unix_ms(s).unwrap() as Ms
    }

    fn body(name: &str) -> Map<String, Value> {
        fixtures::json(&format!("protocol/valid/{name}.json")).as_object().unwrap().clone()
    }

    #[test]
    fn the_view_is_the_one_the_pages_draw() {
        let v = view(&body("host.usage"), Some("desktop"), at("2026-12-12T13:01:30Z"), at("2026-12-12T13:02:00Z"), &|_| 0);
        assert_eq!(v, fixtures::json("bridge/shell/app.world.usage.json")["usage"]);
    }

    #[test]
    fn what_has_passed_since_is_not_claimed() {
        let v = view(&body("host.usage"), Some("desktop"), at("2026-12-12T13:01:30Z"), at("2026-12-12T15:45:00Z"), &|_| 0);
        assert_eq!((&v["age"], &v["accounts"][2]["state"]), (&json!("old"), &json!("blockEnded")));
        let first = &v["accounts"][1]["windows"][0];
        assert_eq!((&first["percent"], &first["rolled"]), (&Value::Null, &json!("14:10")));
    }

    #[test]
    fn a_host_clock_that_is_off_a_zone_and_an_empty_message() {
        let late = view(&body("host.usage"), None, at("2026-12-12T14:01:30Z"), at("2026-12-12T14:02:00Z"), &|_| 0);
        assert_eq!((&late["age"], &late["readAt"]), (&json!("fresh"), &json!("14:01")));
        let east = view(&body("host.usage"), None, at("2026-12-12T13:01:30Z"), at("2026-12-12T13:02:00Z"), &|_| 3600);
        assert_eq!(east["readAt"], "14:01");
        let none = view(&body("host.usage.empty"), None, at("2026-12-12T13:01:30Z"), at("2026-12-12T13:02:00Z"), &|_| 0);
        assert_eq!((&none["age"], &none["accounts"]), (&json!("none"), &json!([])));
    }
}
