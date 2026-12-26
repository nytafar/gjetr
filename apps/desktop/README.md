# Gjetr for Linux

A native Wayland window: Gjetr's panels, sessions and settings in WebKitGTK, and a terminal that is not a web
page. It talks to the host on this machine, or to one it is paired with. Under construction, on a branch.

    pkg/install.sh                    # for you alone: ~/.local/bin/gjetr-app and the launcher entry
    cd pkg && makepkg -si             # or as an Arch package

It needs `gtk4`, `webkitgtk-6.0`, `libsecret` and `libghostty-vt`; `gst-plugins-good` for dictation, reading aloud
and the waiting music; and to build, Rust, Node, `git`, `meson`, `cmake` and `clang`.

## With Omarchy

- The theme, light or dark, and the terminal's font follow the desktop's, live. So do round corners; square ones
  get the soft shape until the square one is drawn all through. Where Gjetr has a theme
  of its own for the one that is on (Everforest, Flexoki Light, Gruvbox, Kanagawa, Miasma, Ristretto), it is
  Gjetr's version; the rest are made from the desktop's own colours. Settings → Appearance picks another.
- Copy and paste are the desktop's: Super+C, Super+V, Super+X, in pages and terminals alike.
- Notifications go to the desktop's shell, with Allow and Deny on what an agent asks.
- `gjetr-app <action>` does in the running app what a key does, so the desktop's own keys can have them. In
  `~/.config/hypr/bindings.lua`:

      o.bind("SUPER + G", "Gjetr", "gjetr-app")
      o.bind("SUPER + ALT + G", "Call the Chief of Staff", "gjetr-app call.toggle")
      o.bind("SUPER + ALT + ENTER", "Allow", "gjetr-app agent.approve")

## Keys

| Ctrl+Shift+ | |
| --- | --- |
| H / L / I | the keyboard to the workspace, to the agents, to the middle |
| J | the middle: session or terminal |
| F | find in the session or the terminal; Enter goes up, Shift+Enter down |
| K | find an agent |
| Up / Down | the agent before, after; with Alt, among those that wait |
| Enter / Backspace | allow, deny |
| . | interrupt |
| D / R | dictate, read the last answer aloud |
| G / M | call or hang up, mute |
| W | close the window, and end a call |

Ctrl+, is the settings; Ctrl with +, - and 0 is the size of the text. `~/.config/gjetr/keys.json` changes them
while the app runs: `{"global": {"ctrl-shift-y": "app.usage", "ctrl-shift-r": null}}`. The settings are in
`settings.json` beside it. A terminal also reads `~/.config/ghostty/config` for what is the terminal's own.

Opening an agent's terminal gives it this window's size, as in every Gjetr app.

A parked call waits with its microphone open, and starting to talk brings the voice back with what you said; what it
hears before that stays in memory for four seconds and goes nowhere. Settings → Calls turns that off, and picks the
microphone and the speaker.

## Five crates, and what a switch costs

| | Knows | To switch it |
| --- | --- | --- |
| `core` | the host's protocol, the pages' bridge, who is subscribed to what, the settings, the theme, the notifications, the call. No socket, clock, thread or window: bytes, text and time go in, and a list of things to do comes out | it is what stays |
| `terminal` | one trait, `Terminal`, and an adapter for each engine | one new file, held to `tests/contract.rs` |
| `call` | a call's media: WebRTC (str0m), Opus, echo cancelling, and the sound through cpal on PipeWire. It does what the core's call says and tells it what happened; no window, no async runtime | another sound host in `audio.rs`; the rest is plain Rust |
| `linux` | the window, the socket, WebKitGTK, the desktop | a new shell on Windows or the Mac; the others and the pages stay |
| `pointer` | a mouse for the screen nobody sees | only for tests |

`core/tests/seams.rs` fails if `core` gets another dependency than `serde_json`, or reaches for a socket.

## Terminal engines

The app has both, and Settings → Views picks one. What is open changes over at once, with its history. What one
can do, the other is to do too: `tests/contract.rs` holds them to the same. For those who build with one, they are
cargo features.

- `ghostty-rs`, the default: Ghostty 1.3.1 ported to Rust ([our fork](https://github.com/nytafar/ghostty-rs)),
  its own surface fed by us, with its marking, clipboard, mouse, links, key bindings and search. It draws as
  Ghostty does: the same cells, and the same glyphs.
- `gtkghostty`: libghostty-vt drawn by GTK and Pango, through [gtkghostty](https://github.com/mfat/gtkghostty). A C
  library, which `setup.sh` builds at a pinned commit and which goes into the program. Our adapter adds what
  the widget leaves to its user: the number of search hits, links on Ctrl and a click (from the line's text
  when the program gave none), and the question before a paste that could run a command.

Beside Ghostty 1.4 with the same font and size, gtkghostty draws differently:

- Its cells are a pixel wider at many sizes: it rounds the font's width up, where Ghostty rounds to the nearest
  pixel (7 px against 6 at JetBrainsMono 9, scale 1). That is inside the widget, with no setting for it.
- Symbols that are text unless asked to be emoji, such as ⏺ (U+23FA), would come out as colour emoji, as Pango
  falls back to the emoji font. The adapter puts Noto Sans Symbols 2 after the terminal's font, so they are text
  as in Ghostty, though not Ghostty's own glyph (it brings Noto Emoji, in black and white). Without that font
  installed they are colour emoji.

## Trying things

    ./setup.sh                        # gtkghostty at a pinned commit, into ~/scratch/linux-client
    . ~/scratch/linux-client/env.sh   # written by setup.sh
    cargo test --features gjetr-linux/ghostty-rs
    GJETR_FEATURES=ghostty-rs ./run.sh --engine ghostty-rs

The rest runs on a screen nobody sees, `./nested.sh start 1400x900 1` (headless sway with a bus of its own;
`./nested.sh` lists what it can do), so it works with the session locked and leaves your windows alone.

- `node fake-host.mjs <dir>` is a host with one question and a Chief of Staff to call, and `GJETR_RUNTIME_DIR=<dir>`
  sends the app to it. Its calls are real WebRTC against a process on this machine, without a voice service.
- `notes.py` takes the notifications the app sends there, and can press their buttons.
- `./keys.sh ghostty gtkghostty ghostty-rs` types into a program and compares what it read.
- `./versus.sh ink|dense|light [seconds] [engine…]` plays the same output in Ghostty and here (`gjetr-probe`).
- `./rest.sh <seconds> [options]` is the whole app at rest, web processes included.
- `./on-screen.sh` runs a command as a window on your own screen instead. It has to be on and unlocked.

| | |
| --- | --- |
| `GJETR_LOG=1` | names and sizes of what goes through, never content |
| `GJETR_CONFIG_DIR`, `GJETR_PAGES`, `GJETR_OMARCHY` | other settings, pages, or another folder for the desktop's theme |
| `GJETR_RUNTIME_DIR` | where the host's `local.endpoint` is |
| `GJETR_MOCK_MIC`, `GJETR_CALL_WAV=<file>` | dictation and calls without a microphone |

A call is held to `fixtures/client-scenarios` (`core/tests/call.rs`), and `call/tests/loopback.rs` places one with a
WAV file as the microphone: no host, no quota, no microphone.

## Only a person can tell

1. Type fast in a shell and in Claude Code. Does it feel like Ghostty?
2. The real keyboard, with dead keys and your input method; the touchpad and the wheel in a long history.
3. A call: does it hear you, does it hear itself on the speakers, can you talk over it?
4. Dictation with your own microphone.
5. Drag the window's edge with the panels open. Does anything trail behind?

## Not here yet

- The Chief of Staff's messages (what was said in calls, and results not heard yet) beside its session.
- A square shape for Omarchy, drawn all through.
- Dictation and reading aloud use the desktop's microphone and speaker; only calls can pick others.
