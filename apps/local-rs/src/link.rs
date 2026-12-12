//! The WebSocket link to the host (design 02, 4.7): an endpoint is `ws://host:port/v1#<token>`;
//! the first frame is `{auth, device}`, answered by `{ok, deviceId}` or `{ok: false, error}`.
//! Then protocol messages, one per text frame. The host pings; tungstenite answers.

use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::protocol::HostMessage;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub enum LinkEvent {
    Message(HostMessage),
    Closed(String),
}

/// An open, authorized link. Dropping `tx` closes it.
pub struct Link {
    pub tx: mpsc::UnboundedSender<String>,
    pub rx: mpsc::UnboundedReceiver<LinkEvent>,
}

pub struct Endpoint {
    pub url: String,
    pub token: String,
}

pub fn parse_endpoint(endpoint: &str) -> Result<Endpoint> {
    let (url, token) = endpoint.split_once('#').ok_or_else(|| anyhow!("endpoint has no token (#...)"))?;
    let token = percent_decode(token)?;
    let scheme_ok =
        url.split_once("://").is_some_and(|(s, _)| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)));
    if !scheme_ok || token.is_empty() {
        bail!("bad endpoint {url}");
    }
    if !url.starts_with("ws://") && !url.starts_with("wss://") {
        bail!("unsupported endpoint scheme in {url} (this client speaks ws)");
    }
    Ok(Endpoint { url: url.to_owned(), token })
}

fn percent_decode(s: &str) -> Result<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or_else(|| anyhow!("bad escape in token"))?;
            out.push(u8::from_str_radix(hex, 16).context("bad escape in token")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).context("token is not UTF-8")
}

pub async fn connect(endpoint: &str, kind: &str, name: &str) -> Result<Link> {
    tokio::time::timeout(CONNECT_TIMEOUT, connect_inner(endpoint, kind, name)).await.map_err(|_| anyhow!("connect timeout"))?
}

async fn connect_inner(endpoint: &str, kind: &str, name: &str) -> Result<Link> {
    let ep = parse_endpoint(endpoint)?;
    let (mut ws, _) = tokio_tungstenite::connect_async(ep.url.as_str()).await.context("websocket")?;
    ws.send(Message::text(json!({"auth": ep.token, "device": {"kind": kind, "name": name}}).to_string())).await?;
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(t))) => {
                let reply: serde_json::Value = serde_json::from_str(&t).context("bad auth reply")?;
                if reply["ok"] == true {
                    break;
                }
                bail!("auth refused: {}", reply["error"].as_str().unwrap_or("?"));
            }
            Some(Ok(Message::Close(f))) => bail!("closed during connect: {}", f.map(|f| f.reason.to_string()).unwrap_or_default()),
            Some(Ok(_)) => continue,
            Some(Err(e)) => return Err(e.into()),
            None => bail!("closed during connect"),
        }
    }
    let (mut sink, mut stream) = ws.split();
    let (tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let (ev_tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                out = out_rx.recv() => match out {
                    Some(text) => if sink.send(Message::text(text)).await.is_err() { break },
                    None => {
                        let _ = sink.send(Message::Close(None)).await;
                        let _ = ev_tx.send(LinkEvent::Closed("closed".into()));
                        return;
                    }
                },
                frame = stream.next() => match frame {
                    Some(Ok(Message::Text(t))) => {
                        // An invalid host message is ignored: nothing to answer.
                        if let Ok(Some(m)) = HostMessage::decode(&t) {
                            let _ = ev_tx.send(LinkEvent::Message(m));
                        }
                    }
                    Some(Ok(Message::Close(f))) => {
                        let _ = ev_tx.send(LinkEvent::Closed(f.map(|f| f.reason.to_string()).unwrap_or_else(|| "closed".into())));
                        return;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(e)) => {
                        let _ = ev_tx.send(LinkEvent::Closed(e.to_string()));
                        return;
                    }
                    None => break,
                },
            }
        }
        let _ = ev_tx.send(LinkEvent::Closed("connection lost".into()));
    });
    Ok(Link { tx, rx })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_endpoints() {
        let ep = parse_endpoint("ws://127.0.0.1:7421/v1#a%2Bb").unwrap();
        assert_eq!(ep.url, "ws://127.0.0.1:7421/v1");
        assert_eq!(ep.token, "a+b");
        assert!(parse_endpoint("ws://127.0.0.1:7421/v1").is_err());
        assert!(parse_endpoint("ws://x/v1#").is_err());
        assert!(parse_endpoint("relay://x#t").is_err());
    }
}
