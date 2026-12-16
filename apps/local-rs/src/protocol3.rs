//! Protocol 3's transport messages (design 11, section 2): `[0x00][flags][hlen u16 LE][header JSON][body]`
//! control messages, `[0x01][streamId u32 LE][kind][payload]` terminal frames, `[0x10+n][bytes]` hc pipes.
//! The local client opens only the link and calls and lines; their bodies are v1's messages without `v`
//! and `t`, so they decode with `protocol`'s types once `v` and `t` are put back.
use serde_json::{Map, Value};

use crate::protocol::{DecodeError, HostMessage, PROTOCOL};

pub const T_CONTROL: u8 = 0x00;
pub const T_TERM: u8 = 0x01;
pub const T_PIPE_BASE: u8 = 0x10;
pub const PIPE_MAX: u8 = 15;
pub const FLAG_DEFLATE: u8 = 0x01;
pub const FLAG_MORE: u8 = 0x02;
pub const MAX_MESSAGE: usize = 65_519;
pub const MAX_HEADER: usize = 1024;
pub const MAX_BODY_PART: usize = 60 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum Transport {
    Control { flags: u8, header: Map<String, Value>, body: Vec<u8> },
    Term { stream_id: u32, kind: u8, payload: Vec<u8> },
    Pipe { pipe: u8, data: Vec<u8> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct WireError(pub String);

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for WireError {}

fn err<T>(m: &str) -> Result<T, WireError> {
    Err(WireError(m.to_string()))
}

pub fn decode(bytes: &[u8]) -> Result<Transport, WireError> {
    if bytes.is_empty() {
        return err("an empty message");
    }
    if bytes.len() > MAX_MESSAGE {
        return err("a message too long");
    }
    let t = bytes[0];
    if t == T_TERM {
        if bytes.len() < 6 {
            return err("a terminal frame cut short");
        }
        let stream_id = u32::from_le_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
        return Ok(Transport::Term { stream_id, kind: bytes[5], payload: bytes[6..].to_vec() });
    }
    if t > T_PIPE_BASE && t <= T_PIPE_BASE + PIPE_MAX {
        if bytes.len() == 1 {
            return err("a pipe message without data");
        }
        return Ok(Transport::Pipe { pipe: t - T_PIPE_BASE, data: bytes[1..].to_vec() });
    }
    if t != T_CONTROL {
        return err("an unknown message type");
    }
    if bytes.len() < 4 {
        return err("a control message cut short");
    }
    let hlen = u16::from_le_bytes([bytes[2], bytes[3]]) as usize;
    if hlen > MAX_HEADER || 4 + hlen > bytes.len() {
        return err("a header longer than its message");
    }
    let header: Value = serde_json::from_slice(&bytes[4..4 + hlen]).map_err(|_| WireError("a header that is not JSON".into()))?;
    let Value::Object(header) = header else { return err("a header that is not a JSON object") };
    match header.get("t") {
        Some(Value::String(s)) if !s.is_empty() => {}
        _ => return err("a control message without a name"),
    }
    Ok(Transport::Control { flags: bytes[1], header, body: bytes[4 + hlen..].to_vec() })
}

pub fn encode_control(header: &Map<String, Value>, body: &[u8], flags: u8) -> Result<Vec<u8>, WireError> {
    let head = serde_json::to_vec(header).expect("a map is JSON");
    if head.len() > MAX_HEADER || 4 + head.len() + body.len() > MAX_MESSAGE {
        return err("a control message too long");
    }
    let mut out = Vec::with_capacity(4 + head.len() + body.len());
    out.push(T_CONTROL);
    out.push(flags);
    out.extend_from_slice(&(head.len() as u16).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(body);
    Ok(out)
}

/// Puts the parts of a long body back together (parts of different bodies may be interleaved).
#[derive(Default)]
pub struct Parts {
    open: std::collections::HashMap<String, (u64, Vec<u8>)>,
}

impl Parts {
    /// The whole message once its last part is in; `None` while it waits for more.
    pub fn add(&mut self, flags: u8, mut header: Map<String, Value>, body: Vec<u8>) -> Result<Option<(u8, Map<String, Value>, Vec<u8>)>, WireError> {
        let more = flags & FLAG_MORE != 0;
        let part = header.remove("part");
        if part.is_none() && !more {
            return Ok(Some((flags, header, body)));
        }
        let n = part.as_ref().and_then(Value::as_u64).unwrap_or(0);
        let key = Value::Object(header.clone()).to_string();
        if n == 0 {
            self.open.insert(key.clone(), (0, Vec::new()));
        }
        let Some(entry) = self.open.get_mut(&key) else { return err("a part out of order") };
        if entry.0 != n {
            self.open.remove(&key);
            return err("a part out of order");
        }
        entry.0 += 1;
        entry.1.extend_from_slice(&body);
        if more {
            return Ok(None);
        }
        let (_, whole) = self.open.remove(&key).expect("just seen");
        Ok(Some((flags & !FLAG_MORE, header, whole)))
    }
}

/// A shell-opened message from the host as v1's: `t` from the header, `v` put back. `Ok(None)` for a
/// message the local client does not know (it ignores it), as v1's decoder.
pub fn host_message(header: &Map<String, Value>, body: &[u8]) -> Result<Option<HostMessage>, DecodeError> {
    let mut obj = if body.is_empty() {
        Map::new()
    } else {
        match serde_json::from_slice::<Value>(body) {
            Ok(Value::Object(o)) => o,
            _ => return Ok(None),
        }
    };
    obj.insert("v".into(), Value::from(PROTOCOL));
    obj.insert("t".into(), header.get("t").cloned().unwrap_or(Value::Null));
    HostMessage::decode_value(Value::Object(obj))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/protocol3")
    }
    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }
    fn binary() -> Value {
        serde_json::from_str(&std::fs::read_to_string(root().join("binary.json")).unwrap()).unwrap()
    }
    fn sample(name: &str) -> Value {
        serde_json::from_str(&std::fs::read_to_string(root().join("valid").join(format!("{name}.json"))).unwrap()).unwrap()
    }

    /// Every message reads back to its header and body; the calls and lines the local client opens decode.
    #[test]
    fn messages_read_back_and_calls_and_lines_decode() {
        let b = binary();
        let mut opened = 0;
        for m in b["messages"].as_array().unwrap() {
            let name = m["name"].as_str().unwrap();
            let f = sample(name);
            let mut parts = Parts::default();
            let mut whole = None;
            for p in m["parts"].as_array().unwrap() {
                let Transport::Control { flags, header, body } = decode(&hex(p.as_str().unwrap())).unwrap() else { panic!("{name}: not control") };
                whole = parts.add(flags, header, body).unwrap();
            }
            let (_, header, body) = whole.unwrap_or_else(|| panic!("{name}: incomplete"));
            assert_eq!(Value::Object(header.clone()), f["header"], "{name}");
            match f.get("bodyText") {
                Some(text) => assert_eq!(String::from_utf8(body.clone()).unwrap(), text.as_str().unwrap(), "{name}"),
                None if body.is_empty() => assert!(f.get("body").is_none(), "{name}"),
                None => assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), f["body"], "{name}"),
            }
            let t = header["t"].as_str().unwrap();
            let calls_or_lines = name.starts_with("host.") && f["opens"] == "shell" && (t == "lines" || t == "snapshot" || t == "event" || t.starts_with("call."));
            if calls_or_lines {
                assert!(host_message(&header, &body).unwrap().is_some(), "{name}: the local client should open it");
                opened += 1;
            }
        }
        assert!(opened >= 5, "only {opened} call and line samples");
    }

    #[test]
    fn frames_decode_and_broken_ones_are_refused() {
        let b = binary();
        for f in b["frames"].as_array().unwrap() {
            match decode(&hex(f["hex"].as_str().unwrap())).unwrap() {
                Transport::Term { stream_id, kind, payload } => {
                    assert_eq!(stream_id as u64, f["streamId"].as_u64().unwrap());
                    assert_eq!(kind as u64, f["kind"].as_u64().unwrap());
                    assert_eq!(payload, hex(f["payloadHex"].as_str().unwrap()));
                }
                Transport::Pipe { pipe, data } => {
                    assert_eq!(pipe as u64, f["pipe"].as_u64().unwrap());
                    assert_eq!(data, hex(f["payloadHex"].as_str().unwrap()));
                }
                Transport::Control { .. } => panic!("a frame read as control"),
            }
        }
        for f in b["invalid"].as_array().unwrap() {
            assert!(decode(&hex(f["hex"].as_str().unwrap())).is_err(), "{}", f["name"]);
        }
    }

    #[test]
    fn encodes_a_control_message_as_the_fixtures_do() {
        let b = binary();
        let ping = b["messages"].as_array().unwrap().iter().find(|m| m["name"] == "client.ping").unwrap();
        let mut header = Map::new();
        header.insert("t".into(), Value::from("ping"));
        assert_eq!(encode_control(&header, &[], 0).unwrap(), hex(ping["parts"][0].as_str().unwrap()));
    }
}
