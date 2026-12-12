# Terminal recordings

Real `terminal.attach` streams from hc, for replay in clients (design 04, 8): the fake host plays them on
`t1` (`claude-code`) and `t2` (`codex`), and the Android app replays them in an instrumented test.

Each recording is two files:

- `<name>.bin`: the frames hc sent on the attach channel, in hc's framed format:
  `[channel u32 LE][kind u8][len u32 LE][payload]`, channel rewritten to 1. Kinds are hc's: 0 DATA (the
  program's bytes, the first frame is hc's first paint), 3 RESIZE (u16 LE cols, u16 LE rows), 2 CLOSE.
  Feed DATA payloads to the emulator in order. On the client WebSocket the same bytes arrive as
  `[streamId u32 LE][kind u8][payload]`, with DATA cut into pieces of at most 64 KiB.
- `<name>.json`: how it was recorded: `agent`, `argv`, `cols` × `rows` (the active viewer's size, so the
  agent drew for it), `history`, `hc` version, the `keys` typed and when, and `timesMs`: each frame's
  time since the attach reply, for replay at the recorded pace.

Made with `node scripts/record-attach.ts claude-code|codex`, which starts the agent in an empty temp
folder (nothing private on screen), types a short prompt, records, and removes the terminal.

| name | what |
|---|---|
| `claude-code` | Claude Code 2.1 at 52×30: start screen, a prompt typed, the answer drawn with synchronized output, done |
| `codex` | Codex 0.174 at 52×30: start screen, a prompt typed, the answer streamed, done |
