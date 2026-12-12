//! The I/O shell around `Session`: one task owns the session and carries out its outputs
//! (WebSocket link, media peer), feeds it events, and answers control-socket requests.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::audio::Source;
use crate::control::{self, Command, Request};
use crate::link::{self, LinkEvent};
use crate::peer::{Peer, PeerEvent, Shared};
use crate::protocol::{AppInfo, Id, Sdp};
use crate::session::{MediaCommand, Output, Session};

/// How long a dial reply waits for the media offer.
const DIAL_REPLY_WAIT: Duration = Duration::from_secs(15);
const DEFAULT_LINE: &str = "cos";

pub enum EndpointSource {
    /// Given on the command line or in the environment.
    Fixed(String),
    /// The host's `local.endpoint` file, read again before every connect.
    File(PathBuf),
}

impl EndpointSource {
    fn read(&self) -> Result<String> {
        match self {
            EndpointSource::Fixed(e) => Ok(e.clone()),
            EndpointSource::File(p) => std::fs::read_to_string(p).map(|s| s.trim().to_owned()).map_err(|_| {
                anyhow::anyhow!("no endpoint: start `gjetr-live serve` first, or pass --endpoint (looked in {})", p.display())
            }),
        }
    }
}

pub struct Options {
    pub endpoint: EndpointSource,
    pub socket: PathBuf,
    pub name: String,
    pub audio: Source,
    pub autodial: Option<String>,
}

pub enum Event {
    Link {
        generation: u64,
        event: LinkEvent,
    },
    LinkOpened {
        generation: u64,
        tx: mpsc::UnboundedSender<String>,
    },
    LinkFailed {
        generation: u64,
        error: String,
    },
    Peer {
        call_id: Id,
        event: PeerEvent,
    },
    Control(Request),
    /// The global toggle key.
    Toggle,
    Stop,
}

struct PendingDial {
    call_id: Id,
    reply: oneshot::Sender<Value>,
    until: Instant,
}

struct Driver {
    opts: Options,
    session: Session,
    events: mpsc::UnboundedSender<Event>,
    generation: u64,
    link: Option<mpsc::UnboundedSender<String>>,
    peer: Option<(Id, Peer)>,
    shared: Arc<Mutex<Shared>>,
    pending: Vec<PendingDial>,
    autodial: Option<String>,
    quitting: bool,
}

/// Runs local mode until `quit`, SIGINT/SIGTERM or an `Event::Stop`. Prints `control <socket>`
/// once the socket is listening (tests and the herdr mod wait for it).
pub async fn run(opts: Options, events: mpsc::UnboundedSender<Event>, mut rx: mpsc::UnboundedReceiver<Event>) -> Result<()> {
    opts.endpoint.read()?; // fail early without a host
    let (ctl_tx, mut ctl_rx) = mpsc::unbounded_channel();
    let _served = control::serve(&opts.socket, ctl_tx).await?;
    {
        let ev = events.clone();
        tokio::spawn(async move {
            while let Some(r) = ctl_rx.recv().await {
                let _ = ev.send(Event::Control(r));
            }
        });
    }
    spawn_signals(events.clone());
    println!("control {}", opts.socket.display());

    let session = Session::new(AppInfo { name: "gjetr-live-local-rs".into(), version: env!("CARGO_PKG_VERSION").into() }, Box::new(new_id));
    let autodial = opts.autodial.clone();
    let mut d = Driver {
        opts,
        session,
        events,
        generation: 0,
        link: None,
        peer: None,
        shared: Arc::new(Mutex::new(Shared::default())),
        pending: vec![],
        autodial,
        quitting: false,
    };
    loop {
        d.carry_out();
        d.settle_dials(Instant::now());
        if d.quitting {
            break;
        }
        let wake = [d.session.poll_timeout(), d.pending.iter().map(|p| p.until).min()].into_iter().flatten().min();
        tokio::select! {
            ev = rx.recv() => match ev {
                Some(ev) => d.handle(ev),
                None => break,
            },
            _ = sleep_until(wake) => d.session.handle_timeout(Instant::now()),
        }
    }
    // Hang up and let the call.end reach the host before the link drops.
    d.session.hang_up();
    d.carry_out();
    tokio::time::sleep(Duration::from_millis(100)).await;
    Ok(())
}

async fn sleep_until(t: Option<Instant>) {
    match t {
        Some(t) => tokio::time::sleep_until(t.into()).await,
        None => std::future::pending().await,
    }
}

fn new_id() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("{t:x}-{:08x}", fastrand::u32(..))
}

fn spawn_signals(events: mpsc::UnboundedSender<Event>) {
    tokio::spawn(async move {
        let mut term = match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(s) => s,
            Err(_) => return,
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
        let _ = events.send(Event::Stop);
    });
}

impl Driver {
    fn handle(&mut self, ev: Event) {
        let now = Instant::now();
        match ev {
            Event::LinkOpened { generation, tx } if generation == self.generation => {
                self.link = Some(tx);
                self.session.link_opened();
            }
            Event::LinkFailed { generation, error } if generation == self.generation => {
                eprintln!("link: {error}");
                self.session.link_failed(now);
            }
            Event::Link { generation, event } if generation == self.generation => match event {
                LinkEvent::Message(m) => {
                    self.session.receive(m);
                    if self.session.state().link == crate::session::LinkStatus::Up
                        && let Some(line) = self.autodial.take()
                    {
                        self.dial(line, None);
                    }
                }
                LinkEvent::Closed(reason) => {
                    eprintln!("link closed: {reason}");
                    self.link = None;
                    self.session.link_closed(now);
                }
            },
            Event::LinkOpened { .. } | Event::LinkFailed { .. } | Event::Link { .. } => {}
            Event::Peer { call_id, event } => match event {
                PeerEvent::Offer(Ok(sdp)) => match Sdp::try_from(sdp) {
                    Ok(sdp) => self.session.media_offered(&call_id, sdp),
                    Err(e) => self.session.media_offer_failed(&call_id, e),
                },
                PeerEvent::Offer(Err(e)) => self.session.media_offer_failed(&call_id, e),
                PeerEvent::State(s) => self.session.media_state(&call_id, s),
                PeerEvent::AcceptFailed(e) => self.session.media_accept_failed(&call_id, e),
            },
            Event::Control(Request { command, reply }) => self.command(command, reply),
            Event::Toggle => self.command(Command::Toggle(None), oneshot::channel().0),
            Event::Stop => self.quitting = true,
        }
    }

    fn command(&mut self, command: Command, reply: oneshot::Sender<Value>) {
        let has_call = self.session.state().call.is_some();
        match command {
            Command::Status => self.reply_state(reply),
            Command::Dial(line) => self.dial(line.unwrap_or_else(|| DEFAULT_LINE.into()), Some(reply)),
            Command::Toggle(_) if has_call => {
                self.session.hang_up();
                self.reply_state(reply);
            }
            Command::Toggle(line) => self.dial(line.unwrap_or_else(|| DEFAULT_LINE.into()), Some(reply)),
            Command::Hangup => {
                self.session.hang_up();
                self.reply_state(reply);
            }
            Command::Ptt { down: true } if !has_call => self.dial(DEFAULT_LINE.into(), Some(reply)),
            Command::Ptt { down } => {
                if has_call {
                    self.session.set_muted(!down);
                }
                self.reply_state(reply);
            }
            Command::Levels => {
                let sh = self.shared.lock().unwrap();
                let mut v = serde_json::to_value(sh.levels).unwrap_or_default();
                v["ok"] = json!(true);
                v["pc"] = json!(sh.state);
                let _ = reply.send(v);
            }
            Command::Quit => {
                self.quitting = true;
                self.reply_state(reply);
            }
        }
    }

    fn dial(&mut self, line: String, reply: Option<oneshot::Sender<Value>>) {
        let result = Id::try_from(line).map_err(|e| e.to_string()).and_then(|line| self.session.dial(line).map_err(|e| e.to_string()));
        match (result, reply) {
            (Ok(call_id), Some(reply)) => self.pending.push(PendingDial { call_id, reply, until: Instant::now() + DIAL_REPLY_WAIT }),
            (Ok(_), None) => {}
            (Err(e), Some(reply)) => {
                let _ = reply.send(json!({"ok": false, "error": e, "state": self.session.state()}));
            }
            (Err(e), None) => eprintln!("dial: {e}"),
        }
    }

    /// A dial is answered once its offer is out (or the call ended trying).
    fn settle_dials(&mut self, now: Instant) {
        let state = self.session.state().clone();
        let current = state.call.as_ref().map(|c| c.call_id.clone());
        let waiting = self.session.awaiting_offer();
        let mut keep = vec![];
        for p in self.pending.drain(..) {
            let ours = current.as_deref() == Some(p.call_id.as_str());
            if ours && waiting && p.until > now {
                keep.push(p);
            } else if ours || state.last_error.is_none() {
                let _ = p.reply.send(json!({"ok": true, "state": state}));
            } else {
                let err = state.last_error.as_ref().map(|e| e.message.clone()).unwrap_or_default();
                let _ = p.reply.send(json!({"ok": false, "error": err, "state": state}));
            }
        }
        self.pending = keep;
    }

    fn reply_state(&self, reply: oneshot::Sender<Value>) {
        let _ = reply.send(json!({"ok": true, "state": self.session.state()}));
    }

    fn carry_out(&mut self) {
        while let Some(out) = self.session.poll_output() {
            match out {
                Output::Connect => self.connect(),
                Output::Send(m) => {
                    if let Some(tx) = &self.link {
                        let _ = tx.send(m.encode());
                    }
                }
                Output::Media(MediaCommand::Open { call_id, plan }) => {
                    if let Some((_, old)) = self.peer.take() {
                        old.close();
                    }
                    *self.shared.lock().unwrap() = Shared::default();
                    let (tx, mut rx) = mpsc::unbounded_channel();
                    let events = self.events.clone();
                    let id = call_id.clone();
                    tokio::spawn(async move {
                        while let Some(event) = rx.recv().await {
                            let _ = events.send(Event::Peer { call_id: id.clone(), event });
                        }
                    });
                    let peer = Peer::start(plan, self.opts.audio.clone(), tx, self.shared.clone());
                    self.peer = Some((call_id, peer));
                }
                Output::Media(MediaCommand::Accept { call_id, sdp }) => {
                    if let Some((_, p)) = self.peer.as_ref().filter(|(id, _)| *id == call_id) {
                        p.accept(sdp.as_str().to_owned());
                    }
                }
                Output::Media(MediaCommand::Mute { call_id, muted }) => {
                    if let Some((_, p)) = self.peer.as_ref().filter(|(id, _)| *id == call_id) {
                        p.set_muted(muted);
                    }
                }
                Output::Media(MediaCommand::Hold { call_id, held }) => {
                    if let Some((_, p)) = self.peer.as_ref().filter(|(id, _)| *id == call_id) {
                        p.set_held(held);
                    }
                }
                Output::Media(MediaCommand::Close { call_id }) => {
                    if self.peer.as_ref().is_some_and(|(id, _)| *id == call_id)
                        && let Some((_, p)) = self.peer.take()
                    {
                        p.close();
                    }
                }
            }
        }
    }

    fn connect(&mut self) {
        self.generation += 1;
        self.link = None;
        let generation = self.generation;
        let events = self.events.clone();
        let endpoint = self.opts.endpoint.read();
        let name = self.opts.name.clone();
        tokio::spawn(async move {
            let result = match endpoint {
                Ok(e) => link::connect(&e, "local", &name).await,
                Err(e) => Err(e),
            };
            match result {
                Err(e) => {
                    let _ = events.send(Event::LinkFailed { generation, error: format!("{e:#}") });
                }
                Ok(mut l) => {
                    let _ = events.send(Event::LinkOpened { generation, tx: l.tx });
                    while let Some(event) = l.rx.recv().await {
                        let _ = events.send(Event::Link { generation, event });
                    }
                }
            }
        });
    }
}
