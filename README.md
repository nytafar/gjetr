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
```

Lines: `cos` (the Chief of Staff) and, with `hc` installed, every live Claude Code or Codex terminal in herdr as `hc:<terminal>` (`gjetr-live dial hc:t7`). The phone and watch list them too.

Local client: `gjetr-live local` runs the Rust client unless you pass `--electron`, set `"local": {"client": "electron"}` in the config, or use Electron's own flags (`--sim`, `--show`). Without a Rust build it falls back to Electron and says so. Rust client flags: `--input NAME` / `--output NAME` pick devices by name (`--list-devices`), `--fake-audio WAV` uses a file as the mic, `--name`, `--endpoint`, `--socket`, `--autodial LINE`, `--key` (macOS). Echo cancellation: WebRTC's AEC3 (with noise suppression and AGC2), through the pure-Rust [sonora](https://github.com/dignifiedquire/sonora), so the voice played through laptop speakers is not picked up again. Build by hand: `cargo build --release --manifest-path apps/local-rs/Cargo.toml`.

herdr: the palette entry «Gjetr Live» opens a panel: call the CoS (c), call the focused terminal (t), hang up (h). It starts local mode in a kept hc terminal when needed.

macOS (not yet tried on a Mac): `./scripts/install-macos.sh` writes the shim and a LaunchAgent and builds both local clients; `gjetr-live local` registers the global key Control+Alt+Space with either client (`--key <accelerator>` for another).

Hyprland: `bind = SUPER, F9, exec, gjetr-live toggle`. Push-to-talk: `bind = SUPER, F10, exec, gjetr-live ptt down` and `bindr = SUPER, F10, exec, gjetr-live ptt up`.

Prompts live in `prompts/`; a file with the same name in `~/.config/gjetr-live/prompts/` overrides it (`status` warns). Config: `~/.config/gjetr-live/config.json` (`listen`, `codex`, `cos`, `policy`).

## Test

- `npm run check`: typecheck + unit and contract tests (no Electron, no quota)
- `npm run test:sim`: real host + fake codex + headless Electron with a WAV mic
- `npm run test:cross`: Kotlin `:core` against `gjetr-live serve --fake`
- `npm run test:live`: real GPT-Live through codex (uses the ChatGPT quota; skips above 95 %); `e2e/live/rust-local.live.test.ts` runs the Rust client (build it first)
- `cargo test` in `apps/local-rs`: protocol fixtures, client scenarios, AEC and a no-quota media test (the Rust peer against a str0m answerer)
