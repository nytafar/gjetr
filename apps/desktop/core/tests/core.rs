//! The core's rules, only through what a shell can see: a fake host on the wire, and the time as a number.
use gjetr_core::*;
use serde_json::{Value, json};

struct Shell {
    core: Core,
    now: Ms,
    wake: Option<Ms>,
    /// What went to the host: `(t, header, body)`, terminal frames as `("frame", {stream, kind}, bytes)`.
    sent: Vec<(String, Value, Value)>,
    out: Vec<Out>,
}

fn endpoint() -> Endpoint {
    Endpoint::parse("ws://127.0.0.1:1/v1#secret").unwrap()
}

impl Shell {
    fn new() -> Shell {
        let app = App {
            kind: "local".into(),
            device: "test".into(),
            name: "gjetr-test".into(),
            version: "0".into(),
            offset: |_| 0,
            engines: vec!["one", "two"],
            seed: 1,
        };
        Shell { core: Core::new(app, theme::Tables::default()), now: 1_000_000, wake: None, sent: vec![], out: vec![] }
    }
    /// As a shell does it: the time, the event, then everything it is told to do.
    fn on(&mut self, f: impl FnOnce(&mut Core)) {
        self.wake = self.core.tick(self.now);
        f(&mut self.core);
        while let Some(o) = self.core.poll() {
            match o {
                Out::Send(b) if b[0] == 1 => {
                    let stream = u32::from_le_bytes(b[1..5].try_into().unwrap());
                    self.sent.push(("frame".into(), json!({"stream": stream, "kind": b[5]}), b[6..].to_vec().into()));
                }
                Out::Send(b) => {
                    let end = 4 + u16::from_le_bytes([b[2], b[3]]) as usize;
                    let h: Value = serde_json::from_slice(&b[4..end]).unwrap();
                    self.sent.push((h["t"].as_str().unwrap().into(), h, serde_json::from_slice(&b[end..]).unwrap_or_default()));
                }
                o => self.out.push(o),
            }
        }
    }
    fn after(&mut self, ms: Ms) {
        self.now += ms;
        self.on(|_| {});
    }
    fn host(&mut self, header: Value, body: Value) {
        let (h, b) = (header.to_string(), if body.is_null() { String::new() } else { body.to_string() });
        let mut m = vec![0, 0];
        m.extend((h.len() as u16).to_le_bytes());
        m.extend(h.bytes().chain(b.bytes()));
        self.on(|c| c.wire(WireIn::Bytes(&m)));
    }
    fn frame(&mut self, stream: u32, kind: u8, payload: &[u8]) {
        let mut m = vec![1];
        m.extend(stream.to_le_bytes());
        m.push(kind);
        m.extend(payload);
        self.on(|c| c.wire(WireIn::Bytes(&m)));
    }
    fn welcome(&mut self) {
        self.on(|c| c.wire(WireIn::Up));
        self.host(
            json!({"t": "welcome"}),
            json!({"host": {"name": "box", "version": "1"}, "caps": ["subs", "term"], "mediaPlan": {"kind": "webrtc", "dataChannels": []},
                "snapshot": {"lines": [{"id": "cos", "kind": "cos", "title": "Chief", "state": "idle"}]}}),
        );
    }
    fn up() -> Shell {
        let mut s = Shell::new();
        s.on(|c| {
            c.pair(Some(endpoint()));
            c.front(true);
        });
        s.welcome();
        s
    }
    fn sent(&mut self) -> Vec<(String, Value, Value)> {
        std::mem::take(&mut self.sent)
    }
    fn ts(&mut self) -> Vec<String> {
        self.sent().into_iter().map(|s| s.0).collect()
    }
    /// What a page has been told since last asked, as JSON.
    fn told(&mut self, page: PageId) -> Vec<Value> {
        let (mine, rest) = std::mem::take(&mut self.out).into_iter().partition(|o| matches!(o, Out::Page(p, _) if *p == page));
        self.out = rest;
        let text = |o| {
            if let Out::Page(_, t) = o { serde_json::from_str(&t).unwrap() } else { unreachable!() }
        };
        Vec::into_iter(mine).map(text).collect()
    }
    fn page(&mut self, page: Page) -> PageId {
        let mut id = None;
        self.on(|c| id = Some(c.open_page(page)));
        self.say(id.unwrap(), json!({"v": 1, "t": "ready"}));
        id.unwrap()
    }
    fn say(&mut self, page: PageId, m: Value) {
        self.on(|c| c.page_said(page, &m.to_string()));
    }
    fn term(&mut self) -> Vec<TermOut> {
        let (mine, rest): (Vec<_>, _) = std::mem::take(&mut self.out).into_iter().partition(|o| matches!(o, Out::Term(..)));
        self.out = rest;
        mine.into_iter().map(|o| if let Out::Term(_, t) = o { t } else { unreachable!() }).collect()
    }
}

fn session() -> Page {
    Page::Session { addr: "t7".into() }
}
fn kinds(told: &[Value]) -> Vec<&str> {
    told.iter().map(|m| if m["t"] == "sub" { &m["m"]["t"] } else { &m["t"] }.as_str().unwrap()).collect()
}
fn snap(sub: &Value, rev: u64) -> (Value, Value) {
    (json!({"t": "sub.snap", "sub": sub, "epoch": "e1", "rev": rev}), json!({"text": "the whole, longer than its patches"}))
}

#[test]
fn the_hello_goes_first_and_the_token_only_there() {
    let mut s = Shell::up();
    let sent = s.sent();
    assert_eq!(sent[0].0, "hello");
    assert_eq!(sent[0].2["token"], "secret");
    assert!(s.out.contains(&Out::Connect(endpoint())));
    assert!(!format!("{:?}", s.out).contains("secret"));
    assert_eq!((s.core.link().state, s.core.link().host.as_deref()), (LinkState::Up, Some("box")));
}

#[test]
fn it_comes_back_after_1_2_and_5_seconds_and_starts_over_after_a_welcome() {
    let mut s = Shell::up();
    for wait in [1_000, 2_000, 5_000, 5_000] {
        s.out.clear();
        s.on(|c| c.wire(WireIn::Down { code: None, reason: "gone".into() }));
        assert_eq!(s.core.link().state, LinkState::Down);
        s.after(wait - 1);
        assert_eq!(s.wake, Some(s.now + 1));
        assert!(!s.out.contains(&Out::Connect(endpoint())));
        s.after(1);
        assert!(s.out.contains(&Out::Connect(endpoint())), "after {wait}");
    }
    s.welcome();
    s.out.clear();
    s.on(|c| c.wire(WireIn::Down { code: Some(4020), reason: "stopping".into() }));
    s.after(1_000);
    assert!(s.out.contains(&Out::Connect(endpoint())));
}

#[test]
fn it_does_not_fight_for_the_link_nor_ask_again_unpaired() {
    let mut s = Shell::up();
    s.on(|c| c.wire(WireIn::Down { code: Some(4030), reason: String::new() }));
    assert_eq!(s.core.tick(s.now + 60_000), None, "it waits for the reader");
    assert!(s.core.link().problem.is_some());
    s.out.clear();
    s.on(|c| c.front(true));
    assert!(s.out.contains(&Out::Connect(endpoint())), "coming to the front takes it back");
    s.on(|c| c.wire(WireIn::Down { code: Some(4001), reason: String::new() }));
    assert_eq!(s.core.tick(s.now + 60_000), None);
}

#[test]
fn a_silent_host_is_found_out() {
    let mut s = Shell::up();
    s.sent();
    s.after(10_000);
    assert_eq!(s.ts(), ["ping"]);
    s.host(json!({"t": "pong"}), Value::Null);
    s.after(10_000);
    assert_eq!(s.ts(), ["ping"]);
    s.after(10_000);
    assert_eq!(s.core.link().state, LinkState::Down);
    assert!(s.out.iter().any(|o| matches!(o, Out::Hangup { .. })));

    let mut s = Shell::new();
    s.on(|c| {
        c.pair(Some(endpoint()));
        c.front(true);
    });
    s.after(10_000);
    assert_eq!(s.core.link().state, LinkState::Down, "no answer at all");
}

#[test]
fn a_late_page_gets_what_is_held_and_a_gap_asks_for_the_whole() {
    let mut s = Shell::up();
    s.sent();
    let first = s.page(session());
    let sent = s.sent();
    let sub = sent.iter().find(|m| m.0 == "sub").unwrap();
    assert_eq!(sub.2, json!({"kind": "session", "addr": "t7"}));
    let n = sub.1["sub"].clone();
    let (h, b) = snap(&n, 1);
    s.host(h, b);
    s.host(json!({"t": "sub.patch", "sub": n, "epoch": "e1", "rev": 2}), json!({"a": 1}));
    assert_eq!(kinds(&s.told(first)), ["theme", "term", "state", "sub.snap", "sub.patch"]);
    let second = s.page(session());
    assert_eq!(kinds(&s.told(second)), ["theme", "term", "state", "sub.snap", "sub.patch"]);
    assert_eq!(s.ts(), Vec::<String>::new(), "the two share it");

    s.host(json!({"t": "sub.patch", "sub": n, "epoch": "e1", "rev": 9}), json!({"b": 1}));
    assert_eq!(s.ts(), ["sub"], "the whole again");
    assert!(s.told(first).is_empty());

    s.on(|c| c.close_page(first));
    s.after(40_000);
    assert!(!s.ts().contains(&"unsub".to_string()), "one page is left");
    s.host(json!({"t": "pong"}), Value::Null);
    s.on(|c| c.close_page(second));
    s.after(9_000);
    s.host(json!({"t": "pong"}), Value::Null);
    s.after(9_000);
    s.host(json!({"t": "pong"}), Value::Null);
    s.after(12_000);
    assert!(s.ts().contains(&"unsub".to_string()));
}

#[test]
fn what_is_held_is_named_when_the_link_comes_back() {
    let mut s = Shell::up();
    let page = s.page(session());
    let n = s.sent().iter().find(|m| m.0 == "sub").unwrap().1["sub"].clone();
    let (h, b) = snap(&n, 4);
    s.host(h, b);
    s.on(|c| c.wire(WireIn::Down { code: None, reason: String::new() }));
    s.told(page);
    s.after(1_000);
    s.welcome();
    let hello = s.sent().into_iter().find(|m| m.0 == "hello").unwrap().2;
    assert_eq!(hello["subs"][0]["what"]["kind"], "alerts", "the core's own");
    assert_eq!(hello["subs"][1], json!({"sub": n, "what": {"kind": "session", "addr": "t7"}, "epoch": "e1", "rev": 4}));
    assert_eq!(kinds(&s.told(page)), ["term"], "the page keeps what it has and hears that the link is up");
}

#[test]
fn a_pages_requests_get_one_answer_each() {
    let mut s = Shell::up();
    let page = s.page(session());
    s.told(page);
    s.sent();
    let ask = |id: &str| json!({"v": 1, "t": "req", "id": id, "body": {"t": "session.prompt", "text": "hi"}});
    s.say(page, ask("a"));
    let (t, h, b) = s.sent().remove(0);
    assert_eq!((t.as_str(), &b), ("req", &json!({"t": "session.prompt", "text": "hi"})));
    s.host(json!({"t": "rep", "rid": h["rid"]}), json!({"ok": true}));
    assert_eq!(s.told(page), [json!({"v": 1, "t": "reply", "id": "a", "ok": true, "body": {"ok": true}})]);
    s.host(json!({"t": "rep", "rid": h["rid"]}), json!({"ok": true}));
    assert!(s.told(page).is_empty(), "an answer to nothing");

    s.say(page, ask("b"));
    s.on(|c| c.wire(WireIn::Down { code: None, reason: String::new() }));
    s.say(page, ask("c"));
    let codes: Vec<_> = s.told(page).into_iter().filter(|m| m["t"] == "reply").map(|m| (m["id"].clone(), m["code"].clone())).collect();
    assert_eq!(codes, [(json!("b"), json!("link-lost")), (json!("c"), json!("link-lost"))]);

    s.after(1_000);
    s.welcome();
    s.told(page);
    s.say(page, ask("d"));
    for _ in 0..3 {
        s.after(9_000);
        s.host(json!({"t": "pong"}), Value::Null);
    }
    assert_eq!(s.told(page).last().unwrap()["code"], "timeout");
}

#[test]
fn a_shell_page_asks_only_for_what_it_may() {
    let mut s = Shell::up();
    let (agents, settings) = (s.page(Page::Agents), s.page(Page::Settings));
    s.sent();
    let ask = |t: &str| json!({"v": 1, "t": "req", "id": "x", "body": {"t": t, "name": "requireTap", "value": true}});
    s.say(agents, ask("session.prompt"));
    s.say(agents, ask("host.setting"));
    assert!(s.ts().is_empty());
    assert!(s.told(agents).iter().filter(|m| m["t"] == "reply").all(|m| m["code"] == "unsupported"));
    s.say(agents, ask("term.mark"));
    s.say(settings, ask("host.setting"));
    assert_eq!(s.ts(), ["req", "host.setting"]);
    s.say(agents, json!({"v": 1, "t": "open", "key": "term:t9"}));
    assert!(s.out.contains(&Out::Ask(agents, Ask::Open("term:t9".into()))));
}

#[test]
fn a_terminal_attaches_paints_and_gives_credit() {
    let mut s = Shell::up();
    s.sent();
    let grid = Grid { cols: 80, rows: 24 };
    let mut id = None;
    s.on(|c| id = Some(c.open_term("t7", grid)));
    let id = id.unwrap();
    let sent = s.sent();
    let attach = &sent.iter().find(|m| m.0 == "term.attach").unwrap().2;
    assert!(sent.iter().any(|m| m.0 == "term.watch" && m.2 == json!({"addr": "t7", "on": true})));
    assert_eq!((&attach["addr"], &attach["cols"], &attach["rows"]), (&json!("t7"), &json!(80), &json!(24)));

    // The first paint may overtake its `term.attached`.
    s.frame(5, 0, b"paint");
    s.host(json!({"t": "term.attached"}), json!({"reqId": attach["reqId"], "streamId": 5, "automaticInput": true}));
    s.frame(5, 0, b"more");
    s.frame(5, 3, &[100, 0, 30, 0]);
    let mut out = s.term();
    assert_eq!(out.remove(0), TermOut::State(TermState::Attaching));
    assert_eq!(out.remove(0), TermOut::State(TermState::Live));
    assert_eq!(out.remove(0), TermOut::Start);
    let TermOut::Bytes(b, credit) = out.remove(0) else { panic!() };
    assert_eq!(b, b"paint");
    let TermOut::Bytes(_, old) = out.remove(0) else { panic!() };
    assert_eq!(out, [TermOut::Grid(Grid { cols: 100, rows: 30 })]);

    s.on(|c| c.term(id, TermIn::Taken(credit)));
    s.on(|c| c.term(id, TermIn::Keys(b"ls\r")));
    s.on(|c| c.term(id, TermIn::Reply(b"\x1b[0n")));
    s.on(|c| c.term(id, TermIn::Focus(true)));
    s.on(|c| c.term(id, TermIn::Grid(grid)));
    s.on(|c| c.term(id, TermIn::Grid(Grid { cols: 81, rows: 24 })));
    let frames: Vec<_> = s.sent().into_iter().map(|m| (m.1["kind"].as_u64().unwrap(), m.2)).collect();
    let bytes = |b: &[u8]| Value::from(b.to_vec());
    assert_eq!(
        frames,
        [(1, bytes(&[5, 0, 0, 0])), (0, bytes(b"ls\r")), (6, bytes(b"\x1b[0n")), (4, bytes(&[1])), (3, bytes(&[81, 0, 24, 0]))]
    );

    // A new link: attached again with the latest grid, and credit for the old stream is worth nothing.
    s.on(|c| c.wire(WireIn::Down { code: None, reason: String::new() }));
    s.after(1_000);
    s.welcome();
    let again = s.sent().into_iter().find(|m| m.0 == "term.attach").unwrap().2;
    assert_eq!(again["cols"], 81);
    s.host(json!({"t": "term.attached"}), json!({"reqId": again["reqId"], "streamId": 9}));
    s.on(|c| c.term(id, TermIn::Taken(old)));
    assert!(s.sent().is_empty());
    s.on(|c| c.term(id, TermIn::Close));
    assert_eq!(s.ts(), ["term.detach", "term.watch"]);
}

#[test]
fn a_terminal_that_ended_comes_back_when_it_is_live() {
    let mut s = Shell::up();
    let mut id = None;
    s.on(|c| id = Some(c.open_term("t7", Grid { cols: 80, rows: 24 })));
    let req = s.sent().into_iter().find(|m| m.0 == "term.attach").unwrap().2["reqId"].clone();
    s.host(json!({"t": "error"}), json!({"reqId": req, "code": "no-terminal", "message": "gone"}));
    assert!(matches!(s.term().last(), Some(TermOut::State(TermState::Failed { code, .. })) if code == "no-terminal"));
    let info = json!({"addr": "t7", "live": true, "name": "parser"});
    s.host(json!({"t": "term.info"}), info);
    assert!(s.sent().is_empty(), "not at once: it was just tried");
    s.after(2_000);
    assert_eq!(s.ts(), ["term.attach"]);
    assert_eq!(s.core.info("t7").unwrap()["name"], "parser");
    // Closed while it is being attached: the host is told to let go.
    s.on(|c| c.term(id.unwrap(), TermIn::Close));
    s.sent();
    s.host(json!({"t": "term.attached"}), json!({"reqId": "t2", "streamId": 3}));
    assert_eq!(s.ts(), ["term.detach"]);
}

#[test]
fn the_panels_hear_what_changed_and_nothing_twice() {
    let mut s = Shell::up();
    let agents = s.page(Page::Agents);
    let first = s.told(agents);
    assert_eq!(kinds(&first), ["world", "prefs", "panel"]);
    s.on(|c| assert!(c.set("scale", Some(115.into()))));
    let told = s.told(agents);
    assert_eq!((kinds(&told), &told[0]["scale"], &told[0]["hostVersion"]), (vec!["prefs"], &json!(115), &json!("1")));
    s.on(|c| c.show(Some("term:t7")));
    let told = s.told(agents);
    assert_eq!((kinds(&told), &told[0]["current"]), (vec!["world"], &json!("term:t7")));
    s.on(|c| c.show(Some("term:t7")));
    assert!(s.told(agents).is_empty());
    s.host(json!({"t": "host.settings"}), json!({"requireTap": true, "parkAfterSec": 15}));
    let told = s.told(agents);
    assert_eq!((&told[0]["requireTap"], &told[0]["parkAfter"]), (&json!(true), &json!(15)));
}

#[test]
fn another_host_starts_clean() {
    let mut s = Shell::up();
    let page = s.page(session());
    let n = s.sent().iter().find(|m| m.0 == "sub").unwrap().1["sub"].clone();
    let (h, b) = snap(&n, 1);
    s.host(h, b);
    s.told(page);
    s.on(|c| c.pair(Some(Endpoint::parse("ws://other:1/v1#x").unwrap())));
    assert!(kinds(&s.told(page)).contains(&"state"), "the page opens again");
    s.welcome();
    let hello = s.sent().into_iter().find(|m| m.0 == "hello").unwrap().2;
    assert!(hello["subs"].as_array().unwrap().iter().all(|s| s.get("epoch").is_none()), "nothing of the old host");
}

fn alerts(list: Value) -> (Value, Value) {
    // The core follows them from the start, so theirs is the first number.
    (json!({"t": "sub.snap", "sub": 16, "epoch": "a", "rev": 1}), json!({"alerts": list}))
}

#[test]
fn an_agent_that_waits_is_notified_and_answered() {
    let mut s = Shell::up();
    let (h, b) = alerts(json!([]));
    s.host(h, b);
    let page = s.page(session());
    s.told(page);
    let ask = json!({"id": "p", "kind": "permission", "at": "", "addr": "t7", "name": "parser", "actions": ["approve", "deny"],
        "request": {"id": "toolu_5", "kind": "permission", "summary": "Bash: npm test", "decidable": true}});
    let done = json!({"id": "d", "kind": "done", "at": "", "addr": "t9", "name": "docs"});
    let (h, b) = alerts(json!([ask, done]));
    s.host(h, b);
    let shown = |s: &Shell| s.out.iter().filter_map(|o| if let Out::Note(n) = o { Some(n.id.clone()) } else { None }).collect::<Vec<_>>();
    assert_eq!(shown(&s), ["done:t9", "agent:t7"]);
    assert_eq!(s.told(page), [json!({"v": 1, "t": "finished", "addr": "t9", "name": "docs"})]);
    assert_eq!((s.core.decidable("t7"), s.core.decidable("t9"), s.core.waiting()), (true, false, 1));

    s.sent();
    // Not what was asked before, and not what came up as the hand was on its way.
    let mut asked = Err("");
    s.on(|c| {
        assert!(c.decide("t9", None, true).is_err());
        assert!(c.decide("t7", Some("toolu_4"), true).is_err());
        assert!(c.decide("t7", None, true).is_err());
    });
    assert!(s.sent().is_empty());
    s.after(1_000);
    s.on(|c| asked = c.decide("t7", None, true));
    let sent = s.sent();
    let body = &sent[0].2;
    assert_eq!((sent[0].0.as_str(), &body["requestId"], &body["decision"]), ("term.decide", &json!("toolu_5"), &json!("approve")));
    s.host(json!({"t": "error"}), json!({"reqId": body["reqId"], "code": "tap-required", "message": "Answer on the phone."}));
    let said = s.out.iter().find_map(|o| if let Out::Answer(id, a) = o { Some((*id, a.code.clone())) } else { None });
    assert_eq!(said, Some((asked.unwrap(), Some("tap-required".into()))));

    // That was no answer, so it can be given again; and it is not given twice.
    s.on(|c| {
        assert!(c.decide("t7", Some("toolu_5"), false).is_ok());
        assert!(c.decide("t7", Some("toolu_5"), false).is_err());
    });
    let id = s.sent()[0].2["reqId"].clone();
    s.host(json!({"t": "session.answered"}), json!({"reqId": id, "ok": false, "outcome": "uncertain", "error": "It moved on."}));
    assert!(s.core.decidable("t7"));
    s.on(|c| c.wire(WireIn::Down { code: None, reason: "gone".into() }));
    s.on(|c| assert!(c.decide("t7", Some("toolu_5"), true).is_err()));
    assert!(s.core.decidable("t7"));
    s.after(3_000);
    s.welcome();

    s.out.clear();
    let (h, b) = alerts(json!([done]));
    s.host(h, b);
    assert!(s.out.contains(&Out::Unnote("agent:t7".into())) && shown(&s).is_empty());

    // The host ends it now and then: it is asked for again.
    s.sent();
    s.host(json!({"t": "sub.end", "sub": 16}), Value::Null);
    s.after(5_000);
    assert_eq!(s.sent().iter().find(|m| m.0 == "sub").unwrap().2, json!({"kind": "alerts"}));
}

#[test]
fn the_panels_are_placed_by_the_window_and_the_readers_picks() {
    let mut s = Shell::up();
    let agents = s.page(Page::Agents);
    s.on(|c| c.width(1400));
    let pin = |s: &mut Shell| s.told(agents).into_iter().rfind(|m| m["t"] == "panel").map(|m| m["pin"].clone());
    assert_eq!(pin(&mut s), Some("undock".into()));
    s.out.clear();
    s.say(agents, json!({"v": 1, "t": "pin"}));
    assert_eq!(s.core.frame().place(frame::Side::Agents).over, Some("off"));
    let saved = s.out.iter().find_map(|o| if let Out::Save(t) = o { Some(t.clone()) } else { None }).unwrap();
    assert!(s.out.contains(&Out::Frame));
    assert_eq!(pin(&mut s), Some("dock".into()));
    let mut other = Shell::up();
    other.on(|c| {
        c.width(1400);
        c.settings(Prefs::read(&saved).unwrap());
    });
    assert_eq!(other.core.frame(), s.core.frame());
    s.on(|c| assert_eq!(c.drag(frame::Side::Workspace, 415., true), 420));
    assert_eq!(s.core.frame().place(frame::Side::Workspace).width, 420);
}

/// From the button in a panel to a call that is up. Gives its id.
fn on_the_line(s: &mut Shell, panel: PageId) -> Value {
    s.out.clear();
    s.say(panel, json!({"v": 1, "t": "call", "lineId": "cos"}));
    assert!(s.out.contains(&Out::Ask(panel, Ask::Call("cos".into()))));
    s.on(|c| c.dial("cos"));
    let Some(Out::Media(call::Media::Offer { peer, .. })) = s.out.iter().find(|o| matches!(o, Out::Media(_))) else {
        panic!("no offer: {:?}", s.out)
    };
    let peer = *peer;
    s.on(|c| c.media(peer, call::MediaIn::Offer(Ok("v=0".into()))));
    let id = s.sent().into_iter().find(|m| m.0 == "call.start").expect("a call").2["callId"].clone();
    s.host(json!({"t": "call.accepted"}), json!({"callId": id, "media": {"kind": "webrtc", "sdp": "v=0"}}));
    s.on(|c| c.media(peer, call::MediaIn::State(call::MediaState::Connected)));
    id
}

#[test]
fn the_panels_show_a_call_and_its_buttons_work() {
    let mut s = Shell::up();
    let panel = s.page(Page::Agents);
    s.told(panel);
    let id = on_the_line(&mut s, panel);
    let voice = |s: &mut Shell| s.told(panel).into_iter().rev().find(|m| m["t"] == "panel").map(|m| m["voice"].clone()).unwrap_or_default();
    let v = voice(&mut s);
    assert_eq!(
        (&v["lineId"], &v["state"], &v["time"], &v["elsewhere"]),
        (&json!("cos"), &json!("listening"), &json!("0:00"), &json!(true))
    );

    // Its time goes on by itself, and what is said shows.
    s.on(|_| {});
    assert!(s.wake.unwrap() <= s.now + 1_000);
    s.after(2_000);
    let said =
        json!({"at": "", "lineId": "cos", "event": {"type": "transcript", "role": "assistant", "text": "Two left.", "final": false}});
    s.host(json!({"t": "event"}), said);
    let v = voice(&mut s);
    assert_eq!(v["time"], "0:02");
    assert_eq!(v["caption"]["text"], "Two left.");

    s.sent();
    s.say(panel, json!({"v": 1, "t": "voice", "act": "mute"}));
    assert_eq!(voice(&mut s)["state"], "muted");
    assert!(s.out.contains(&Out::Media(call::Media::Mic(false))));
    s.say(panel, json!({"v": 1, "t": "voice", "act": "mute"}));
    s.say(panel, json!({"v": 1, "t": "voice", "act": "hold"}));
    assert_eq!(voice(&mut s)["state"], "hold");
    s.say(panel, json!({"v": 1, "t": "voice", "act": "hold"}));

    // The strip's name leads to the one on the line.
    s.say(panel, json!({"v": 1, "t": "voice", "act": "open"}));
    assert!(s.out.contains(&Out::Ask(panel, Ask::Open("line:cos".into()))));

    // Parked, the same button brings the voice back.
    s.host(json!({"t": "call.parked"}), json!({"callId": id}));
    assert_eq!(voice(&mut s)["state"], "parked");
    s.out.clear();
    s.say(panel, json!({"v": 1, "t": "voice", "act": "hold"}));
    assert!(s.out.iter().any(|o| matches!(o, Out::Media(call::Media::Offer { .. }))), "{:?}", s.out);

    s.say(panel, json!({"v": 1, "t": "voice", "act": "hangUp"}));
    assert!(s.ts().contains(&"call.end".to_owned()));
    assert_eq!(voice(&mut s), Value::Null);
}

#[test]
fn a_prompt_to_the_chief_of_staff_goes_by_its_line() {
    let mut s = Shell::up();
    let page = s.page(Page::Session { addr: "cos".into() });
    s.sent();
    s.say(page, json!({"v": 1, "t": "req", "id": "p1", "body": {"t": "session.prompt", "text": "Status?"}}));
    let sent = s.sent();
    let line = sent.iter().find(|m| m.0 == "line.send").expect("a message to the line");
    assert_eq!((&line.2["lineId"], &line.2["text"]), (&json!("cos"), &json!("Status?")));
    assert!(s.told(page).iter().any(|m| m["t"] == "reply" && m["id"] == "p1" && m["ok"] == true));
}

#[test]
fn another_host_is_another_flock() {
    let mut s = Shell::up();
    let panel = s.page(Page::Agents);
    on_the_line(&mut s, panel);
    s.on(|c| c.show(Some("line:cos")));
    s.told(panel);
    let ended = |m: &Value| m["t"] == "sub" && m["m"]["t"] == "sub.end";

    // The one there was, at a new address: the panel keeps what it shows until there is something newer.
    s.on(|c| c.moved(Some(Endpoint::parse("ws://127.0.0.1:2/v1#secret").unwrap())));
    s.welcome();
    assert!(!s.told(panel).iter().any(ended));

    on_the_line(&mut s, panel);
    s.on(|c| c.pair(Some(Endpoint::parse("ws://127.0.0.1:3/v1#other").unwrap())));
    let told = s.told(panel);
    assert!(told.iter().any(ended));
    let world = told.iter().rev().find(|m| m["t"] == "world").unwrap();
    assert!(world["current"].is_null());
    assert!(s.ts().contains(&"call.end".to_owned()), "the old host is told");
}

#[test]
fn a_call_nobody_answers_ends() {
    let mut s = Shell::up();
    let offer = |s: &mut Shell| {
        s.out.clear();
        s.on(|c| c.dial("cos"));
        let peer = s.out.iter().find_map(|o| if let Out::Media(call::Media::Offer { peer, .. }) = o { Some(*peer) } else { None }).unwrap();
        s.on(|c| c.media(peer, call::MediaIn::Offer(Ok("v=0".into()))));
        assert!(s.ts().contains(&"call.start".to_owned()));
    };
    offer(&mut s);
    while s.core.call().call.is_some() {
        s.now = s.wake.unwrap();
        assert!(s.now < 1_100_000, "it rings on");
        s.host(json!({"t": "pong"}), Value::Null);
    }
    assert_eq!(s.core.call().error.unwrap().code, "no-answer");
    assert!(s.ts().contains(&"call.end".to_owned()));

    // The host went while it had the offer, and does not know of a call when it is back.
    offer(&mut s);
    s.on(|c| c.wire(WireIn::Down { code: None, reason: "gone".into() }));
    s.after(3_000);
    s.welcome();
    assert!(s.core.call().call.is_none());
}

#[test]
fn a_window_that_changed_while_its_terminal_was_attached_has_its_say() {
    let mut s = Shell::up();
    s.sent();
    let mut id = None;
    s.on(|c| id = Some(c.open_term("t7", Grid { cols: 80, rows: 24 })));
    s.on(|c| c.term(id.unwrap(), TermIn::Grid(Grid { cols: 100, rows: 30 })));
    let req = s.sent().iter().find(|m| m.0 == "term.attach").unwrap().2["reqId"].clone();
    s.host(json!({"t": "term.attached"}), json!({"reqId": req, "streamId": 3}));
    let sizes: Vec<_> = s.sent().into_iter().filter(|m| m.0 == "frame").map(|m| m.2).collect();
    assert_eq!(sizes, [json!([100, 0, 30, 0])]);
}

#[test]
fn the_reader_picks_the_terminal_engine_of_those_there_are() {
    let mut s = Shell::up();
    let page = s.page(Page::Settings);
    let prefs = |s: &mut Shell| s.told(page).into_iter().rfind(|m| m["t"] == "prefs").unwrap();
    let p = prefs(&mut s);
    assert_eq!((&p["terminalEngine"], &p["engines"]), (&json!("one"), &json!(["one", "two"])));
    s.out.clear();
    s.say(page, json!({"v": 1, "t": "set", "name": "terminalEngine", "value": "two"}));
    assert_eq!(s.core.engine(), Some("two"));
    assert!(s.out.contains(&Out::Look) && s.out.iter().any(|o| matches!(o, Out::Save(t) if t.contains("two"))));
    assert_eq!(prefs(&mut s)["terminalEngine"], "two");
    s.say(page, json!({"v": 1, "t": "set", "name": "terminalEngine", "value": "three"}));
    assert_eq!(s.core.engine(), Some("two"));
    // A file that names one that is gone.
    s.on(|c| c.settings(Prefs::read(r#"{"terminalEngine": "three"}"#).unwrap()));
    assert_eq!(s.core.engine(), Some("one"));
}

#[test]
fn the_chief_of_staffs_terminal_is_the_one_on_its_line() {
    let mut s = Shell::up();
    s.sent();
    s.page(Page::Workspace);
    assert_eq!(s.core.line_terminal("cos"), None);
    let sub = s.sent().iter().find(|m| m.0 == "sub").unwrap().1["sub"].clone();
    let snap = json!({"text": "x".repeat(2_000), "terms": [{"addr": "t1", "lineId": "hc:t1"}, {"addr": "t9", "lineId": "cos"}]});
    s.host(json!({"t": "sub.snap", "sub": sub, "epoch": "e", "rev": 1}), snap);
    assert_eq!(s.core.line_terminal("cos").as_deref(), Some("t9"));
    assert_eq!((s.core.line_of("t9").as_deref(), s.core.line_of("t1")), (Some("cos"), None));
    let mut rev = 1;
    let mut patch = |s: &mut Shell, body: Value| {
        rev += 1;
        s.host(json!({"t": "sub.patch", "sub": sub, "epoch": "e", "rev": rev}), body);
        s.core.line_terminal("cos")
    };
    assert_eq!(patch(&mut s, json!({"terms": [{"addr": "t1", "name": "cos"}]})).as_deref(), Some("t9"));
    assert_eq!(patch(&mut s, json!({"removed": ["t9"]})), None);
    assert_eq!(patch(&mut s, json!({"terms": [{"addr": "t12", "lineId": "cos"}]})).as_deref(), Some("t12"));
    assert_eq!(patch(&mut s, json!({"terms": [{"addr": "t12", "lineId": "hc:t12"}]})), None, "it is another's now");
}
