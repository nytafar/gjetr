# Protocol fixtures

At least one valid and one invalid sample per message of wire protocol v1, named `<client|host>.<t>[.<variant>].json`;
fields added later (round 2: `LineInfo` extras, `call.state.held`, `error.reqId`; round 3, design 04: `hello.features`,
`welcome.features`) have their own variants.
Both the TS host (`packages/protocol`) and the Kotlin client (`android/core`) must accept every file in `valid/`
(and re-encode it to equal JSON) and reject every file in `invalid/`. Owned by the host track; change only with the schema.

`line.history` exists in both directions with different shapes: `client.line.history*.json` is the request
(`reqId, lineId, limit?`), `host.line.history*.json` the answer (`reqId, lineId, items`).

Clients that do not speak a message ignore its type (the Rust local client and the watch ignore `workspace*`,
`term.*` and `ack`), so for them an invalid sample of such a type decodes to "ignored", not to an error.

## Design 04 (herdr client), phase 1

- `ack`: answer to a request without an answer of its own (`term.mark`).
- `workspace`, `workspace.patch`, `workspace.sync`: sent only to links whose `welcome.features` has `workspace`.
  `host.workspace.trimmed.json` is a workspace sent without `title` and `where` (the host leaves them out when the
  message would pass 200 KiB). A patch applies only when its `rev` is exactly one above the client's.
- `term.looking`, `term.mark`, `term.attach`, `term.attached`, `term.detach`, `term.closed`: feature `term`.
  `term.attach` errors come as `error{reqId, code}` with code `unknown-terminal`, `unavailable` or
  `too-many-streams` (`host.error.term.json`).

`binary/frames.json` has byte-exact samples of the binary terminal frames on the same WebSocket:
`[streamId u32 LE][kind u8][payload]`, kinds 0 DATA, 1 CREDIT (u32 LE), 3 RESIZE (u16 LE cols, u16 LE rows),
4 FOCUS (1/0), 6 AUTOMATIC_INPUT. Each entry has the frame as `hex` and its parts (`streamId`, `kind`, and
`payloadHex`, `credit` or `cols`/`rows`). Recordings of real attach streams are in `fixtures/terminal/`.

## Design 05 (the session view, the native view), phase 2

Feature `session`: `session.open|close|earlier|prompt|queue|answer|interrupt|setting|complete|item`,
`term.decide`, `host.setting`, `term.start`, `term.stop`, `claude.hook` (client) and
`session.snapshot|patch|page|answered|closed|completions|itemData`, `host.settings`, `term.started`,
`claude.hook.state` (host). Feature `ui`: `ui.focus`. The view model inside them (`Turn`, `Item`,
`SessionInfo`, `PendingRequest`, `WaitingAnswer`, `PromptRow`, `TurnPatch`) is `packages/conversation`'s
zod schema. `session.complete`, `session.item` and their answers are phase 3 (the host answers
`error{code: unsupported}` until then). Errors are `error{reqId, code}` with the codes in
`SESSION_ERRORS` (`host.error.session.json`). `Term` gains `session` (`claude-code` | `codex`),
`sessionWhy` and `request` (`host.workspace.patch.session.json`). `term.start.agent` is `claude`,
`codex` (managed, with the native view), `codex-plain` (a plain terminal) or `shell`.

`host.session.snapshot.codex.json` holds one item of every type (`kitchen` turn).
Scripted sessions for the phone and the fake host are in `fixtures/session/`.

## Design 06 (call parking)

Feature `park`: a client that asks for it in `hello.features` can be parked. `call.parked` (the host stopped the
voice session; the call goes on), `call.wake` (something waits to be said: answer with `call.resume{why: wake}`),
`call.resume{callId, media, why: speech | tap | wake}` and its answer `call.resumed{callId, media}`. A client
without the feature never gets any of them. `host.setting` gains `parkAfterSec` (0..600, 0 = never) and both of
its fields are optional; the host answers `error{reqId, code: bad-setting}` to one with neither. `host.settings`
carries `parkAfterSec` from a host that parks (an older host leaves it out).
