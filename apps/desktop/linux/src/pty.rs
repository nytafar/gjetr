//! A program of this machine in a terminal, for the probe: any engine, no host.
use std::ffi::CString;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::rc::Rc;
use std::sync::Arc;

use gjetr_terminal::{Event, Grid, Terminal};
use gtk::{gio, glib};

fn size(g: Grid) -> libc::winsize {
    libc::winsize { ws_col: g.cols.max(2), ws_row: g.rows.max(2), ws_xpixel: 0, ws_ypixel: 0 }
}

/// Runs `argv` in the terminal; `ended` when the program is done.
pub fn run(term: Rc<dyn Terminal>, argv: &[String], ended: impl Fn() + 'static) -> std::io::Result<()> {
    let args: Vec<CString> = argv.iter().map(|a| CString::new(a.as_str())).collect::<Result<_, _>>()?;
    let env: Vec<CString> = std::env::vars()
        .filter(|(k, _)| !["TERM", "COLORTERM", "GSK_RENDERER"].contains(&k.as_str()) && !k.starts_with("HERDR"))
        .chain([("TERM".into(), "xterm-256color".into()), ("COLORTERM".into(), "truecolor".into())])
        .filter_map(|(k, v)| CString::new(format!("{k}={v}")).ok())
        .collect();
    let list = |v: &[CString]| v.iter().map(|s| s.as_ptr()).chain([std::ptr::null()]).collect::<Vec<_>>();
    let (argp, envp) = (list(&args), list(&env));
    let mut fd = -1;
    // The child only calls execvpe and _exit, which are safe after a fork.
    let pid = unsafe { libc::forkpty(&mut fd, std::ptr::null_mut(), std::ptr::null(), &size(term.grid())) };
    if pid < 0 {
        return Err(std::io::Error::last_os_error());
    }
    if pid == 0 {
        unsafe {
            libc::execvpe(argp[0], argp.as_ptr(), envp.as_ptr());
            libc::_exit(127);
        }
    }
    let file = Arc::new(std::fs::File::from(unsafe { OwnedFd::from_raw_fd(fd) }));
    let out = file.clone();
    term.on_event(Box::new(move |e| match e {
        Event::Keys(b) | Event::Reply(b) => drop((&*out).write_all(b)),
        Event::Grid(g) => {
            unsafe { libc::ioctl(out.as_raw_fd(), libc::TIOCSWINSZ, &size(g)) };
        }
        _ => {}
    }));
    glib::spawn_future_local(async move {
        loop {
            let from = file.clone();
            let read = gio::spawn_blocking(move || {
                let mut buf = vec![0; 64 * 1024];
                let n = (&*from).read(&mut buf).unwrap_or(0);
                buf.truncate(n);
                buf
            });
            // On Linux the read fails when the program has gone.
            match read.await {
                Ok(b) if !b.is_empty() => term.feed(&b),
                _ => break,
            }
        }
        unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) };
        ended();
    });
    Ok(())
}
