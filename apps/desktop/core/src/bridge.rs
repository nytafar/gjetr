//! The words between the shell and its pages (fixtures/bridge): what a page said, and what goes to it.
//! The pages' ends are apps/ui/src/shell/bridge.ts and apps/ui/src/native/bridge.ts.
use serde_json::{Map, Value, json};

use crate::Ms;

/// What a page said, read.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Said {
    Ready,
    Resync,
    Request {
        id: String,
        body: Map<String, Value>,
    },
    /// Anything the shell itself answers, and the id when the page waits for one.
    Ask(Ask),
    Unknown {
        id: Option<String>,
    },
}

/// What a page asks of the shell.
#[derive(Debug, Clone, PartialEq)]
pub enum Ask {
    /// Something in the panels: `term:t7`, `line:cos`.
    Open(String),
    /// A line to call.
    Call(String),
    /// A setting; `None` clears it.
    Set {
        name: String,
        value: Option<Value>,
    },
    /// `settings`, `back`, `usage`, `pair`, …
    Go(String),
    Pin,
    /// A button of the call's strip: `open`, `mute`, `hold`, `hangUp`. The core sees to it itself.
    Voice(String),
    /// How deep the settings page is, for the back key.
    Depth(u32),
    /// The session page's "open in terminal".
    Terminal,
    /// The session page's image viewer opened or closed.
    Viewer(bool),
    /// A speech service's request, made from this device (design 12). The answer is due under `id` ([`crate::Core::reply`]).
    Http {
        id: String,
        body: Value,
    },
    /// Shows a Markdown file the session names.
    Markdown {
        session: String,
        reference: String,
    },
}

pub(crate) fn read(text: &str) -> Option<Said> {
    let mut o: Map<String, Value> = serde_json::from_str(text).ok()?;
    if o.get("v")?.as_u64()? != 1 {
        return None;
    }
    let text = |name: &str| o.get(name).and_then(Value::as_str).map(str::to_owned);
    Some(match text("t")?.as_str() {
        "ready" => Said::Ready,
        "resync" => Said::Resync,
        "req" => {
            let id = text("id")?;
            match o.remove("body") {
                Some(Value::Object(body)) => Said::Request { id, body },
                _ => Said::Unknown { id: Some(id) },
            }
        }
        "http" => {
            let id = text("id")?;
            Said::Ask(Ask::Http { id, body: o.remove("body").unwrap_or_default() })
        }
        "markdown" => Said::Ask(Ask::Markdown { session: text("sessionKey")?, reference: text("reference")? }),
        "open" => Said::Ask(Ask::Open(text("key")?)),
        "call" => Said::Ask(Ask::Call(text("lineId")?)),
        "set" => {
            let value = Some(o.get("value")?.clone()).filter(|v| !v.is_null());
            Said::Ask(Ask::Set { name: text("name")?, value })
        }
        "go" => Said::Ask(Ask::Go(text("to")?)),
        "pin" => Said::Ask(Ask::Pin),
        "voice" => Said::Ask(Ask::Voice(text("act")?)),
        "depth" => Said::Ask(Ask::Depth(o.get("depth")?.as_i64()?.max(0) as u32)),
        "terminal" => Said::Ask(Ask::Terminal),
        "overlay" => Said::Ask(Ask::Viewer(o.get("open") == Some(&Value::Bool(true)))),
        _ => Said::Unknown { id: text("id") },
    })
}

/// A subscription message as the host sent it, kept as text and never opened here.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SubMessage {
    /// The header without `sub`, which is the link's own number.
    pub head: Map<String, Value>,
    pub body: String,
}

fn or_null(body: &str) -> &str {
    if body.trim().is_empty() { "null" } else { body }
}

pub(crate) fn sub(m: &SubMessage) -> String {
    let head = Value::Object(m.head.clone()).to_string();
    format!(r#"{{"v":1,"t":"sub","m":{},"body":{}}}}}"#, head.strip_suffix('}').unwrap_or(&head), or_null(&m.body))
}

/// The host's answer to a page's request: its body, or why there is none.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub code: Option<String>,
    pub body: String,
}

impl Answer {
    pub fn refused(code: &str, message: &str) -> Answer {
        Answer { code: Some(code.into()), body: json!({ "message": message }).to_string() }
    }
}

pub(crate) fn reply(id: &str, a: &Answer) -> String {
    let Some(code) = &a.code else {
        return format!(r#"{{"v":1,"t":"reply","id":{},"ok":true,"body":{}}}"#, json!(id), or_null(&a.body));
    };
    let body: Value = serde_json::from_str(&a.body).unwrap_or_default();
    let message = body["message"].as_str().unwrap_or(code);
    json!({"v": 1, "t": "reply", "id": id, "ok": false, "code": code, "message": message}).to_string()
}

pub(crate) fn opening() -> String {
    json!({"v": 1, "t": "state", "phase": "opening"}).to_string()
}

/// The terminal's facts the session itself does not hold.
pub(crate) fn term(info: &Map<String, Value>, link: bool) -> String {
    let mut o = json!({"v": 1, "t": "term", "attention": info.get("attention"), "link": link});
    if let Some(name) = info.get("name").filter(|n| n.is_string()) {
        o["name"] = name.clone();
    }
    o.to_string()
}

/// The keyboard's focus goes into a panel: its `list`, or the agents' search (`find`).
pub fn focus(what: &str) -> String {
    json!({"v": 1, "t": "focus", "what": what}).to_string()
}

/// The Markdown file the session page asked for is closed: it goes back to where the reader was.
pub fn markdown_closed() -> String {
    json!({"v": 1, "t": "markdown.closed"}).to_string()
}

pub fn back() -> String {
    json!({"v": 1, "t": "back"}).to_string()
}

/// The agent before (-1) or after (1) the one in the middle, in the panel's order.
pub fn step(by: i32, waiting: bool) -> String {
    json!({"v": 1, "t": "step", "by": by, "waiting": waiting}).to_string()
}

/// What a panel offers on its pin, and the call when it is the panel's to show.
pub(crate) fn panel(pin: Option<&str>, voice: Value) -> String {
    json!({"v": 1, "t": "panel", "pin": pin, "voice": voice}).to_string()
}

/// Another agent's turn ended (read aloud, when every agent is).
pub(crate) fn finished(addr: &str, name: &str) -> String {
    json!({"v": 1, "t": "finished", "addr": addr, "name": name}).to_string()
}

/// What the panels list before they have followed the workspace themselves: the host's lines.
pub(crate) fn world(link: &str, host: Option<&str>, current: Option<&str>, lines: &[Value], usage: Option<Value>, now: Ms) -> String {
    let rows: Vec<Value> = lines.iter().map(|l| row(l, host)).collect();
    let (mut cos, agents): (Vec<_>, Vec<_>) = rows.into_iter().partition(|r| r["agent"] == "cos");
    cos.sort_by_key(|r| r["pinned"] != true);
    let mut o = json!({
        "v": 1, "t": "world", "now": now, "link": link, "current": current,
        "machines": [], "spaces": [], "shells": [], "cos": cos, "agents": agents,
    });
    if let Some(h) = host {
        o["host"] = h.into();
    }
    if let Some(u) = usage {
        o["usage"] = u;
    }
    o.to_string()
}

fn row(l: &Value, host: Option<&str>) -> Value {
    let text = |name: &str| l[name].as_str().filter(|s| !s.trim().is_empty());
    let id = l["id"].as_str().unwrap_or_default();
    let cos = l["kind"] == "cos";
    let activity = match (l["state"].as_str(), l["activity"].as_str()) {
        (Some("offline"), _) => None,
        (_, Some(a)) => Some(a),
        (Some("working"), _) => Some("working"),
        _ => Some("idle"),
    };
    let mut o = json!({
        "key": format!("line:{id}"), "lineId": id,
        "machine": l["machine"].as_str().or(host).unwrap_or_default(),
        "name": l["title"].as_str().unwrap_or(id),
        "state": match activity { Some("waiting") => "blocked", Some(a @ ("working" | "done")) => a, _ => "idle" },
        "pinned": l["pinned"].as_bool().unwrap_or(cos),
    });
    if activity.is_none() {
        o["offline"] = true.into();
    }
    if let Some(at) = l["changedAt"].as_str().and_then(unix_ms) {
        o["at"] = at.into();
    }
    if cos {
        o["agent"] = "cos".into();
        o["note"] = text("subtitle").map_or("CoS".into(), |s| format!("CoS · {}", s.trim())).into();
        return o;
    }
    for (name, value) in [
        ("agent", l["agent"].as_str()),
        ("cwd", l["cwd"].as_str()),
        ("where", l["where"].as_str().or(l["subtitle"].as_str()).filter(|s| !s.trim().is_empty())),
    ] {
        if let Some(v) = value {
            o[name] = v.into();
        }
    }
    o
}

/// `2026-12-12T12:58:03.120Z` (or with an offset) as Unix milliseconds.
pub(crate) fn unix_ms(s: &str) -> Option<i64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let secs = n(11..13)? * 3600 + n(14..16)? * 60 + n(17..19)?;
    let rest = s.get(19..)?;
    let digits = rest.strip_prefix('.').map_or("", |r| &r[..r.find(|c: char| !c.is_ascii_digit()).unwrap_or(r.len())]);
    let ms = format!("{:0<3.3}", digits).parse::<i64>().ok()?;
    let zone = &rest[if digits.is_empty() { 0 } else { digits.len() + 1 }..];
    let offset = match zone.as_bytes() {
        [b'Z' | b'z'] => 0,
        [sign @ (b'+' | b'-'), ..] => {
            let mins = zone.get(1..3)?.parse::<i64>().ok()? * 60 + zone.get(4..6)?.parse::<i64>().ok()?;
            if *sign == b'-' { -mins } else { mins }
        }
        _ => return None,
    };
    // Days since 1970, counting years from March so that the leap day comes last.
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + d - 1 - 719_468;
    Some((days * 86_400 + secs - offset * 60) * 1000 + ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;

    fn is(got: &str, fixture: &str) {
        assert_eq!(serde_json::from_str::<Value>(got).unwrap(), fixtures::json(&format!("bridge/{fixture}.json")), "{fixture}");
    }

    #[test]
    fn every_page_message_reads() {
        for dir in ["bridge", "bridge/shell"] {
            for name in fixtures::names(dir).into_iter().filter(|n| n.starts_with("page.")) {
                let said = read(&fixtures::text(&format!("{dir}/{name}"))).unwrap_or_else(|| panic!("{name}"));
                assert!(!matches!(said, Said::Unknown { .. }) || name.contains("zones"), "{name}: {said:?}");
            }
        }
        let shell = |n: &str| read(&fixtures::text(&format!("bridge/shell/page.{n}.json"))).unwrap();
        assert_eq!(shell("open"), Said::Ask(Ask::Open("term:t7".into())));
        assert_eq!(shell("call"), Said::Ask(Ask::Call("cos".into())));
        assert!(matches!(shell("req.term-mark"), Said::Request { body, .. } if body["t"] == "term.mark"));
        assert_eq!(read(r#"{"v":2,"t":"ready"}"#), None);
        assert_eq!(read("not json"), None);
    }

    #[test]
    fn what_the_shell_says() {
        is(&back(), "shell/app.back");
        is(&focus("find"), "shell/app.focus");
        is(&step(-1, true), "shell/app.step");
        is(&term(json!({"attention": "working", "name": "t7"}).as_object().unwrap(), true), "app.term");
        is(&reply("w9", &Answer { code: None, body: r#"{"ok":true,"outcome":"sent"}"#.into() }), "app.reply.body");
        is(&reply("w5", &Answer::refused("busy", "The agent is working.")), "app.reply.error");
        let end = SubMessage { head: json!({"t": "sub.end", "code": "exited"}).as_object().unwrap().clone(), body: "{}".into() };
        is(&sub(&end), "app.sub.end");
        let empty = sub(&SubMessage { body: String::new(), ..end });
        assert!(serde_json::from_str::<Value>(&empty).unwrap()["m"]["body"].is_null());
    }

    #[test]
    fn the_world_from_the_hosts_lines() {
        let lines = fixtures::json("protocol/valid/host.lines.rich.json")["lines"].as_array().unwrap().clone();
        is(&world("up", Some("desktop"), Some("term:t7"), &lines, None, 1_797_080_520_000), "shell/app.world.base");
    }

    #[test]
    fn times() {
        assert_eq!(unix_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(unix_ms("2026-12-12T13:02:00Z"), Some(1_797_080_520_000));
        assert_eq!(unix_ms("2024-02-29T23:59:59.5+01:00"), Some(1_709_247_599_500));
        assert_eq!(unix_ms("yesterday"), None);
    }
}
