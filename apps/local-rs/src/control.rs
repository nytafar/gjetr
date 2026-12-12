//! The local control socket: one NDJSON request per connection, one reply line, then close.
//! The contract shared with the Electron client and used by `gjetr-live toggle|dial|hangup|ptt|
//! status`, the herdr mod and the tests:
//!
//! request  `{"cmd": "toggle"|"dial", "line"?}` | `{"cmd": "hangup"|"status"}` | `{"cmd": "ptt", "down": bool}`
//!          | `{"cmd": "levels"}` | `{"cmd": "quit"}`
//! reply    `{"ok": true, "state": ClientState}` | `{"ok": false, "error": string, "state"?}`
//!          (`levels`: `{"ok": true, inEnergy, outEnergy, inBytes, outBytes, dataEvents, pc}`)

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Status,
    Dial(Option<String>),
    Toggle(Option<String>),
    Hangup,
    Ptt { down: bool },
    Levels,
    Quit,
}

impl Command {
    pub fn parse(v: &Value) -> Result<Command, &'static str> {
        let line = || v.get("line").and_then(Value::as_str).map(str::to_owned);
        Ok(match v.get("cmd").and_then(Value::as_str) {
            Some("status") => Command::Status,
            Some("dial") => Command::Dial(line()),
            Some("toggle") => Command::Toggle(line()),
            Some("hangup") => Command::Hangup,
            Some("ptt") => Command::Ptt { down: v.get("down").and_then(Value::as_bool).ok_or("ptt needs down")? },
            Some("levels") => Command::Levels,
            Some("quit") => Command::Quit,
            _ => return Err("unknown command"),
        })
    }
}

pub struct Request {
    pub command: Command,
    pub reply: oneshot::Sender<Value>,
}

/// Removes the socket file when dropped.
pub struct Served {
    path: PathBuf,
}
impl Drop for Served {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Listens on `path`. Refuses when another local-mode client already answers there.
pub async fn serve(path: &Path, tx: mpsc::UnboundedSender<Request>) -> Result<Served> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
    }
    if UnixStream::connect(path).await.is_ok() {
        bail!("local mode is already running ({} answers)", path.display());
    }
    let _ = std::fs::remove_file(path);
    let listener = UnixListener::bind(path).with_context(|| format!("listen on {}", path.display()))?;
    tokio::spawn(async move {
        while let Ok((sock, _)) = listener.accept().await {
            let tx = tx.clone();
            tokio::spawn(async move {
                let _ = handle(sock, tx).await;
            });
        }
    });
    Ok(Served { path: path.to_owned() })
}

async fn handle(sock: UnixStream, tx: mpsc::UnboundedSender<Request>) -> Result<()> {
    let (r, mut w) = sock.into_split();
    let mut line = String::new();
    BufReader::new(r).read_line(&mut line).await?;
    let reply = match serde_json::from_str::<Value>(line.trim()) {
        Err(_) => json!({"ok": false, "error": "bad request"}),
        Ok(v) => match Command::parse(&v) {
            Err(e) => json!({"ok": false, "error": e}),
            Ok(command) => {
                let (reply, rx) = oneshot::channel();
                tx.send(Request { command, reply })?;
                rx.await.unwrap_or_else(|_| json!({"ok": false, "error": "local mode is stopping"}))
            }
        },
    };
    w.write_all(format!("{reply}\n").as_bytes()).await?;
    w.shutdown().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_command_contract() {
        let p = |s: &str| Command::parse(&serde_json::from_str(s).unwrap());
        assert_eq!(p(r#"{"cmd":"toggle"}"#), Ok(Command::Toggle(None)));
        assert_eq!(p(r#"{"cmd":"dial","line":"hc:t7"}"#), Ok(Command::Dial(Some("hc:t7".into()))));
        assert_eq!(p(r#"{"cmd":"ptt","down":false}"#), Ok(Command::Ptt { down: false }));
        assert_eq!(p(r#"{"cmd":"hangup"}"#), Ok(Command::Hangup));
        assert_eq!(p(r#"{"cmd":"levels"}"#), Ok(Command::Levels));
        assert_eq!(p(r#"{"cmd":"nope"}"#), Err("unknown command"));
    }
}
