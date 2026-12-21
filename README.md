# Gjetr

Your coding agents in your pocket, and a Chief of Staff you can call.

Gjetr is a [herdr](https://github.com/herdrdev/herdr-core) client for Android and Wear OS, and for iPad,
iPhone and Mac. Every
Claude Code and Codex agent on every machine is in one list. Open one as its live terminal
or as a native view that renders the session as Markdown. Answer its questions and permissions from a
card or a notification. When your hands are busy, call it: a voice agent you talk to on a real phone
call, and a Chief of Staff behind it that runs your agents for you.

It makes choices for you rather than offering every option; they are listed under
[How it's opinionated](#how-its-opinionated). Matters of taste, like the language the voice speaks, are settings.

<p>
  <img src="images/native-view.webp" width="32%" alt="Gjetr on a phone in a dark theme, showing a Claude Code session in the native view: Claude Code's header with the model, effort, folder and branch, the prompt quoted with a Show full prompt link, and the agent's replies under it, each after a folded 'Worked · ran 5 commands' row. A message box with a plus, a mic and a send button sits at the bottom, and the top bar has the session's name, its machine, space and tab, a count of agents that need you, a terminal icon and a green call button.">
  <img src="images/terminal-cross.webp" width="32%" alt="A session as its live terminal: Claude Code's own screen with prompts, a loaded skill and a written file, the one-row key rail under it (Ctrl, Alt, Shift, Esc, Tab, the direction key lit, slash, tilde, dash, Enter and the keyboard) and the direction key's cross open above the rail, with PgUp, Home, PgDn, End, the four arrows and line start and end.">
  <img src="images/agents.webp" width="32%" alt="The agents panel slid in from the right: machine chips (All, one machine picked, three more), the sorts Needs me, Space and Recent with Space picked, the Chief of Staff pinned on top with its own call button, and one space's agents under its folder, two of them working with a ring around their icon, each with its name, tab and age.">
</p>

**Sibling:** [Gjetr for Obsidian](https://github.com/nytafar/obsidian-herdr) puts the same agents in your
vault: terminals as tabs, the native view beside your notes, on desktop and in Obsidian mobile. Gjetr
Live's native view *is* that plugin's code (see below), so an agent's session looks the same in both.

> **Status:** 0.4.
> - The phone app is used daily on a Galaxy S22+. The watch app runs on a Galaxy Watch.
> - The host runs on Linux as one executable.
> - The iPad, iPhone and Mac app is new in 0.4. It is built from source, and tried on simulators, an iPad and a Mac.
> - The macOS host is built but not released: it is not signed yet.
> - [`android/DEVICE-CHECKLIST.md`](android/DEVICE-CHECKLIST.md) says what has been seen on an Android device.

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
- **Dictation and read aloud** in the native view: the mic in the prompt box sends your speech to the
  host, which turns it into text, and an agent's answers can be read to you.
- **Notifications** when an agent needs you, fails or is done. Allow and Deny for Codex commands work
  from the notification, after you unlock. An optional background connection keeps one quiet
  status notification ("1 done · 1 working") with a call button.

<p>
  <img src="images/workspace.webp" width="32%" alt="The workspace panel slid in from the left: this machine's spaces (sysadmin, obsidian-herdr, gjetr-live, incidents, gjetr), each with its folder and a plus to start an agent, the gjetr space open with its Claude Code and Codex agents, a folded usage line, and New agent, usage, the bell and settings at the foot.">
  <img src="images/notification.webp" width="32%" alt="The phone's notification shade with Gjetr's permanent notification expanded: Connected, 1 done, 2 working, 5 machines connected, a round green call button, three accounts' usage bars for five hours and seven days with the account names blurred, Mute 1 h and Disconnect.">
</p>

**A voice that can reach every agent.**

- **Call the Chief of Staff** from the app, the status notification, the watch, the assistant gesture
  (Gjetr can be Android's digital assistant).
- **Call any agent directly.** Every live Claude Code or Codex terminal is a line of its own
  (`hc:<terminal>`): talk to that session, and the voice reads its answer back.
- **The call is a phone call.** Android's Telecom stack carries it, so it has the in-call notification,
  Bluetooth headsets, the lock screen and hold. While a line waits there is hold music, on the earpiece
  or headset only.
- **The transcript stays.** Each line keeps its history, and you can type to it as well as talk.

<p>
  <img src="images/cos-native.webp" width="32%" alt="The Chief of Staff's own Codex thread in the native view: an answer in Norwegian with bold lead-ins, inline code for a folder, a setting and config files, and links to the documentation it used.">
</p>

**Your look.**

- **Themes**, a light one and a dark one picked separately; the app follows the phone or stays in one.
  Sixteen come with it: its own, a Claude-like pair, and known editor schemes (Melange, Gruvbox Material,
  Everforest, Kanagawa, Zenburn, Flexoki and more). A theme is colours only, and it reaches everything:
  the panels, the native view and the terminal's sixteen colours.
- **OLED black** turns the dark theme's grounds black and lets its lines carry the colour.
- **Density, shape and reading size** are settings of their own (compact, standard, airy; square, soft,
  round), with a phone and a tablet starting differently.
- **Fonts** are three settings: the UI (Geist, IBM Plex Sans, Work Sans, Space Grotesk), the answers you
  read (the same, or the serifs Literata and Newsreader), and code and the terminal (Adwaita Mono,
  Iosevka, with Nerd Font symbols behind both).
- **You see it before you pick.** Appearance has a canvas of the app's own parts in what is set, and each
  theme is a small screen in a row.
- **Your desktop's theme.** On [Omarchy](https://omarchy.org) the host reads the current theme and the
  phone offers it as one more.

<p>
  <img src="images/appearance.webp" width="32%" alt="Settings, Appearance, in a dark theme: on top a canvas of the app's own parts (a top bar, two agent rows, a heading with prose, a link and inline code, and a few terminal lines) marked Now, Srcery, dark; under it the light themes and the dark themes as two rows of small screens that scroll sideways, each drawn in its own colours with its name.">
  <img src="images/appearance-light.webp" width="32%" alt="The same page after picking a light theme while the app is dark: the canvas has turned cream and is marked Preview, Kanagawabones, light, the picked small screen has a frame, and the rest of the page stays dark.">
  <img src="images/native-view-light.webp" width="32%" alt="The native view in a light theme with a serif reading font: an agent's answer with bold lead-ins, a bulleted list, inline code in the mono font and a heading, dark text on cream.">
</p>
<p>
  <img src="images/appearance-landscape.webp" width="97%" alt="Appearance with the phone on its side: a Back arrow and the title, the canvas on the left half, and on the right the Appearance choice (Auto, Light, Dark), OLED black and the start of the light themes.">
</p>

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
  how the Chief of Staff runs once you give it a harness folder: `gjetr cos init <folder>` writes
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
  `gjetr answer`, which refuses if the agent has moved on to another request. Approve means the
  lasting choice (Codex's *Allow always*) unless you say "just this once". The setting *Require tap for
  approval* takes the CoS out of it entirely.
- **One native view, shared with Obsidian.** The phone's native view is the Obsidian plugin's own
  TypeScript, bundled into the APK and run in a WebView. The host parses each agent's transcript once
  and sends turns as patches, and the terminal stays native (libghostty) because a web terminal on a
  phone is not good enough.
- **A theme is colours, computed once.** A theme gives a handful of seeds per mode; one derivation makes
  every role and the terminal's palette from them and lifts what would be too faint to read. A known
  terminal scheme keeps its colours in the terminal as its author made them.
- **Your own tailnet.** The apps reach the host over [Tailscale](https://tailscale.com). The host listens on its
  tailnet address and on 127.0.0.1, paired devices get their own token, and there is no relay server. The
  transport is a module, so a tunnel can come later.
- **English app, your language on the call.** The app is English. The voice and the CoS speak
  `voice.language` from the config (a language code, English by default); where voice settings live may
  still change. Every prompt is a file in [`prompts/`](prompts/) written for any user (`{{user}}`,
  `{{language}}`). A file `<name>.extra.md` in `~/.config/gjetr-host/prompts/` adds your own rules to a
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

**What the host needs:**
- Linux on x86-64. A macOS host is coming (see the end of this section).
- [herdr-core](https://github.com/herdrdev/herdr-core)'s `hc`. Gjetr is a herdr client: your agents run in hc
  terminals, and the host reads and drives them through hc.
- [Tailscale](https://tailscale.com) on the host and on every phone, watch, iPad or Mac that connects. The apps
  reach the host on its tailnet address.
- The [Codex CLI](https://github.com/openai/codex), signed in with ChatGPT (`codex login`), for the Chief of
  Staff and the calls.
- [claude-swap](https://github.com/realiti4/claude-swap) (`cswap`) is supported, not required. With `cswap` on
  the host's PATH, the usage page shows every Claude account it holds, not only the one signed in.

**The host,** as one executable (no Node, no checkout):

```sh
curl -fsSL https://raw.githubusercontent.com/nytafar/gjetr/main/scripts/install-linux.sh | sh -s -- --release 0.4.1
systemctl --user enable --now gjetr
gjetr pair --name "Pixel" --kind phone   # an endpoint and a QR code for the phone
```

- The installer downloads `gjetr-host-0.4.1-linux-x64` from the release and checks it against the release's
  `SHA256SUMS`.
- It installs the file as `~/.local/bin/gjetr` (with `gjetr-live`, the name before 0.4.1, as a link to it) and writes a systemd user unit.
- To upgrade, run it again with the new version, then `systemctl --user daemon-reload && systemctl --user restart
  gjetr`.
- `--exe <file>` installs a file you already have.
- **From 0.4.0 or older** (when it was called gjetr-live): the unit is now `gjetr.service`. Run
  `systemctl --user disable --now gjetr-live && systemctl --user enable --now gjetr`. On its first start the host
  moves `~/.config/gjetr-live` and `~/.local/state/gjetr-live` to `gjetr-host` and leaves a link at each old
  path; it refuses to start, and says why, if both names exist. The Android app's id is now `no.kaupang.gjetr`:
  uninstall the old app, install the new one on phone and watch, and pair again.

**The host from a checkout** (Bun 1.4.5, or Node 24 or newer; `npm ci` needs npm either way):

```sh
git clone --recurse-submodules https://github.com/nytafar/gjetr && cd gjetr
npm ci
./scripts/install-linux.sh                  # ~/.local/bin/gjetr as a link to the checkout's CLI, and the unit
systemctl --user enable --now gjetr
```

The host runs on Bun when there is one and on Node when there is not; `--node` picks Node anyway. The CLI picks
each time it runs (`GJETR_RUNTIME=node gjetr …` picks Node). To run what changed: `git pull`, then
`systemctl --user restart gjetr`.

**Phone and watch:** install the APKs from [Releases](https://github.com/nytafar/gjetr/releases), or point
[Obtainium](https://github.com/ImranR98/Obtainium) at this repo. Then paste the endpoint into Settings → Host. The
watch gets its own pairing (`--kind watch`), sent from the phone.

**iPad, iPhone and Mac:** there is no download yet. Build the app from source with Xcode, as
[`ios/README.md`](ios/README.md) describes.
- `ios/scripts/install-ipad.sh` puts it on your own iPad or iPhone with a free Apple account.
- `ios/scripts/mac.sh` builds the Mac app.
- Pair it as a phone (`gjetr pair --name ipad --kind phone`) and paste the endpoint into its pairing screen.

**The host on macOS** (Apple silicon) is not released yet, because the executable is not signed with a Developer
ID. To run it now, either:
- build it with Bun 1.4.5 (`scripts/build-bun-exe.sh --version 0.4.1 --target darwin-arm64`), then install
  `build/release/gjetr-host-0.4.1-darwin-arm64` with `./scripts/install-macos.sh --exe <file>`; or
- run it from a checkout with `./scripts/install-macos.sh`.

Both write a LaunchAgent.

## Use

```sh
gjetr ask "how many terminals are running?" # text to the CoS, answer printed
gjetr pending [t7]                          # what agents wait on
gjetr answer t7 <requestId> approve         # --once for just this time; deny to refuse
gjetr status
gjetr cos init ~/cos/chief --name Robin      # the Chief of Staff as a Codex session in that folder
```

Config is `~/.config/gjetr-host/config.json` (`listen`, `codex`, `cos`, `policy`, `user`, `voice`, `mcp`):
`"user": {"name": "Kari"}` lets the prompts use your name instead of "the user", and
`"voice": {"language": "nb"}` sets the call's language (provisional, see above). The CoS runs on
`gpt-6.2-sol` at `medium` effort; `cos.model`, `cos.effort` and `cos.serviceTier: "priority"` (Codex's
Fast mode) change that (`cos init` copies them into the folder's `.codex/config.toml`).
`"mcp": {"permissions": "auto"}` starts agents asked for with the origin `mcp` in Claude's auto mode, or with Codex's auto
review; `"skip"` starts them without any permission prompts or sandbox (Claude Code then wants its warning accepted once
in a terminal); left out (`"own"`), they ask as the agent does by default.
`"live": {"cos": "mediated", "sessions": "mediated"}` (or `GJETR_PROVIDER=mediated`) is a
developer switch back to the two-agent call.

### Chats that reach your agents (MCP)

With `"mcp": {"enabled": true}` the host also runs an MCP server at `http://127.0.0.1:7422/mcp` (Streamable HTTP, no
sessions). A chat such as claude.ai or ChatGPT can then find your agent sessions, read them, start one, send to one
and answer what one waits on. **Whoever reaches that port can start agents on your machines**, and there is no OAuth
here: put a gateway that does it in front, and let only the gateway reach the port. The keys under `mcp`:

| Key | Default | What |
|---|---|---|
| `enabled` | `false` | the host runs the server; off, nothing listens |
| `host` | `"127.0.0.1"` | the address to listen on, or `"tailscale"` for this machine's tailnet address |
| `port` | `7422` | |
| `token` | none | a bearer token every request must carry, 24 characters or more |
| `trustNetwork` | `false` | `true` says that everyone who can reach `host` may start agents. An address other than loopback needs this or `token`; without either the server does not start |
| `allowedHosts` | `[]` | names the `Host` header may have besides `localhost` and the address: the gateway's own, when it forwards it. Names only, without scheme or port |
| `allowedOrigins` | `[]` | host names a browser's `Origin` may have; requests without one pass |
| `defaultAgent` | `"claude"` | started when the chat names none; or `"codex"` |
| `maxMessageChars` | `32000` | the longest message a chat may send, at most 100000 |
| `permissions` | `"own"` | `"own"`, `"auto"` or `"skip"`, see above; it is yours to set, and no chat can see or change it |

A key it does not know or a value of the wrong kind keeps the server from starting; the host runs on, and its log says
why. `~/.config/gjetr-host/prompts/mcp.extra.md` is added to what the server tells chats about itself, for your own
rules about which work goes where. `gjetr mcp [--port N] [--host ADDR]` runs the same server as its own process,
for development.

## Inside

One TypeScript host, the Android and Apple clients that share its wire protocol (protocol 3), and fixtures that
every implementation is tested against.

| Path | What |
|---|---|
| `apps/host` | `gjetr`: the CLI, the host, the herdr front, and `serve --fake` with a made-up workspace; built into one executable with Bun (`scripts/build-bun-exe.sh`) |
| `apps/mcp` | the MCP server: five tools over protocol 3 to the host, inside it or as `gjetr mcp` |
| `packages/engine` | `LiveEngine`: calls, lines, handoffs, parking and the speech queue, behind ports for the voice, the targets and the log |
| `packages/codex` | the `codex app-server` client, the mediated GPT-Live voice and the fused provider (GPT-Live on a Codex session's own thread) |
| `harness/cos` | the template `gjetr cos init` writes into a Chief of Staff's harness folder |
| `packages/conversation` | Claude Code and Codex transcripts parsed into one session model, sent as patches |
| `packages/protocol` | the wire protocol: protocol 3's framing and messages (`src/v3`) on v1's vocabulary (zod schema, JSON Schema in `schema/`) |
| `packages/hc`, `herdr`, `targets-hc` | herdr-core: workspace, terminal streams, agents as call targets |
| `android/` | `:core` (the Kotlin client), the phone app, the watch app, the call stack |
| `ios/` | the app for iPad, iPhone and Mac (Catalyst): a Swift shell around the same pages, with its own protocol 3 client in `ios/Core` |
| `apps/ui` | the phone's web pages: the plugin's native view, the panels, settings; and the design gallery |
| `packages/theme` | the themes, the derivation that turns a theme's seeds into every colour, the density, shape and font tables, and the fonts themselves |
| `vendor/obsidian-herdr` | the Obsidian plugin, pinned as a submodule |

## Develop

```sh
npm run check        # typecheck and unit and contract tests (no quota)
npm run test:cross   # the Kotlin client against `gjetr serve --fake`
npm run test:live    # one real Codex usage probe (spends one read of the ChatGPT budget)
cd android && ./gradlew :core:test :app-phone:testDebugUnitTest
scripts/build-bun-exe.sh --version 0.4.0   # the host as one executable per target, with Bun 1.4.5
```

Checks against the real thing, on a spare port: `node scripts/check-herdr.ts` (workspace, a terminal
stream and seen/pinned against real `hc`), `node scripts/check-approvals.ts` (Codex approvals end to end
on a throwaway Codex with a scratch home). `node scripts/record-attach.ts` and
`scripts/record-approvals.ts` re-record the fixtures.

A new theme is one entry in [`packages/theme/src/themes.ts`](packages/theme/src/themes.ts);
`node packages/theme/scripts/from-ghostty.ts` turns a Ghostty theme file into one to start from.

Design notes, plans and findings live outside the repo, in the maintainer's vault.

## Licence

Gjetr is free software under the [GNU Affero General Public License, version 3](LICENSE). You may
use, change and share it; if you share a changed version, or run one as a service for others, you share
your changes under the same licence. The Obsidian plugin it builds on is in `vendor/obsidian-herdr`
under its own licence.

## Credits

The colour schemes belong to their authors: Melange (Sergio Alejandro Vargas), Gruvbox Material and
Everforest (sainnhe), Srcery (Daniel Berg and contributors), Kanagawa (Tommaso Laurenzi), Zenburn (Jani
Nurminen), Mellow (Rohit K Viswanath), Zenbones and its family (Michael Chris Lopez) and Flexoki (Steph
Ango). Each theme's source and licence is in its `credit` in `packages/theme/src/themes.ts`. The Claude
themes are picked by eye after Anthropic's apps; this project is not affiliated with Anthropic.

The fonts ship under their own licences, which are in the app: Geist (Vercel), IBM Plex Sans (IBM), Work
Sans (Wei Huang), Space Grotesk (Florian Karsten), Literata (TypeTogether), Newsreader (Production Type),
Adwaita Mono (GNOME, from Iosevka) and Iosevka (Belleve Invis), all under the SIL Open Font License, and
the symbols of Nerd Fonts (MIT). All but IBM Plex Sans are cut down to the characters the app draws.
