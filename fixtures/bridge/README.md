# Native view bridge fixtures (design 07, F2)

What goes between the phone app and the plugin's native view in its WebView, one sample per message. The
page's end is `apps/ui/src/native/bridge.ts` (tested in `apps/ui/src/native/live.test.ts`), the app's end
`android/app-phone/.../hybrid/SessionBridge.kt` (tested in `SessionBridgeTest`). Both read these files: a
change to the bridge changes them, and both sides' tests follow.

The bridge is not the wire protocol. It is local to one phone: the page posts strings to the app through
`window.gjetrBridge` (Android's web message listener, answered only for the app's own origin), and the app
answers through the same object. Every message has `v: 1` and a `t`. A side that gets a `t` it does not know
ignores it.

From the app (`app.*`):

| `t` | What |
|---|---|
| `state` | The session's phase: `opening`, `live`, `waiting` (the link is down), `closed` or `failed` with `code` and `message`; `loadingEarlier`. |
| `term` | The terminal's facts the host's session does not hold: its `attention`, whether the `link` is up, its `name`. |
| `frame` | A `session.snapshot`, `session.patch` or `session.page` from the host, as the host sent it, once the app holds it. |
| `reply` | The answer to a page request with that `id`: `ok: true` (with `answered`, the host's `session.answered`, for an answer), or `ok: false` with the host's error `code` and `message`. |

From the page (`page.*`):

| `t` | What |
|---|---|
| `ready` | The page listens. The app sends the state, the terminal and the session as one snapshot, then each frame. |
| `resync` | The page saw a rev hole, or the reader asked to try again: the session as one snapshot again. |
| `prompt` | Send `text` now, steer the running turn (`when: steer`), or hold it in the host's queue until the turn ends (`when: queue`). |
| `answer` | Answer the waiting request `requestId` (the protocol's `WaitingAnswer`). |
| `interrupt` | Stop the agent. |
| `queue` | An action on one of the host's prompt rows: `edit` (take it back out), `discard`, `send-now`, `retry`, `send-anyway`. |
| `setting` | Set the session's `model`, `effort` or `mode`. |
| `earlier` | Fetch older turns; they arrive as a `frame` with a `session.page`. |
| `terminal` | Open the terminal tab. No reply. |

The `frame` samples are built from `fixtures/protocol/valid` and change with them.
