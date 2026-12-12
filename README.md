# gjetr-live

Voice front for a Codex Chief of Staff: a host that runs `codex app-server` + GPT-Live, with Android, Wear OS and local desktop clients.

Local mode has two clients behind one control socket: a native Rust client (`apps/local-rs`, the default) and the Electron client (`apps/local`, also the simulated phone in tests).

Docs live outside the repo, in the hvelv vault under `repos/gjetr-live/`.

## Use

```sh
npm ci
./scripts/install-linux.sh               # ~/.local/bin/gjetr-live, builds both local clients (Rust needs cargo,
                                         # cmake and ALSA headers) and links ~/.local/bin/gjetr-live-local,
                                         # links the herdr mod, writes a systemd user unit
                                         # (systemctl --user enable --now gjetr-live)

gjetr-live serve                         # host: codex app-server + GPT-Live + CoS (needs `codex login` with ChatGPT)
gjetr-live pair --name "Pixel" --kind phone   # prints an endpoint + QR code for the phone or watch app
gjetr-live ask "hvor mange terminaler kjører?"   # text to the CoS, answer printed
gjetr-live local &                       # local mode: this machine's mic and speaker (Rust client)
gjetr-live local --electron &            # the same with the Electron client
gjetr-live toggle                        # call / hang up the CoS (bind it to a key)
gjetr-live status
gjetr-live pending [t7]                  what waits on an answer (the card the phone shows)
gjetr-live answer t7 <requestId> approve # through the host: the lasting option («Tillat alltid») unless --once;
                                         # refused while «Krev trykk for godkjenning» is on (CoS answers this way)
```

Lines: `cos` (the Chief of Staff) and, with `hc` installed, every live Claude Code or Codex terminal in herdr as `hc:<terminal>` (`gjetr-live dial hc:t7`). The phone and watch list them too.

Local client: `gjetr-live local` runs the Rust client unless you pass `--electron`, set `"local": {"client": "electron"}` in the config, or use Electron's own flags (`--sim`, `--show`). Without a Rust build it falls back to Electron and says so. Rust client flags: `--input NAME` / `--output NAME` pick devices by name (`--list-devices`), `--fake-audio WAV` uses a file as the mic, `--name`, `--endpoint`, `--socket`, `--autodial LINE`, `--key` (macOS). Echo cancellation: WebRTC's AEC3 (with noise suppression and AGC2), through the pure-Rust [sonora](https://github.com/dignifiedquire/sonora), so the voice played through laptop speakers is not picked up again. Build by hand: `cargo build --release --manifest-path apps/local-rs/Cargo.toml`.

herdr: the palette entry «Gjetr Live» opens a panel: call the CoS (c), call the focused terminal (t), hang up (h). It starts local mode in a kept hc terminal when needed.

macOS (not yet tried on a Mac): `./scripts/install-macos.sh` writes the shim and a LaunchAgent and builds both local clients; `gjetr-live local` registers the global key Control+Alt+Space with either client (`--key <accelerator>` for another).

Hyprland: `bind = SUPER, F9, exec, gjetr-live toggle`. Push-to-talk: `bind = SUPER, F10, exec, gjetr-live ptt down` and `bindr = SUPER, F10, exec, gjetr-live ptt up`.

Prompts live in `prompts/`; a file with the same name in `~/.config/gjetr-live/prompts/` overrides it (`status` warns). Config: `~/.config/gjetr-live/config.json` (`listen`, `codex`, `cos`, `policy`). The CoS runs on `gpt-6.2-sol` at `medium` effort; set `cos.model`, `cos.effort`, or `cos.serviceTier: "priority"` (Codex Fast mode) to change it.

## Test

- `npm run check`: typecheck + unit and contract tests (no Electron, no quota)
- `npm run test:sim`: real host + fake codex + headless Electron with a WAV mic
- `npm run test:cross`: Kotlin `:core` against `gjetr-live serve --fake`
- `npm run test:live`: real GPT-Live through codex (uses the ChatGPT quota; skips above 95 %); `e2e/live/rust-local.live.test.ts` runs the Rust client (build it first)
- `cargo test` in `apps/local-rs`: protocol fixtures, client scenarios, AEC and a no-quota media test (the Rust peer against a str0m answerer)
- `node scripts/check-herdr.ts`: the herdr client features against a real `serve` on a spare port and the real hc: `workspace` from herdr-app, a terminal stream both ways with credit on a throwaway Claude Code terminal, `herdr.seen` and `herdr.pinned` read back with `hc get`
- `node scripts/record-attach.ts claude-code|codex`: records a real attach stream into `fixtures/terminal/`
- `node scripts/check-approvals.ts`: Codex approvals through a real `serve` on a spare port and `gjetr-live pending`/`answer`, on a throwaway managed Codex in a temp folder with a scratch `CODEX_HOME` and a local Responses stub (no account): approve as «Tillat alltid» (the rule lands in the scratch home), «Krev trykk» refusing the CLI and CoS's hc, and deny as decline
- `node scripts/record-approvals.ts --out fixtures/conversation/codex/approvals-0.174`: re-records the approval fixtures the tests answer against

herdr client (design 04): a client that asks for `features: ["workspace", "term"]` in `hello` gets the workspace (machines, herdr-app's spaces and tabs, every terminal with its attention) and can attach to terminals as binary frames on the same WebSocket. The host keeps one `hc connect` for it. `serve --fake` runs the same on a made-up workspace; `t1` and `t2` replay the recordings.
