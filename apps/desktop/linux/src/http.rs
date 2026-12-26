//! A speech service's request from the session page (design 12), made from here: no CORS in the way. The page
//! holds the keys; this only carries it. https only, GET and POST, an answer of at most 24 MB, and no redirect to
//! another site: the key is meant for the one it was sent to.
use gjetr_core::Answer;
use gtk::glib;
use serde_json::{Value, json};
use soup::prelude::*;

const MAX_BYTES: usize = 24 * 1024 * 1024;
const REDIRECTS: usize = 5;

fn refused(message: impl Into<String>) -> Answer {
    Answer { code: Some("refused".into()), body: json!({"message": message.into()}).to_string() }
}

async fn send(session: &soup::Session, o: &Value) -> Result<Value, Answer> {
    let text = |name: &str| o[name].as_str();
    let mut url = text("url").ok_or_else(|| refused("A request without a url."))?.to_owned();
    let method = text("method").unwrap_or("GET");
    if !matches!(method, "GET" | "POST") {
        return Err(refused("Only GET and POST."));
    }
    for _ in 0..REDIRECTS {
        let uri = glib::Uri::parse(&url, glib::UriFlags::NONE).map_err(|_| refused("Not an address."))?;
        if uri.scheme() != "https" {
            return Err(refused("Only https."));
        }
        let m = soup::Message::from_uri(method, &uri);
        m.set_flags(soup::MessageFlags::NO_REDIRECT);
        let headers = m.request_headers().expect("a new message has headers");
        for (name, value) in o["headers"].as_object().into_iter().flatten() {
            if let Some(v) = value.as_str() {
                headers.replace(name, v);
            }
        }
        if method == "POST" {
            let body = glib::base64_decode(text("body").unwrap_or_default());
            m.set_request_body_from_bytes(text("contentType"), Some(&glib::Bytes::from_owned(body)));
        }
        let failed = |e: glib::Error| Answer { code: Some("unreachable".into()), body: json!({"message": e.message()}).to_string() };
        let answer = session.send_future(&m, glib::Priority::DEFAULT).await.map_err(failed)?;
        let status = m.status_code();
        if let (300..400, Some(to)) = (status, m.response_headers().and_then(|h| h.one("Location"))) {
            let next = uri.parse_relative(&to, glib::UriFlags::NONE).map_err(|_| refused("Not an address."))?;
            if (next.scheme(), next.host(), next.port()) != (uri.scheme(), uri.host(), uri.port()) {
                return Err(refused("It sent the request on to another site."));
            }
            url = next.to_str().into();
            continue;
        }
        let mut bytes = vec![];
        loop {
            let part = answer.read_bytes_future(256 * 1024, glib::Priority::DEFAULT).await.map_err(failed)?;
            if part.is_empty() {
                break;
            }
            bytes.extend_from_slice(&part);
            if bytes.len() > MAX_BYTES {
                return Err(refused("The answer is too big."));
            }
        }
        return Ok(if o["binary"] == true && (200..300).contains(&status) {
            json!({"status": status, "text": "", "bytes": glib::base64_encode(&bytes).as_str()})
        } else {
            json!({"status": status, "text": String::from_utf8_lossy(&bytes)})
        });
    }
    Err(refused("Redirected too many times."))
}

pub fn fetch(body: Value, then: impl FnOnce(Answer) + 'static) {
    thread_local!(static SESSION: soup::Session = soup::Session::builder().timeout(120).build());
    let session = SESSION.with(Clone::clone);
    glib::spawn_future_local(async move {
        then(send(&session, &body).await.map_or_else(|no| no, |yes| Answer { code: None, body: yes.to_string() }));
    });
}
