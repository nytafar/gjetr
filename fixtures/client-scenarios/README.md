# Client scenarios

The contract for client behaviour. The Kotlin `CallClient` (`android/core`) runs every file here with a fake
connector, a fake media peer and a fake clock. (A TS `CallClient` ran them too, until the desktop clients went
with protocol v1.)
Owned by the host track.

One step per line, in order:

| Step | Meaning |
|---|---|
| `{"out": <ClientMessage>}` | The next message the client sent (across reconnects) must equal this. Every sent message must be consumed by an `out` step by the end of the file. |
| `{"in": <HostMessage>}` | The host sends this on the current link. |
| `{"do": {"dial": "<lineId>"}}` | `dial(lineId)`; the fake peer's offer resolves at once. |
| `{"do": {"hangUp": true}}` | `hangUp()`. |
| `{"do": {"mute": true \| false}}` | `setMuted(..)`. |
| `{"do": {"sendText": {"line": "<id>", "text": "<t>"}}}` | `sendText(line, text)`. |
| `{"do": {"hold": true \| false}}` | `setHeld(..)`. |
| `{"do": {"markHeard": {"line": "<id>", "delegationIds": ["<id>", ...]}}}` | `markHeard(line, ids)`. |
| `{"do": {"media": "<MediaState>"}}` | The newest fake media peer reports this state. |
| `{"do": {"link": "down"}}` | The host closes the link; connects fail until `up`. |
| `{"do": {"link": "up"}}` | Connects succeed again (the client reconnects on its own timer). |
| `{"do": {"advance": <ms>}}` | Advance the fake clock. |
| `{"state": {...}}` | Subset of `ClientState` that must match (objects: listed keys only; arrays: same length, items matched as subsets; `null` must be `null`). |

After every step the runner lets pending async work finish before the next step.

Placeholders in string values: `"$callId"` binds to the first call id the client sends and must match it afterwards (in `in` steps it is replaced by the bound value); `"$offer"` is the fake peer's offer SDP, exactly `v=0 fake-offer`; `"$any"` matches any value.

Client rules the scenarios pin down:
- Connect on creation; send `hello` with `protocols: [1]` first on every link.
- Reconnect after a lost link or failed connect with delays 1 s, 2 s, 5 s, 5 s …; reset after `welcome`.
- `ClientState`: `link` (`down|connecting|up`), `host`, `lines`, `call` (`null` or `{callId, lineId, phase: starting|connecting|active, muted, held}`), `captions` (`{lineId, role, text, final}`; a partial is replaced, in place, by the next caption of the same role and line, also when the other role spoke in between; last 20), `attention` (`{lineId, text, delegationId?}`), `lastError` (`null` or `{code, message}`).
- `dial`: new call id, `phase: starting`, `lastError: null`, offer, then `call.start`. `call.accepted` → `connecting` (a duplicate is ignored). Media `connected` → `active`. Every media state is reported with `call.state{media}`.
- `call.rejected` → `call: null`, `lastError = {code, message}`. `call.ended` → `call: null`; reason `hangup` leaves `lastError` alone, any other reason sets `{code: reason, message: message ?? reason}`.
- Media `failed` → report it, then `call: null`, `lastError: {code: "media-failed", message: "media connection failed"}`.
- Link down during a call: keep the call for `limits.linkGraceMs` (from `welcome`); after that `call: null`, `lastError: {code: "link-lost", message: "lost the host"}`. On a new `welcome` whose snapshot lacks the call (and the call is past `starting`): `call: null`, `lastError: {code: "call-gone", message: "the call ended while the link was down"}`.
- `hangUp`: send `call.end`, close media, `call: null` at once.
- `setMuted`: mute the peer, update `call.muted`, send `call.state{muted}`.
- `setHeld`: update `call.held`, send `call.state{held}`. While held the mic is shut (whatever `muted` says) and playback is paused; `muted` keeps its own value and applies again after `hold: false`.
- `markHeard`: send `line.heard{lineId, delegationIds}`; `unheard` on the line changes only when the host's next `lines` says so.
- `line.screen` / `line.history` / `error` with a `reqId` answer requests (`line.read`, `line.history`); an answer to no pending request is ignored and does not touch `lastError`.
