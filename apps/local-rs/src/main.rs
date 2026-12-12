//! `gjetr-live-local`: local mode with this machine's mic and speaker (Rust client).

use std::path::PathBuf;

use anyhow::{Result, anyhow, bail};
use gjetr_live_local::audio::Source;
use gjetr_live_local::driver::{self, EndpointSource, Event, Options};
use gjetr_live_local::paths;
use tokio::sync::mpsc;

const HELP: &str = "gjetr-live-local: local mode (Rust client) with this machine's mic and speaker

  --endpoint E      host endpoint (default: $GJETR_LIVE_ENDPOINT, else the host's local.endpoint)
  --socket PATH     control socket (default: <runtime dir>/local.sock)
  --name NAME       device name shown by the host (default: local)
  --autodial LINE   dial this line once connected
  --key ACCEL       global toggle key, macOS only (default there: Control+Alt+Space)
  --input NAME      mic whose name contains NAME (default: the system default)
  --output NAME     speaker whose name contains NAME (default: the system default)
  --fake-audio WAV  use a WAV file as the mic and play nothing (tests)
  --list-devices    print audio devices and exit

Control it with `gjetr-live toggle|dial|hangup|ptt|status`.";

struct Args {
    opts: Options,
    key: Option<String>,
}

fn parse(mut argv: impl Iterator<Item = String>) -> Result<Option<Args>> {
    let mut endpoint = None;
    let mut socket = None;
    let mut name = None;
    let mut autodial = None;
    let mut key = None;
    let mut input = None;
    let mut output = None;
    let mut fake = None;
    while let Some(a) = argv.next() {
        let mut val = || argv.next().ok_or_else(|| anyhow!("{a} needs a value"));
        match a.as_str() {
            "--endpoint" => endpoint = Some(val()?),
            "--socket" => socket = Some(PathBuf::from(val()?)),
            "--name" => name = Some(val()?),
            "--autodial" => autodial = Some(val()?),
            "--key" => key = Some(val()?),
            "--input" => input = Some(val()?),
            "--output" => output = Some(val()?),
            "--fake-audio" => fake = Some(PathBuf::from(val()?)),
            "--list-devices" => {
                list_devices()?;
                return Ok(None);
            }
            "-h" | "--help" => {
                println!("{HELP}");
                return Ok(None);
            }
            "--version" => {
                println!("{}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            "--sim" | "--show" | "--as-local" => bail!("{a} is for the Electron client: `gjetr-live local --electron {a} ...`"),
            other => bail!("unknown argument {other}\n\n{HELP}"),
        }
    }
    let dir = paths::runtime_dir();
    let endpoint = match endpoint.or_else(|| std::env::var("GJETR_LIVE_ENDPOINT").ok().filter(|e| !e.is_empty())) {
        Some(e) => EndpointSource::Fixed(e),
        None => EndpointSource::File(dir.join("local.endpoint")),
    };
    let audio = match fake {
        Some(wav) => Source::Wav(wav),
        None => Source::Devices { input, output },
    };
    if cfg!(target_os = "macos") && key.is_none() {
        key = Some("Control+Alt+Space".into());
    }
    Ok(Some(Args {
        opts: Options {
            endpoint,
            socket: socket.unwrap_or_else(|| dir.join("local.sock")),
            name: name.unwrap_or_else(|| "local".into()),
            audio,
            autodial,
        },
        key,
    }))
}

fn list_devices() -> Result<()> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    let name = |d: &cpal::Device| d.description().map(|n| n.to_string()).unwrap_or_else(|_| "?".into());
    for d in host.input_devices()? {
        println!("input   {}", name(&d));
    }
    for d in host.output_devices()? {
        println!("output  {}", name(&d));
    }
    Ok(())
}

fn main() {
    let args = match parse(std::env::args().skip(1)) {
        Ok(Some(a)) => a,
        Ok(None) => return,
        Err(e) => {
            eprintln!("{e:#}");
            std::process::exit(2);
        }
    };
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let (tx, rx) = mpsc::unbounded_channel::<Event>();
    let code = run(rt, args, tx, rx);
    std::process::exit(code);
}

#[cfg(not(target_os = "macos"))]
fn run(rt: tokio::runtime::Runtime, args: Args, tx: mpsc::UnboundedSender<Event>, rx: mpsc::UnboundedReceiver<Event>) -> i32 {
    if args.key.is_some() {
        eprintln!("--key works on macOS only; bind `gjetr-live toggle` in your window manager instead");
    }
    exit_code(rt.block_on(driver::run(args.opts, tx, rx)))
}

/// macOS: the global key needs the main thread's event loop, so local mode runs beside it.
#[cfg(target_os = "macos")]
fn run(rt: tokio::runtime::Runtime, args: Args, tx: mpsc::UnboundedSender<Event>, rx: mpsc::UnboundedReceiver<Event>) -> i32 {
    let _key = args.key.as_deref().and_then(|k| match gjetr_live_local::hotkey::register(k, tx.clone()) {
        Ok(h) => Some(h),
        Err(e) => {
            eprintln!("could not register {k}: {e:#}");
            None
        }
    });
    std::thread::spawn(move || {
        let code = exit_code(rt.block_on(driver::run(args.opts, tx, rx)));
        std::process::exit(code);
    });
    gjetr_live_local::hotkey::run_main_loop();
    0
}

fn exit_code(r: Result<()>) -> i32 {
    match r {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e:#}");
            1
        }
    }
}
