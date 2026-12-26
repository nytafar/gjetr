//! Protocol 3's messages as bytes (design 11), after packages/protocol/src/v3 and the Swift and Kotlin ports.
//!
//!   0x00 control:        [0x00][flags u8][hlen u16 LE][header JSON][body]
//!   0x01 terminal frame: [0x01][streamId u32 LE][kind u8][payload]
//!   0x11..0x1f hc pipe:  [0x10 + n][bytes]
use std::collections::HashMap;

use serde_json::{Map, Value};

pub const SUBPROTOCOL: &str = "gjetr-live.3";
pub const MAX_MESSAGE: usize = 65_519;
const MAX_HEADER: usize = 1024;
pub const MAX_BODY_PART: usize = 60 * 1024;
const MAX_BODY: usize = 48 * 1024 * 1024;
pub const MAX_TERM_DATA: usize = 64 * 1024 - 1024;
const MORE: u8 = 0x02;

/// Why the peer's bytes were refused.
#[derive(Debug, Clone, PartialEq)]
pub struct Broken(pub String);

fn broken<T>(why: impl Into<String>) -> Result<T, Broken> {
    Err(Broken(why.into()))
}

pub type Header = Map<String, Value>;

/// A control message. The body stays bytes: most of them are the pages' to read.
#[derive(Debug, Clone, PartialEq)]
pub struct Control {
    pub flags: u8,
    pub header: Header,
    pub body: Vec<u8>,
}

impl Control {
    pub fn t(&self) -> &str {
        self.str("t").unwrap_or_default()
    }
    pub fn str(&self, name: &str) -> Option<&str> {
        self.header.get(name)?.as_str()
    }
    pub fn num(&self, name: &str) -> Option<u64> {
        self.header.get(name)?.as_u64()
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    /// The body as an object, for the messages the shell opens; empty when it is not one.
    pub fn object(&self) -> Header {
        serde_json::from_slice(&self.body).unwrap_or_default()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Message {
    Control(Control),
    Term { stream: u32, kind: u8, payload: Vec<u8> },
    Pipe { pipe: u8, data: Vec<u8> },
}

pub fn decode(b: &[u8]) -> Result<Message, Broken> {
    if b.len() > MAX_MESSAGE {
        return broken(format!("a message of {} bytes", b.len()));
    }
    match b {
        [] => broken("an empty message"),
        [0x01, a, b1, c, d, kind, payload @ ..] => {
            Ok(Message::Term { stream: u32::from_le_bytes([*a, *b1, *c, *d]), kind: *kind, payload: payload.to_vec() })
        }
        [0x01, ..] => broken("a terminal frame cut short"),
        [t @ 0x11..=0x1f, data @ ..] if !data.is_empty() => Ok(Message::Pipe { pipe: t - 0x10, data: data.to_vec() }),
        [0x11..=0x1f, ..] => broken("a pipe message without data"),
        [0x00, flags, lo, hi, rest @ ..] => {
            let hlen = u16::from_le_bytes([*lo, *hi]) as usize;
            if hlen > MAX_HEADER || hlen > rest.len() {
                return broken("a header longer than its message");
            }
            let (head, body) = rest.split_at(hlen);
            let Ok(header) = serde_json::from_slice::<Header>(head) else {
                return broken("a header that is not a JSON object");
            };
            if header.get("t").and_then(Value::as_str).is_none_or(str::is_empty) {
                return broken("a control message without a name");
            }
            Ok(Message::Control(Control { flags: *flags, header, body: body.to_vec() }))
        }
        [0x00, ..] => broken("a control message cut short"),
        [t, ..] => broken(format!("an unknown message type {t}")),
    }
}

/// The messages that carry a control message: one, or several parts for a long body.
pub fn encode(header: &Header, body: &[u8]) -> Result<Vec<Vec<u8>>, Broken> {
    if body.len() <= MAX_BODY_PART {
        return Ok(vec![one(header, body, 0)?]);
    }
    let n = body.len().div_ceil(MAX_BODY_PART);
    body.chunks(MAX_BODY_PART)
        .enumerate()
        .map(|(i, part)| {
            let mut h = header.clone();
            h.insert("part".into(), i.into());
            one(&h, part, if i + 1 < n { MORE } else { 0 })
        })
        .collect()
}

fn one(header: &Header, body: &[u8], flags: u8) -> Result<Vec<u8>, Broken> {
    let head = serde_json::to_vec(header).expect("a map is JSON");
    if head.len() > MAX_HEADER || 4 + head.len() + body.len() > MAX_MESSAGE {
        return broken("a control message too long");
    }
    let mut out = Vec::with_capacity(4 + head.len() + body.len());
    out.extend([0x00, flags]);
    out.extend((head.len() as u16).to_le_bytes());
    out.extend(head);
    out.extend(body);
    Ok(out)
}

pub fn term(stream: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(6 + payload.len());
    out.push(0x01);
    out.extend(stream.to_le_bytes());
    out.push(kind);
    out.extend(payload);
    out
}

/// Puts parts back together; parts of different bodies may be interleaved.
#[derive(Default)]
pub struct Parts(HashMap<String, (u64, Vec<u8>)>);

impl Parts {
    /// The whole message once its last part is in.
    pub fn add(&mut self, mut m: Control) -> Result<Option<Control>, Broken> {
        let more = m.flags & MORE != 0;
        let part = m.header.remove("part");
        if part.is_none() && !more {
            return Ok(Some(m));
        }
        let n = part.as_ref().and_then(Value::as_u64).unwrap_or(0);
        let key = Value::Object(m.header.clone()).to_string();
        let (next, mut bytes) = if n == 0 { (0, vec![]) } else { self.0.remove(&key).unwrap_or((u64::MAX, vec![])) };
        if next != n {
            return broken(format!("part {n} of {} out of order", m.t()));
        }
        bytes.append(&mut m.body);
        if bytes.len() > MAX_BODY {
            return broken(format!("a {} body too long", m.t()));
        }
        if more {
            self.0.insert(key, (n + 1, bytes));
            return Ok(None);
        }
        Ok(Some(Control { flags: m.flags & !MORE, header: m.header, body: bytes }))
    }
}

/// Where a host is: `ws://100.x.y.z:7421/v1#<token>`, the token URL-encoded.
#[derive(Clone, PartialEq)]
pub struct Endpoint {
    pub url: String,
    token: String,
}

/// The token stays out of logs.
impl std::fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}#…", self.url)
    }
}

impl Endpoint {
    pub fn parse(text: &str) -> Result<Endpoint, Broken> {
        let Some((url, token)) = text.trim().split_once('#') else {
            return broken("an endpoint without a token");
        };
        let scheme = url.split_once("://").map_or("", |(s, _)| s);
        let named =
            scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c));
        match percent(token) {
            Some(token) if named && !token.is_empty() => Ok(Endpoint { url: url.into(), token }),
            _ => broken("a bad endpoint"),
        }
    }
    pub(crate) fn token(&self) -> &str {
        &self.token
    }
}

/// As JavaScript's decodeURIComponent; `+` stays `+`.
fn percent(s: &str) -> Option<String> {
    let mut out = vec![];
    let mut it = s.bytes();
    while let Some(b) = it.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let pair = [it.next()?, it.next()?];
        out.push(u8::from_str_radix(std::str::from_utf8(&pair).ok()?, 16).ok()?);
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;

    fn hex(v: &Value) -> Vec<u8> {
        let s = v.as_str().unwrap();
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }
    fn control(b: &[u8]) -> Control {
        match decode(b) {
            Ok(Message::Control(c)) => c,
            other => panic!("not a control message: {other:?}"),
        }
    }
    fn join(parts: &[Vec<u8>]) -> Control {
        let mut p = Parts::default();
        let mut whole = parts.iter().map(|b| p.add(control(b)).unwrap()).collect::<Vec<_>>();
        let last = whole.pop().unwrap().expect("whole after its last part");
        assert!(whole.iter().all(Option::is_none), "whole before its last part");
        last
    }

    #[test]
    fn every_valid_message_reads_as_its_fixture_and_goes_back() {
        let all = fixtures::json("protocol3/binary.json");
        let messages = all["messages"].as_array().unwrap();
        assert!(messages.len() > 40);
        for m in messages {
            let name = m["name"].as_str().unwrap();
            let parts: Vec<_> = m["parts"].as_array().unwrap().iter().map(hex).collect();
            let whole = join(&parts);
            let want = fixtures::json(&format!("protocol3/valid/{name}.json"));
            assert_eq!(Value::Object(whole.header.clone()), want["header"], "{name}");
            match (want.get("body"), want.get("bodyText")) {
                (Some(b), _) => assert_eq!(&serde_json::from_slice::<Value>(&whole.body).unwrap(), b, "{name}"),
                (_, Some(t)) => assert_eq!(whole.text(), t.as_str().unwrap(), "{name}"),
                _ => assert!(whole.body.is_empty(), "{name}"),
            }
            let again = encode(&whole.header, &whole.body).unwrap();
            assert_eq!(again.len(), parts.len(), "{name}");
            assert_eq!(join(&again), whole, "{name}");
        }
    }

    #[test]
    fn frames_read_and_broken_messages_are_refused() {
        let all = fixtures::json("protocol3/binary.json");
        for f in all["frames"].as_array().unwrap() {
            let (bytes, payload) = (hex(&f["hex"]), hex(&f["payloadHex"]));
            match decode(&bytes).unwrap() {
                Message::Term { stream, kind, payload: p } => {
                    assert_eq!((stream as u64, kind as u64, &p), (f["streamId"].as_u64().unwrap(), f["kind"].as_u64().unwrap(), &payload));
                    assert_eq!(term(stream, kind, &p), bytes);
                }
                Message::Pipe { pipe, data } => {
                    assert_eq!((pipe as u64, data), (f["pipe"].as_u64().unwrap(), payload))
                }
                Message::Control(_) => panic!("{} is a frame", f["name"]),
            }
        }
        for f in all["invalid"].as_array().unwrap() {
            assert!(decode(&hex(&f["hex"])).is_err(), "{}", f["name"]);
        }
    }

    #[test]
    fn parts_may_mix_but_not_skip() {
        let header = |sub: u64| Header::from_iter([("t".into(), "sub.snap".into()), ("sub".into(), sub.into())]);
        let a = encode(&header(16), &vec![b'a'; MAX_BODY_PART * 2 + 5]).unwrap();
        let b = encode(&header(17), &vec![b'b'; MAX_BODY_PART + 7]).unwrap();
        assert_eq!((a.len(), b.len()), (3, 2));
        let mut p = Parts::default();
        let done: Vec<_> = [&a[0], &b[0], &a[1], &b[1], &a[2]].iter().filter_map(|m| p.add(control(m)).unwrap()).collect();
        assert_eq!(done.iter().map(|m| m.num("sub").unwrap()).collect::<Vec<_>>(), [17, 16]);
        assert!(p.add(control(&a[0])).unwrap().is_none());
        assert!(p.add(control(&a[2])).is_err());
    }

    #[test]
    fn endpoints() {
        let e = Endpoint::parse(" ws://100.64.0.7:7421/v1#abc%2Bd+e ").unwrap();
        assert_eq!((e.url.as_str(), e.token()), ("ws://100.64.0.7:7421/v1", "abc+d+e"));
        assert!(!format!("{e:?}").contains("abc"), "the token stays out of logs");
        for bad in ["ws://host:1/v1", "ws://host:1/v1#", "host:1/v1#tok", "ws://h/v1#%zz"] {
            assert!(Endpoint::parse(bad).is_err(), "{bad}");
        }
    }
}
