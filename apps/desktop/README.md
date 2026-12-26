# Gjetr for Linux

A native Wayland window: Gjetr's pages in WebKitGTK, and a terminal that is not a web page. It talks to the
host on this machine as the desktop apps do. Under construction, on a branch; nothing here is decided.

    sudo pacman -S --needed libghostty-vt webkitgtk-6.0 meson gobject-introspection
    npm run build -w @gjetr/ui        # from the repo root: the pages
    ./setup.sh                        # gtkghostty at a pinned commit, into ~/scratch/linux-client
    ./run.sh                          # --help lists the options

| Ctrl+Shift+ | |
| --- | --- |
| J | the middle: terminal or session page |
| K | the workspace panel, floating over the middle; Escape closes it |
| H / L | the keyboard to the agents panel / to the middle |
| Up / Down | the agent before / after |

Opening an agent's terminal gives it this window's size, as in every Gjetr app.

## Four crates, and what a switch costs

| | Knows | To switch it |
| --- | --- | --- |
| `core` | the host's protocol, the pages' bridge, who is subscribed to what. No socket, clock, thread or window: bytes, text and time go in, and a list of things to do comes out | it is what stays |
| `terminal` | one trait, `Terminal`, and an adapter for each engine | one new file, held to `tests/contract.rs` |
| `call` | a call's media: WebRTC (str0m), Opus, echo cancelling, and the sound through cpal on PipeWire. It does what the core's call (`core/src/call.rs`) says and tells it what happened; no window, no async runtime | another sound host in `audio.rs`; the rest is plain Rust |
| `linux` | the window, the socket, WebKitGTK, the keys | a new shell on Windows or the Mac; `core` and the pages stay |

`core/tests/seams.rs` fails if `core` gets another dependency than `serde_json`, or reaches for a socket.

A call is held to `fixtures/client-scenarios` (`core/tests/call.rs`). `call/tests/loopback.rs` places one with a
WAV file as the microphone against a WebRTC answerer on this machine: no host, no quota, no microphone.

## Terminal engines

- `gtkghostty`, the default: libghostty-vt drawn by GTK and Pango, through
  [gtkghostty](https://github.com/mfat/gtkghostty).
- `ghostty-rs`: Ghostty 1.3.1 ported to Rust, in our fork ([nytafar/ghostty-rs](https://github.com/nytafar/ghostty-rs),
  pinned). It is Ghostty's own terminal surface, fed by us: its picture, and its marking (drag, double and triple
  click, Shift to extend, Ctrl+Alt for a rectangle, Shift over a program that has the mouse), copy and paste
  (Ctrl+Shift+C/V, Ctrl+Insert, Shift+Insert, the middle click, bracketed paste, a question before an unsafe
  paste, OSC 52), the mouse for programs, Ctrl and click on links, search through the trait, the kitty keyboard and the input
  method. Your `~/.config/ghostty/config` counts for what belongs to the terminal (keys, scrolling, the cursor);
  the font, colours and padding are the app's. A flick on the touchpad runs on and dies down.

      GJETR_FEATURES=ghostty-rs ./run.sh --engine ghostty-rs

Each engine is a cargo feature of `gjetr-terminal` and `gjetr-linux`; `gtkghostty` is on by default. Without
libghostty-vt: `cargo build --release -p gjetr-linux --no-default-features --features ghostty-rs`.

## Tests

    . ~/scratch/linux-client/env.sh   # written by setup.sh
    cargo test --features gjetr-linux/ghostty-rs

The rest runs on a screen nobody sees, `./nested.sh start 2800x1800 2` (headless sway; `./nested.sh` lists what
it can do), so it works with the session locked and leaves your windows alone.

- `./keys.sh ghostty gtkghostty ghostty-rs` types into a program and compares what it read.
- `./versus.sh ink|dense|light [seconds] [engine…]` plays the same output in Ghostty and here.
- `./rest.sh <seconds> [options]` is the whole app at rest, web processes included.
- `./run.sh --bench idle|flood|paced|ink|dense|light|echo|correct --no-pages --grid 120x40` prints one JSON line.

`./on-screen.sh` runs a command as a window on your own screen instead. The screen has to be on and unlocked.
`GJETR_LOG=1` writes names and sizes, never content.

## Only a person can tell

1. Type fast in a shell and in Claude Code. Does it feel like Ghostty?
2. The real keyboard, with dead keys and your input method.
3. The touchpad and the wheel, in Claude Code and in a long history.
4. Select with the mouse, copy, paste.
5. Drag the window's edge with the panel open. Does anything trail behind?

## Not here yet

Notifications, usage, images in the pages, dictation and reading aloud, other machines. Calls have their state
machine and their media, not yet a place in the window; no waiting music, and a parked call wakes on a tap or the
host, not on speech.
