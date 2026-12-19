# Native view bridge fixtures (design 07, F2)

What goes between the phone app and the plugin's native view in its WebView, one sample per message. The
page's end is `apps/ui/src/native/bridge.ts` (tested in `apps/ui/src/native/live.test.ts` and
`hostSession3.test.ts`), the app's end `android/app-phone/.../hybrid/SessionBridge.kt` and `SessionBridge3.kt`
(tested in `SessionBridgeTest` and `SessionBridge3Test`). Both read these files: a change to the bridge
changes them, and both sides' tests follow.

The bridge is not the wire protocol. It is local to one phone: the page posts strings to the app through
`window.gjetrBridge` (Android's web message listener, answered only for the app's own origin), and the app
answers through the same object. Every message has `v: 1` and a `t`. A side that gets a `t` it does not know
ignores it.

From the app (`app.*`):

| `t` | What |
|---|---|
| `state` | The session's phase as the app sets it: `opening` when it (re)subscribes. The page takes `live` from the subscription's `sub.snap` and `sub.patch`, and `closed` or `failed` from its `sub.end` (its code, and the host's `message` when there is one), so every shell says the same. `waiting`, `closed` and `failed` with `code` and `message` are still read here; `loadingEarlier`. |
| `term` | The terminal's facts the host's session does not hold: its `attention`, whether the `link` is up, its `name`. |
| `sub` | Protocol 3's session subscription (`m`: `sub.snap`, `sub.patch` or `sub.end`, its header's fields and the `body` as the host sent it). |
| `reply` | The answer to a page request with that `id`: `ok: true` (with `body`, the host's answer to a `req`), or `ok: false` with the host's error `code` and `message`. |

From the page (`page.*`):

| `t` | What |
|---|---|
| `ready` | The page listens. The app sends the state, the terminal and the session as one `sub.snap`, then each `sub.patch`. |
| `resync` | The page saw a rev hole, or the reader asked to try again: the session as one snapshot again. |
| `req` | A protocol 3 request (`body`: `session.prompt`, `session.answer`, `session.interrupt`, `session.queue`, `session.setting`, `session.earlier`), sent on as it is. |
| `prompt` | Send `text` now, steer the running turn (`when: steer`), or hold it in the host's queue until the turn ends (`when: queue`). |
| `answer` | Answer the waiting request `requestId` (the protocol's `WaitingAnswer`). |
| `interrupt` | Stop the agent. |
| `queue` | An action on one of the host's prompt rows: `edit` (take it back out), `discard`, `send-now`, `retry`, `send-anyway`. |
| `setting` | Set the session's `model`, `effort` or `mode`. |
| `earlier` | Fetch older turns. |
| `terminal` | Open the terminal tab. No reply. |

The page sends `prompt`, `answer`, `interrupt`, `queue`, `setting` and `earlier` as protocol 3's `req`
(apps/ui/src/native/live.ts, `SessionRequests`); their samples stay for the app's `BridgeCodec`
(`SessionBridgeTest`). v1's `frame` (the host's `session.*` frames) is gone: the app passes on protocol 3's
subscription only.
