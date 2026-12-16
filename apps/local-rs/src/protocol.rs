//! Wire protocol v1 (design 02, chapter 5): JSON text messages, each with `v: 1` and `t`.
//!
//! Decoding validates like the schema in `packages/protocol`: enumerations are closed, ids are
//! 1..=200 chars, SDP is 1..=64 KiB, a message is at most 256 KiB. Unknown `t` decodes to `None`
//! (ignored, so additions don't bump the version); unknown fields are ignored.

use std::num::NonZeroU32;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL: u32 = 1;
pub const MAX_MESSAGE_BYTES: usize = 256 * 1024;
pub const MAX_SDP_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodeError(pub String);

impl std::fmt::Display for DecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for DecodeError {}

/// An identifier: 1..=200 characters.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Id(String);

impl Id {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}
impl TryFrom<String> for Id {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        let n = s.chars().count();
        if n == 0 || n > 200 {
            return Err(format!("id must be 1..=200 characters, got {n}"));
        }
        Ok(Id(s))
    }
}
impl From<Id> for String {
    fn from(id: Id) -> String {
        id.0
    }
}
impl std::fmt::Display for Id {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Session description: 1..=64 KiB.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Sdp(String);

impl Sdp {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}
impl TryFrom<String> for Sdp {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        if s.is_empty() || s.len() > MAX_SDP_BYTES {
            return Err(format!("sdp must be 1..={MAX_SDP_BYTES} bytes, got {}", s.len()));
        }
        Ok(Sdp(s))
    }
}
impl From<Sdp> for String {
    fn from(s: Sdp) -> String {
        s.0
    }
}

/// A non-empty string.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Text(String);

impl Text {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}
impl TryFrom<String> for Text {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        if s.is_empty() { Err("text must not be empty".into()) } else { Ok(Text(s)) }
    }
}
impl From<Text> for String {
    fn from(t: Text) -> String {
        t.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Webrtc,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPlan {
    pub kind: MediaKind,
    pub data_channels: Vec<String>,
}

/// An offer or an answer: same shape on the wire.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaDescription {
    pub kind: MediaKind,
    pub sdp: Sdp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaState {
    Connecting,
    Connected,
    Disconnected,
    Failed,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Cos,
    Session,
    Test,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineActivity {
    Idle,
    Working,
    Offline,
}

/// Finer than [`LineActivity`]: `waiting` means the line needs the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineDetail {
    Waiting,
    Working,
    Done,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineInfo {
    pub id: Id,
    pub kind: LineKind,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    pub state: LineActivity,
    pub unheard: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<LineDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#where: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CallActivity {
    Connecting,
    Active,
    Ending,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallInfo {
    pub call_id: Id,
    pub line_id: Id,
    pub device_id: Id,
    pub state: CallActivity,
    pub since: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub lines: Vec<LineInfo>,
    pub calls: Vec<CallInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DelegationState {
    Sent,
    Working,
    Done,
    Question,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AttentionKind {
    #[serde(rename = "result-waiting")]
    ResultWaiting,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum LineEvent {
    Transcript {
        role: Role,
        text: String,
        #[serde(rename = "final")]
        is_final: bool,
    },
    #[serde(rename_all = "camelCase")]
    Delegation {
        delegation_id: Id,
        state: DelegationState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        /// What the CoS says happened (sent, started, done, checked, waiting, failed); kept as text so new words decode.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        outcome: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Attention {
        kind: AttentionKind,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        delegation_id: Option<Id>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HistoryKind {
    Said,
    Heard,
    Result,
    Delegation,
}

/// One entry of a line's message log (`line.history`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub at: String,
    pub kind: HistoryKind,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegation_id: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unheard: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RejectCode {
    Busy,
    UnknownLine,
    ProviderUnavailable,
    NotLoggedIn,
    TooOld,
    Quota,
    BadMedia,
    NoAnswer,
    Internal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EndReason {
    Hangup,
    Idle,
    TakenOver,
    LinkLost,
    ProviderClosed,
    Error,
}

impl RejectCode {
    pub fn as_str(self) -> &'static str {
        match self {
            RejectCode::Busy => "busy",
            RejectCode::UnknownLine => "unknown-line",
            RejectCode::ProviderUnavailable => "provider-unavailable",
            RejectCode::NotLoggedIn => "not-logged-in",
            RejectCode::TooOld => "too-old",
            RejectCode::Quota => "quota",
            RejectCode::BadMedia => "bad-media",
            RejectCode::NoAnswer => "no-answer",
            RejectCode::Internal => "internal",
        }
    }
}

impl EndReason {
    pub fn as_str(self) -> &'static str {
        match self {
            EndReason::Hangup => "hangup",
            EndReason::Idle => "idle",
            EndReason::TakenOver => "taken-over",
            EndReason::LinkLost => "link-lost",
            EndReason::ProviderClosed => "provider-closed",
            EndReason::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostInfo {
    pub id: String,
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub link_grace_ms: u64,
}

/// Client → host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t")]
pub enum ClientMessage {
    #[serde(rename = "hello")]
    Hello {
        protocols: Protocols,
        app: AppInfo,
        /// Opt-in features (design 04, 4.1). The local client asks for none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        features: Option<Vec<String>>,
    },
    #[serde(rename = "sync")]
    Sync {},
    #[serde(rename = "call.start", rename_all = "camelCase")]
    CallStart { call_id: Id, line_id: Id, media: MediaDescription },
    #[serde(rename = "call.state", rename_all = "camelCase")]
    CallState {
        call_id: Id,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        media: Option<MediaState>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        muted: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        held: Option<bool>,
    },
    #[serde(rename = "call.end", rename_all = "camelCase")]
    CallEnd {
        call_id: Id,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    #[serde(rename = "line.send", rename_all = "camelCase")]
    LineSend { line_id: Id, delegation_id: Id, text: Text },
    /// Request: the terminal's screen plus `lines` of history. Answer: `line.screen`.
    #[serde(rename = "line.read", rename_all = "camelCase")]
    LineRead {
        req_id: Id,
        line_id: Id,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lines: Option<NonZeroU32>,
    },
    /// Request: the line's message log. Answer: host `line.history`.
    #[serde(rename = "line.history", rename_all = "camelCase")]
    LineHistory {
        req_id: Id,
        line_id: Id,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<NonZeroU32>,
    },
    #[serde(rename = "line.heard", rename_all = "camelCase")]
    LineHeard { line_id: Id, delegation_ids: Vec<Id> },
}

/// A non-empty list of protocol versions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<i64>", into = "Vec<i64>")]
pub struct Protocols(Vec<i64>);

impl Protocols {
    pub fn current() -> Self {
        Protocols(vec![PROTOCOL as i64])
    }
}
impl TryFrom<Vec<i64>> for Protocols {
    type Error = String;
    fn try_from(v: Vec<i64>) -> Result<Self, String> {
        if v.is_empty() { Err("protocols must not be empty".into()) } else { Ok(Protocols(v)) }
    }
}
impl From<Protocols> for Vec<i64> {
    fn from(p: Protocols) -> Vec<i64> {
        p.0
    }
}

/// Host → client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t")]
pub enum HostMessage {
    #[serde(rename = "welcome", rename_all = "camelCase")]
    Welcome {
        protocol: i64,
        host: HostInfo,
        media_plan: MediaPlan,
        limits: Limits,
        snapshot: Snapshot,
        /// Features the host turned on for this link; none unless asked for.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        features: Option<Vec<String>>,
    },
    #[serde(rename = "snapshot")]
    Snapshot { snapshot: Snapshot },
    #[serde(rename = "lines")]
    Lines { lines: Vec<LineInfo> },
    #[serde(rename = "call.accepted", rename_all = "camelCase")]
    CallAccepted { call_id: Id, media: MediaDescription },
    #[serde(rename = "call.rejected", rename_all = "camelCase")]
    CallRejected { call_id: Id, code: RejectCode, message: String },
    #[serde(rename = "call.ended", rename_all = "camelCase")]
    CallEnded {
        call_id: Id,
        reason: EndReason,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    #[serde(rename = "event", rename_all = "camelCase")]
    Event {
        at: String,
        line_id: Id,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<Id>,
        event: LineEvent,
    },
    #[serde(rename = "error", rename_all = "camelCase")]
    Error {
        code: String,
        message: String,
        fatal: bool,
        /// Set when the error answers a request.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        req_id: Option<Id>,
    },
    #[serde(rename = "line.screen", rename_all = "camelCase")]
    LineScreen { req_id: Id, line_id: Id, text: String, at: String },
    #[serde(rename = "line.history", rename_all = "camelCase")]
    LineHistory { req_id: Id, line_id: Id, items: Vec<HistoryItem> },
}

const CLIENT_TYPES: &[&str] =
    &["hello", "sync", "call.start", "call.state", "call.end", "line.send", "line.read", "line.history", "line.heard"];
const HOST_TYPES: &[&str] =
    &["welcome", "snapshot", "lines", "call.accepted", "call.rejected", "call.ended", "event", "error", "line.screen", "line.history"];

fn decode<T: DeserializeOwned>(text: &str, known: &[&str]) -> Result<Option<T>, DecodeError> {
    if text.len() > MAX_MESSAGE_BYTES {
        return Err(DecodeError(format!("message over {MAX_MESSAGE_BYTES} bytes")));
    }
    let json: Value = serde_json::from_str(text).map_err(|e| DecodeError(format!("not JSON: {e}")))?;
    decode_value(json, known)
}

fn decode_value<T: DeserializeOwned>(json: Value, known: &[&str]) -> Result<Option<T>, DecodeError> {
    let obj = json.as_object().ok_or_else(|| DecodeError("message is not an object".into()))?;
    let t = obj.get("t").and_then(Value::as_str).ok_or_else(|| DecodeError("message has no t".into()))?;
    if obj.get("v").and_then(Value::as_u64) != Some(PROTOCOL as u64) {
        return Err(DecodeError(format!("unsupported message version {}", obj.get("v").unwrap_or(&Value::Null))));
    }
    if !known.contains(&t) {
        return Ok(None);
    }
    let t = t.to_owned();
    serde_json::from_value(json).map(Some).map_err(|e| DecodeError(format!("{t}: {e}")))
}

fn encode<T: Serialize>(msg: &T) -> Value {
    let mut v = serde_json::to_value(msg).expect("protocol messages always serialize");
    if let Value::Object(map) = &mut v {
        map.insert("v".into(), Value::from(PROTOCOL));
    }
    v
}

impl HostMessage {
    /// `Ok(None)` for a message type this client doesn't know (ignore it).
    pub fn decode(text: &str) -> Result<Option<Self>, DecodeError> {
        decode(text, HOST_TYPES)
    }
    pub fn decode_value(v: Value) -> Result<Option<Self>, DecodeError> {
        decode_value(v, HOST_TYPES)
    }
    pub fn to_value(&self) -> Value {
        encode(self)
    }
}

impl ClientMessage {
    pub fn decode(text: &str) -> Result<Option<Self>, DecodeError> {
        decode(text, CLIENT_TYPES)
    }
    pub fn decode_value(v: Value) -> Result<Option<Self>, DecodeError> {
        decode_value(v, CLIENT_TYPES)
    }
    pub fn to_value(&self) -> Value {
        encode(self)
    }
    pub fn encode(&self) -> String {
        self.to_value().to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixtures(kind: &str) -> Vec<(String, Value)> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/protocol").join(kind);
        let mut out: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .map(|p| {
                let name = p.file_name().unwrap().to_string_lossy().into_owned();
                (name, serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap())
            })
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        assert!(!out.is_empty());
        out
    }

    /// Whether this client knows the fixture's message type. The others (design 04: workspace,
    /// term.*, ack) are for the phone; this client must ignore them.
    fn known(name: &str, json: &Value) -> bool {
        let t = json["t"].as_str().unwrap_or_default();
        if name.starts_with("client.") { CLIENT_TYPES.contains(&t) } else { HOST_TYPES.contains(&t) }
    }

    #[test]
    fn accepts_and_reencodes_every_valid_fixture() {
        for (name, json) in fixtures("valid") {
            let decoded = if name.starts_with("client.") {
                ClientMessage::decode_value(json.clone()).unwrap_or_else(|e| panic!("{name}: {e}")).map(|m| m.to_value())
            } else {
                HostMessage::decode_value(json.clone()).unwrap_or_else(|e| panic!("{name}: {e}")).map(|m| m.to_value())
            };
            match decoded {
                Some(again) => assert_eq!(again, json, "{name} re-encodes to equal JSON"),
                None => assert!(!known(&name, &json), "{name} is a known type but decoded to nothing"),
            }
        }
    }

    #[test]
    fn rejects_every_invalid_fixture() {
        for (name, json) in fixtures("invalid") {
            let r = if name.starts_with("client.") {
                ClientMessage::decode_value(json.clone()).map(|m| m.is_some())
            } else {
                HostMessage::decode_value(json.clone()).map(|m| m.is_some())
            };
            // A type this client does not know is ignored, valid or not, unless its version is wrong.
            if !known(&name, &json) && json["v"] == 1 {
                assert_eq!(r, Ok(false), "{name} is unknown here and must be ignored");
            } else {
                assert!(r.is_err(), "{name} must be rejected, got {r:?}");
            }
        }
    }

    #[test]
    fn ignores_the_herdr_client_messages() {
        for t in ["workspace", "workspace.patch", "ack", "term.attached", "term.closed"] {
            assert_eq!(HostMessage::decode(&format!(r#"{{"v":1,"t":"{t}","rev":1}}"#)), Ok(None), "{t}");
        }
    }

    #[test]
    fn ignores_unknown_types_and_fields() {
        assert_eq!(HostMessage::decode(r#"{"v":1,"t":"future.thing","x":1}"#), Ok(None));
        let m = HostMessage::decode(r#"{"v":1,"t":"lines","lines":[],"extra":true}"#).unwrap();
        assert_eq!(m, Some(HostMessage::Lines { lines: vec![] }));
    }

    #[test]
    fn rejects_oversized_messages() {
        let big = format!(r#"{{"v":1,"t":"lines","lines":[],"pad":"{}"}}"#, "x".repeat(MAX_MESSAGE_BYTES));
        assert!(HostMessage::decode(&big).is_err());
    }
}
