//! Runs fixtures/client-scenarios against `Session` (format: fixtures/client-scenarios/README.md).
//! Fake connector, fake media and fake time; the session is sans-IO, so "let pending work
//! finish" is draining its outputs.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use gjetr_live_local::protocol::{AppInfo, HostMessage, Id, MediaState, Sdp, Text};
use gjetr_live_local::session::{MediaCommand, Output, Session};
use serde_json::Value;

const FAKE_OFFER: &str = "v=0 fake-offer";

struct Runner {
    session: Session,
    now: Instant,
    up: bool,
    connected: bool,
    sent: Vec<Value>,
    peers: Vec<Id>,
    call_id: Option<String>,
}

impl Runner {
    fn new() -> Self {
        let mut n = 0;
        let ids = Box::new(move || {
            n += 1;
            format!("id-{n}")
        });
        let mut r = Runner {
            session: Session::new(AppInfo { name: "test".into(), version: "0".into() }, ids),
            now: Instant::now(),
            up: true,
            connected: false,
            sent: vec![],
            peers: vec![],
            call_id: None,
        };
        r.pump();
        r
    }

    fn pump(&mut self) {
        while let Some(o) = self.session.poll_output() {
            match o {
                Output::Connect => {
                    if self.up {
                        self.connected = true;
                        self.session.link_opened();
                    } else {
                        self.session.link_failed(self.now);
                    }
                }
                Output::Send(m) => {
                    if self.connected {
                        self.sent.push(m.to_value());
                    }
                }
                Output::Media(MediaCommand::Open { call_id, .. }) => {
                    self.peers.push(call_id.clone());
                    self.session.media_offered(&call_id, Sdp::try_from(FAKE_OFFER.to_owned()).unwrap());
                }
                Output::Media(_) => {}
            }
        }
    }

    fn advance(&mut self, ms: u64) {
        let end = self.now + Duration::from_millis(ms);
        while let Some(t) = self.session.poll_timeout().filter(|t| *t <= end) {
            self.now = t.max(self.now);
            self.session.handle_timeout(self.now);
            self.pump();
        }
        self.now = end;
    }

    fn fill(&self, v: &Value) -> Value {
        match v {
            Value::String(s) if s == "$callId" => Value::String(self.call_id.clone().expect("$callId bound")),
            Value::String(s) if s == "$offer" => Value::String(FAKE_OFFER.into()),
            Value::Array(a) => Value::Array(a.iter().map(|x| self.fill(x)).collect()),
            Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), self.fill(x))).collect()),
            other => other.clone(),
        }
    }

    /// Exact match with placeholders (for `out`).
    fn matches(&mut self, expected: &Value, actual: &Value, path: &str) {
        match expected {
            Value::String(s) if s == "$any" => {}
            Value::String(s) if s == "$offer" => assert_eq!(actual, FAKE_OFFER, "{path}"),
            Value::String(s) if s == "$callId" => {
                let a = actual.as_str().unwrap_or_else(|| panic!("{path}: callId not a string"));
                let bound = self.call_id.get_or_insert_with(|| a.to_owned());
                assert_eq!(a, bound, "{path}");
            }
            Value::Array(e) => {
                let a = actual.as_array().unwrap_or_else(|| panic!("{path}: not an array"));
                assert_eq!(a.len(), e.len(), "{path}.length");
                for (i, (e, a)) in e.iter().zip(a).enumerate() {
                    self.matches(e, a, &format!("{path}[{i}]"));
                }
            }
            Value::Object(e) => {
                let a = actual.as_object().unwrap_or_else(|| panic!("{path}: not an object: {actual}"));
                let mut ek: Vec<_> = e.keys().collect();
                let mut ak: Vec<_> = a.keys().collect();
                ek.sort();
                ak.sort();
                assert_eq!(ak, ek, "{path} keys");
                for (k, e) in e {
                    self.matches(e, &a[k], &format!("{path}.{k}"));
                }
            }
            e => assert_eq!(actual, e, "{path}"),
        }
    }

    /// Subset match (for `state`).
    fn subset(&self, expected: &Value, actual: &Value, path: &str) {
        match expected {
            Value::String(s) if s == "$any" => {}
            Value::String(s) if s == "$callId" => assert_eq!(actual.as_str(), self.call_id.as_deref(), "{path}"),
            Value::Null => assert!(actual.is_null(), "{path}: expected null, got {actual}"),
            Value::Array(e) => {
                let a = actual.as_array().unwrap_or_else(|| panic!("{path}: not an array: {actual}"));
                assert_eq!(a.len(), e.len(), "{path}.length: {actual}");
                for (i, (e, a)) in e.iter().zip(a).enumerate() {
                    self.subset(e, a, &format!("{path}[{i}]"));
                }
            }
            Value::Object(e) => {
                assert!(actual.is_object(), "{path}: expected an object, got {actual}");
                for (k, e) in e {
                    self.subset(e, actual.get(k).unwrap_or(&Value::Null), &format!("{path}.{k}"));
                }
            }
            e => assert_eq!(actual, e, "{path}"),
        }
    }
}

fn run(file: &str, text: &str) {
    let mut r = Runner::new();
    let mut consumed = 0;
    for (i, line) in text.lines().filter(|l| !l.trim().is_empty()).enumerate() {
        let where_ = format!("{file}:{}", i + 1);
        let step: Value = serde_json::from_str(line).unwrap();
        if let Some(out) = step.get("out") {
            let actual = r.sent.get(consumed).cloned().unwrap_or_else(|| panic!("{where_}: expected a sent message, sent {:?}", r.sent));
            r.matches(out, &actual, &where_);
            consumed += 1;
        } else if let Some(msg) = step.get("in") {
            let msg = HostMessage::decode_value(r.fill(msg)).unwrap_or_else(|e| panic!("{where_}: {e}")).expect("known type");
            r.session.receive(msg);
        } else if let Some(d) = step.get("do") {
            if let Some(line) = d.get("dial") {
                let _ = r.session.dial(Id::try_from(line.as_str().unwrap().to_owned()).unwrap());
            } else if d.get("hangUp").is_some() {
                r.session.hang_up();
            } else if let Some(m) = d.get("mute") {
                r.session.set_muted(m.as_bool().unwrap());
            } else if let Some(h) = d.get("hold") {
                r.session.set_held(h.as_bool().unwrap());
            } else if let Some(h) = d.get("markHeard") {
                let line = Id::try_from(h["line"].as_str().unwrap().to_owned()).unwrap();
                let ids =
                    h["delegationIds"].as_array().unwrap().iter().map(|v| Id::try_from(v.as_str().unwrap().to_owned()).unwrap()).collect();
                let _ = r.session.mark_heard(line, ids);
            } else if let Some(s) = d.get("sendText") {
                let line = Id::try_from(s["line"].as_str().unwrap().to_owned()).unwrap();
                let text = Text::try_from(s["text"].as_str().unwrap().to_owned()).unwrap();
                let _ = r.session.send_text(line, text);
            } else if let Some(m) = d.get("media") {
                let state: MediaState = serde_json::from_value(m.clone()).unwrap();
                let peer = r.peers.last().expect("a media peer").clone();
                r.session.media_state(&peer, state);
            } else if let Some(l) = d.get("link") {
                if l == "down" {
                    r.up = false;
                    r.connected = false;
                    r.session.link_closed(r.now);
                } else {
                    r.up = true;
                }
            } else if let Some(ms) = d.get("advance") {
                r.advance(ms.as_u64().unwrap());
            } else {
                panic!("{where_}: unknown do {d}");
            }
        } else if let Some(st) = step.get("state") {
            let actual = serde_json::to_value(r.session.state()).unwrap();
            r.subset(st, &actual, &format!("{where_} state"));
        }
        r.pump();
    }
    assert_eq!(&r.sent[consumed..], &[] as &[Value], "{file}: unconsumed sent messages");
}

#[test]
fn client_scenarios() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/client-scenarios");
    let mut files: Vec<_> =
        std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
    files.sort();
    assert!(files.len() >= 13);
    for f in files {
        let name = f.file_name().unwrap().to_string_lossy().into_owned();
        run(&name, &std::fs::read_to_string(&f).unwrap());
    }
}
