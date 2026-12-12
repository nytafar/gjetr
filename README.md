# gjetr-live

Voice front for a Codex Chief of Staff: a host that runs `codex app-server` + GPT-Live, with Android, Wear OS and local desktop clients.

Docs live outside the repo, in the hvelv vault under `repos/gjetr-live/`.

## Use

```sh
npm ci
npm run build -w @gjetr-live/local       # the Electron client for local mode
alias gjetr-live="node $PWD/apps/host/bin/gjetr-live.mjs"

gjetr-live serve                         # host: codex app-server + GPT-Live + CoS (needs `codex login` with ChatGPT)
gjetr-live pair --name "Pixel" --kind phone   # prints an endpoint + QR code for the phone or watch app
gjetr-live ask "hvor mange terminaler kjører?"   # text to the CoS, answer printed
gjetr-live local &                       # local mode: this machine's mic and speaker
gjetr-live toggle                        # call / hang up the CoS (bind it to a key)
gjetr-live status
```

Hyprland: `bind = SUPER, F9, exec, gjetr-live toggle`. Push-to-talk: `bind = SUPER, F10, exec, gjetr-live ptt down` and `bindr = SUPER, F10, exec, gjetr-live ptt up`.

Prompts live in `prompts/`; a file with the same name in `~/.config/gjetr-live/prompts/` overrides it (`status` warns). Config: `~/.config/gjetr-live/config.json` (`listen`, `codex`, `cos`, `policy`).

## Test

- `npm run check`: typecheck + unit and contract tests (no Electron, no quota)
- `npm run test:sim`: real host + fake codex + headless Electron with a WAV mic
- `npm run test:cross`: Kotlin `:core` against `gjetr-live serve --fake`
- `npm run test:live`: real GPT-Live through codex (uses the ChatGPT quota; skips above 95 %)
