# Gjetr Live

Your coding agents in your pocket, and a Chief of Staff you can call.

Gjetr Live is a [herdr](https://github.com/herdrdev/herdr-core) client for Android, Wear OS and the
desktop. Every Claude Code and Codex agent on every machine is in one list. Open one as its live terminal
or as a native view that renders the session as Markdown. Answer its questions and permissions from a
card or a notification. When your hands are busy, call it: a voice agent you talk to on a real phone
call, and a Chief of Staff behind it that runs your agents for you.

It makes choices for you rather than offering every option; they are listed under
[How it's opinionated](#how-its-opinionated). Matters of taste, like the language the voice speaks, are settings.

<p>
  <img src="images/native-view.webp" width="32%" alt="Gjetr on a phone showing a Claude Code session in the native view: Claude Code's header with the model and folder, the prompt that asked for this README quoted, and the agent's replies under it, each with its folded tool calls. A message box sits at the bottom, and the top bar has the session's name, its machine and tab, a count of agents that need you, a terminal icon and a green call button.">
  <img src="images/terminal-cross.webp" width="32%" alt="The same session as its live terminal: Claude Code's own screen, with the one-row key rail under it (Ctrl, Alt, Shift, Esc, Tab, the direction key, slash, tilde, dash, Enter and the keyboard) and the direction key's cross open above the rail, with PgUp, Home, PgDn, End and the four arrows.">
  <img src="images/agents.webp" width="32%" alt="The agents panel slid in from the right: machine chips (All, one machine picked, two more, and one shown unreachable), the sorts Needs me, Space and Recent, the Chief of Staff pinned on top with its own call button, and that machine's agents grouped as Working and Idle, each with its task and its space and tab.">
</p>

**Sibling:** [Gjetr for Obsidian](https://github.com/nytafar/obsidian-herdr) puts the same agents in your
vault: terminals as tabs, the native view beside your notes, on desktop and in Obsidian mobile. Gjetr
Live's native view *is* that plugin's code (see below), so an agent's session looks the same in both.

> **Status:** alpha, moving fast. The host runs on Linux; the macOS host and the watch app are built
> but not yet tried on hardware. The phone app is used daily on a Galaxy S22+.
> [`android/DEVICE-CHECKLIST.md`](android/DEVICE-CHECKLIST.md) says what has been seen on a device.

## What you get

**A herdr client on the phone.**

- **Agents panel**: every agent on every machine, sorted by what needs you, by space, by machine or by
  recency. Chips filter machines, and one that is unreachable says so.
- **Workspace panel**: herdr's machines, spaces and tabs as the desktop has them, with **New agent**
  (machine, folder, then Claude Code, Codex or a plain shell).
- **Terminal**: the agent's real terminal, drawn natively by libghostty and streamed both ways from the
  host. A one-row key rail of eleven keys has latching Ctrl, Alt and Shift, a direction key that opens a
  cross (arrows, Home, End, PgUp, PgDn; hold and drag to repeat), and a symbol key with a second row of
  the characters a phone keyboard hides.
- **Native view**, for Claude Code and Codex: the session as Markdown, with tool calls folded per turn,
  live turns, a prompt box that queues while the agent works or steers the running turn, Stop, and
  waiting cards for Codex approvals and Claude's questions.
- **Notifications** when an agent needs you, fails or is done. Allow and Deny for Codex commands work
  from the notification, after you unlock. An optional background connection keeps one quiet
  status notification ("1 done · 1 working") with a call button.

<p>
  <img src="images/workspace.webp" width="32%" alt="The workspace panel slid in from the left: this machine's spaces (sysadmin, obsidian-herdr, gjetr-live, incidents), each with its folder and a plus to start an agent, the gjetr-live space open with three Claude Code agents, and New agent, the bell and settings at the foot.">
  <img src="images/notification.webp" width="32%" alt="The phone's notification shade with Gjetr's permanent notification expanded: Connected, 1 done, 1 working, 4 machines connected, mac unreachable, a round green call button, Mute 1 h and Disconnect. Under it an agent's done notification with the last line it wrote.">
</p>

**A voice that can reach every agent.**

- **Call the Chief of Staff** from the app, the status notification, the watch, the assistant gesture
  (Gjetr can be Android's digital assistant), or a key on the desktop.
- **Call any agent directly.** Every live Claude Code or Codex terminal is a line of its own
  (`hc:<terminal>`): talk to that session, and the voice reads its answer back.
- **The call is a phone call.** Android's Telecom stack carries it, so it has the in-call notification,
  Bluetooth headsets, the lock screen and hold. While a line waits there is hold music, on the earpiece
  or headset only.
- **The transcript stays.** Each line keeps its history, and you can type to it as well as talk.

<p>
  <img src="images/cos-call-log.webp" width="32%" alt="The Chief of Staff's line: a log of a voice call in Norwegian (the language is a setting), alternating Voice and You with times, and a Message Chief of Staff box at the bottom for typing to it instead.">
  <img src="images/cos-native.webp" width="32%" alt="The Chief of Staff's own Codex thread in the native view: an answer in Norwegian with bold lead-ins, inline code for a folder, a setting and config files, and links to the documentation it used.">
</p>

**On the desktop.** `gjetr-live local` puts the same call on your machine's microphone and speaker with
a toggle or push-to-talk key, with echo cancellation so laptop speakers work. In herdr's desktop app,
the palette entry **Gjetr Live** calls the CoS or the focused terminal.

## How it's opinionated

- **No API key.** The voice is GPT-Live through `codex app-server`, on the ChatGPT login Codex already
  has. The host speaks the app-server protocol, and the phone's audio goes over WebRTC straight to
  OpenAI; the host only brokers the offer.
- **Two agents per call: one talks, one works.** The voice (GPT-Live) never answers from its own head.
  It hands the request to the Chief of Staff, a long-lived Codex thread that drives your agents with
  `hc`, and reads the answer back. Each answer starts with a tag for what happened (`[sent]`,
  `[started]`, `[done]`, `[checked]`, `[waiting]`, `[failed]`); the host strips it, shows it, and has the
  voice say it first in your language, so "sent" is never mistaken for "done".
- **Or one agent that does both.** A Codex session can take the call itself: GPT-Live runs on the
  session's own thread, the session does the work, and its final answers are spoken (working notes
  are shown, not spoken). This is how managed Codex sessions on the host's machine answer a call, and
  how the Chief of Staff runs once you give it a harness folder: `gjetr-live cos init <folder>` writes
  its instructions (`AGENTS.md`), voice (`voice.md`), Codex settings and an `hc` skill there, trusts
  the folder in Codex and starts it in herdr. The folder is yours to edit. Claude Code, plain Codex
  and agents on other machines keep the two-agent call.
- **The call parks while work runs.** A request can take minutes. When something is working for you and
  nobody has spoken for 15 s, the host lets the realtime session go, but the phone keeps the call. It
  comes back when a result arrives, when you tap, or when you start talking. The phone listens locally
  while parked and keeps the last four seconds in memory, so the first words you say are not lost. That
  audio never leaves the phone unless it heard speech.
- **The app owns no harness.** Agents run in herdr with your own CLIs, flags, hooks and config, and keep
  running when the phone is off. Gjetr is a window and a voice, not another agent runtime.
- **Approvals go through the host, never through keystrokes.** The CoS answers a waiting agent with
  `gjetr-live answer`, which refuses if the agent has moved on to another request. Approve means the
  lasting choice (Codex's *Allow always*) unless you say "just this once". The setting *Require tap for
  approval* takes the CoS out of it entirely.
- **One native view, shared with Obsidian.** The phone's native view is the Obsidian plugin's own
  TypeScript, bundled into the APK and run in a WebView. The host parses each agent's transcript once
  and sends turns as patches, and the terminal stays native (libghostty) because a web terminal on a
  phone is not good enough.
- **Your own network.** The host listens on Tailscale or your LAN, paired devices get their own token,
  and there is no relay server. The transport is a module, so a tunnel can come later.
- **English app, your language on the call.** The app is English. The voice and the CoS speak
  `voice.language` from the config (a language code, English by default); where voice settings live may
  still change. Every prompt is a file in [`prompts/`](prompts/) written for any user (`{{user}}`,
  `{{language}}`). A file `<name>.extra.md` in `~/.config/gjetr-live/prompts/` adds your own rules to a
  prompt, and a file of the same name replaces it.

## Agents

| Agent | List and status | Terminal | Native view | Approvals |
|---|---|---|---|---|
| Claude Code | yes | yes | yes | questions and permissions (open in terminal) |
| Codex | yes | yes | yes, started as managed Codex | answered from the card or notification |
| Any other terminal | yes | yes | – | – |

More agents are coming. herdr already runs them; each needs a transcript parser in
[`packages/conversation`](packages/conversation).

## Install

You need Node 24 or newer, the [Codex CLI](https://github.com/openai/codex) signed in with ChatGPT
(`codex login`), and [herdr-core](https://github.com/herdrdev/herdr-core)'s `hc` for everything herdr.

```sh
git clone --recurse-submodules https://github.com/nytafar/gjetr-live && cd gjetr-live
npm ci
./scripts/install-linux.sh                  # ~/.local/bin/gjetr-live, the local clients, the herdr mod,
                                            # and a systemd user unit
systemctl --user enable --now gjetr-live    # or: gjetr-live serve
gjetr-live pair --name "Pixel" --kind phone # an endpoint and a QR code for the phone
```

**Phone and watch:** install the APKs from [Releases](https://github.com/nytafar/gjetr-live/releases)
(or point [Obtainium](https://github.com/ImranR98/Obtainium) at this repo), then paste the endpoint into
Settings → Host. The watch gets its own pairing (`--kind watch`), sent from the phone.

**macOS** (built, not yet tried): `./scripts/install-macos.sh` writes the shim and a LaunchAgent;
`gjetr-live local` registers Control+Alt+Space.

## Use

```sh
gjetr-live ask "how many terminals are running?" # text to the CoS, answer printed
gjetr-live local &                               # call from this machine (Rust client; --electron for the other)
gjetr-live toggle                                # call / hang up the CoS: bind it to a key
gjetr-live ptt down | up                         # push to talk
gjetr-live dial hc:t7                            # call one agent's terminal
gjetr-live pending [t7]                          # what agents wait on
gjetr-live answer t7 <requestId> approve         # --once for just this time; deny to refuse
gjetr-live status
gjetr-live cos init ~/cos/chief --name Robin      # the Chief of Staff as a Codex session in that folder
```

Hyprland:

```
bind  = SUPER, F9,  exec, gjetr-live toggle
bind  = SUPER, F10, exec, gjetr-live ptt down
bindr = SUPER, F10, exec, gjetr-live ptt up
```

Config is `~/.config/gjetr-live/config.json` (`listen`, `codex`, `cos`, `policy`, `user`, `voice`):
`"user": {"name": "Kari"}` lets the prompts use your name instead of "the user", and
`"voice": {"language": "nb"}` sets the call's language (provisional, see above). The CoS runs on
`gpt-6.2-sol` at `medium` effort; `cos.model`, `cos.effort` and `cos.serviceTier: "priority"` (Codex's
Fast mode) change that (`cos init` copies them into the folder's `.codex/config.toml`).
`"live": {"cos": "mediated", "sessions": "mediated"}` (or `GJETR_LIVE_PROVIDER=mediated`) is a
developer switch back to the two-agent call. The Rust client's own flags (devices, a WAV as the mic, the key): `gjetr-live-local --help`.

## Inside

One TypeScript host, three clients that share a versioned wire protocol, and fixtures that every
implementation is tested against.

| Path | What |
|---|---|
| `apps/host` | `gjetr-live`: the CLI, the host, the herdr front, and `serve --fake` with a made-up workspace |
| `packages/engine` | `LiveEngine`: calls, lines, handoffs, parking and the speech queue, behind ports for the voice, the targets and the log |
| `packages/codex` | the `codex app-server` client, the mediated GPT-Live voice and the fused provider (GPT-Live on a Codex session's own thread) |
| `harness/cos` | the template `gjetr-live cos init` writes into a Chief of Staff's harness folder |
| `packages/conversation` | Claude Code and Codex transcripts parsed into one session model, sent as patches |
| `packages/protocol` | wire protocol v1 (zod schema, JSON Schema in `schema/`) |
| `packages/hc`, `herdr`, `targets-hc` | herdr-core: workspace, terminal streams, agents as call targets |
| `android/` | `:core` (the Kotlin client), the phone app, the watch app, the call stack |
| `apps/ui` | the phone's web pages: the plugin's native view, the panels, settings; and the design gallery |
| `apps/local-rs` | the desktop client in Rust: WebRTC, Opus and WebRTC's AEC3 through [sonora](https://github.com/dignifiedquire/sonora) |
| `apps/local` | the same in Electron; also the simulated phone in tests |
| `apps/herdr-mod` | the **Gjetr Live** palette for herdr's desktop app |
| `vendor/obsidian-herdr` | the Obsidian plugin, pinned as a submodule |

## Develop

```sh
npm run check        # typecheck and unit and contract tests (no Electron, no quota)
npm run test:sim     # a real host, a fake codex, and headless Electron with a WAV as the mic
npm run test:cross   # the Kotlin client against `gjetr-live serve --fake`
npm run test:live    # real GPT-Live through codex (uses ChatGPT quota; skips above 95 %)
cargo test --manifest-path apps/local-rs/Cargo.toml
cd android && ./gradlew :core:test :app-phone:testDebugUnitTest
```

Checks against the real thing, on a spare port: `node scripts/check-herdr.ts` (workspace, a terminal
stream and seen/pinned against real `hc`), `node scripts/check-approvals.ts` (Codex approvals end to end
on a throwaway Codex with a scratch home). `node scripts/record-attach.ts` and
`scripts/record-approvals.ts` re-record the fixtures.

Design notes, plans and findings live outside the repo, in the maintainer's vault.
