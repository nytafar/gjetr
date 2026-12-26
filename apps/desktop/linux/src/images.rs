//! A session's images as the pages ask for them (ADR-0018): `/gjetr-image/<sessionKey>/<record>/<index>` on the
//! pages' own origin, answered with bytes from the host (`session.readImage`) and kept for a while. As
//! ios/Core/Sources/HostImages.swift.
use std::collections::HashMap;

use gjetr_core::{Answer, AskId};
use gtk::glib;
use serde_json::{Value, json};

const PREFIX: &str = "/gjetr-image/";
const KEPT_BYTES: usize = 32 * 1024 * 1024;
/// What a transcript holds. Nothing else is served on the pages' origin: not SVG, which can carry script.
const TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

#[derive(Clone)]
pub struct Image {
    pub mime: &'static str,
    pub bytes: glib::Bytes,
}

/// The request for the image a path names, still encoded; none for a malformed one.
fn request(path: &str) -> Option<Value> {
    let parts: Vec<&str> = path.strip_prefix(PREFIX)?.split('/').collect();
    let [key, record, index] = parts[..] else { return None };
    let part = |s: &str| {
        let s = glib::Uri::unescape_string(s, None::<&str>)?;
        (1..=200).contains(&s.encode_utf16().count()).then(|| s.to_string())
    };
    let index = index.parse::<u32>().ok().filter(|i| *i < 1_000_000 && index.bytes().all(|b| b.is_ascii_digit()))?;
    Some(json!({"t": "session.readImage", "sessionKey": part(key)?, "record": part(record)?, "index": index}))
}

fn read(a: &Answer) -> Option<Image> {
    let o: Value = serde_json::from_str(&a.body).ok().filter(|_| a.code.is_none())?;
    let said = o["mediaType"].as_str()?.to_lowercase();
    let said = said.split(';').next()?.trim();
    let said = if said == "image/jpg" { "image/jpeg" } else { said };
    let mime = TYPES.into_iter().find(|t| *t == said)?;
    let bytes = glib::base64_decode(o["data"].as_str()?);
    (!bytes.is_empty()).then(|| Image { mime, bytes: glib::Bytes::from_owned(bytes) })
}

/// The images asked for and those kept. `T` is whoever waits for one.
pub struct Images<T> {
    /// The latest used last.
    kept: Vec<(String, Image)>,
    asked: HashMap<AskId, String>,
    waiting: HashMap<String, Vec<T>>,
}

impl<T> Default for Images<T> {
    fn default() -> Self {
        Images { kept: vec![], asked: HashMap::new(), waiting: HashMap::new() }
    }
}

/// What to do for one who asks.
pub enum Get<T> {
    Here(T, Image),
    /// Ask the host this, and say which question it was ([`Images::asked`]).
    Ask(Value),
    /// The host has been asked already.
    Wait,
    No(T),
}

impl<T> Images<T> {
    pub fn get(&mut self, path: &str, who: T) -> Get<T> {
        if let Some(i) = self.kept.iter().position(|k| k.0 == path) {
            let k = self.kept.remove(i);
            self.kept.push(k.clone());
            return Get::Here(who, k.1);
        }
        let Some(body) = request(path) else { return Get::No(who) };
        let waiting = self.waiting.entry(path.into()).or_default();
        waiting.push(who);
        if waiting.len() == 1 { Get::Ask(body) } else { Get::Wait }
    }

    pub fn asked(&mut self, path: &str, id: AskId) {
        self.asked.insert(id, path.into());
    }

    /// The host's answer: the image, and who waited for it. None when it was no question of ours. One it cannot give
    /// is not remembered, so a later ask tries again.
    pub fn answer(&mut self, id: AskId, a: &Answer) -> Option<(Option<Image>, Vec<T>)> {
        let path = self.asked.remove(&id)?;
        let who = self.waiting.remove(&path).unwrap_or_default();
        let image = read(a);
        if let Some(i) = image.clone().filter(|i| i.bytes.len() <= KEPT_BYTES) {
            self.kept.push((path, i));
            while self.kept.iter().map(|k| k.1.bytes.len()).sum::<usize>() > KEPT_BYTES {
                self.kept.remove(0);
            }
        }
        Some((image, who))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_answers() {
        let ask = request("/gjetr-image/claude%2Fabc%20d/rec-1/2").unwrap();
        assert_eq!(ask, json!({"t": "session.readImage", "sessionKey": "claude/abc d", "record": "rec-1", "index": 2}));
        for bad in
            ["/gjetr-image/a/b", "/gjetr-image/a/b/c", "/gjetr-image//b/1", "/gjetr-image/a/b/+1", "/other/a/b/1", "/gjetr-image/a/b/1/2"]
        {
            assert_eq!(request(bad), None, "{bad}");
        }
        let say = |mime: &str, data: &str| read(&Answer { code: None, body: json!({"mediaType": mime, "data": data}).to_string() });
        assert_eq!(say("image/JPG; q=1", "aGVp").map(|i| (i.mime, i.bytes.to_vec())), Some(("image/jpeg", b"hei".to_vec())));
        assert!(say("image/svg+xml", "aGVp").is_none() && say("image/png", "").is_none());
    }
}
