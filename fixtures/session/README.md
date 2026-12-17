# Session view fixtures (design 05, 4.9 and 8)

Scripted sessions the phone's `:core` tests and the pages' tests (`apps/ui`) read. The fake host
(`gjetr-live serve --fake`) no longer replays them: it serves sessions from `fixtures/conversation`
through the host's own parsers (`apps/host/src/fakeAgents.ts`). Synthetic: written by `node scripts/write-session-fixtures.ts` from
`packages/conversation/src/testing/sessions.ts`. Do not edit by hand.

- `<case>/open.json`: the `session.snapshot` a `session.open` gets (the fake host adds `reqId`).
  `addr` is the fake workspace terminal it belongs to.
- `<case>/script.jsonl`: one object per line.
  - `{ "after": ms, "msg": <host message> }`: played in order after the open, `after` since the
    previous line.
  - `{ "on": "<client t>", "after": ms, "msg": <host message> }`: played when that request arrives.
  - `$reqId`, `$promptId` and `$text` stand for the request's values.
  - `rev` chains from the snapshot, separately for the timed lines and for each request's reactions.
    A replaying host renumbers `rev` (and `sessionKey` after a rotation) for the session as it is.

| Case | Terminal | What it shows |
|---|---|---|
| `claude-working` | t6 | A live Claude turn: a group runs, an edit becomes a change, a command, the answer. `session.prompt`: rows `sending` → `sent`, then the turn lands and the row goes. |
| `claude-question` | t7 | A waiting AskUserQuestion, shown but not answerable (`later`); `session.answer` → `unsupported`. |
| `claude-rotate` | t5 | `/clear`: a new `session.snapshot` with `replaces` after 3 s. |
| `codex-approval` | t2 | A Codex command approval (`answerable.now: yes`). `session.answer`: `session.answered`, `sent`, then resolved, the command runs, a diff, the answer. `session.setting`: info confirms the model. |
| `codex-first-message` | t8 | Managed Codex before its first message: an empty session. `session.prompt`: a row, then rotation to the thread (`addr` t11), then the answer. |
| `codex-unconfirmed` | t9 | A row Codex never confirmed (U71). `session.queue {retry}`: sending, then it lands. |
| `long-500` | t4 | 500 turns: the newest 20, `earlier: 480`; the fake host serves `session.earlier` pages. |
| `oversized` | t10 | Every wire cut (4.7): a 32 000-character text and prompt with `cut`, a 2 KiB output tail, a 2 KiB raw head, 200 calls with `more`, a 32 KiB diff. |
