# Protocol 3 fixtures (design 11)

Written by `node packages/protocol/scripts/write-v3-fixtures.ts` from `packages/protocol/test/v3-fixtures.ts`
(v1's fixtures for the content protocol 3 keeps, plus samples of its own); `packages/protocol/test/v3.test.ts`
fails when the files and the builder differ. Change the builder, then run the writer.

- `valid/<host|client>.<name>.json`: one message each, as `{dir, opens, header, body?, bodyText?, what?, passthrough?}`.
  `opens` says who parses the body: `shell` (the link, calls and lines, alerts, terminals, usage, device settings)
  or `pages` (the workspace, sessions, request answers; the shell routes them by `sub` and `rid` only). `what`
  names the subscription a `sub.*` body belongs to. `passthrough`: a body no schema here knows (a content kind
  added later, or not JSON at all): the shell must pass it on unchanged.
- `invalid/`: messages the TS schemas reject, each with `why`.
- `binary.json`: every valid message as the exact bytes on the wire (`messages[].parts`, hex; a body over
  60 KiB is several parts), terminal and hc pipe frames (`frames`), and broken messages (`invalid`) every
  decoder must refuse.

Read by TS (`packages/protocol/test/v3.test.ts`, also the type check binding the session schema to the
plugin's `Turn` in `v3-session.types.test.ts`), Kotlin (`android/core/.../Protocol3FixturesTest.kt`) and Rust
(`apps/local-rs/src/protocol3.rs`).
