# Protocol fixtures

At least one valid and one invalid sample per message of wire protocol v1, named `<client|host>.<t>[.<variant>].json`;
fields added later (round 2: `LineInfo` extras, `call.state.held`, `error.reqId`) have their own variants.
Both the TS host (`packages/protocol`) and the Kotlin client (`android/core`) must accept every file in `valid/`
(and re-encode it to equal JSON) and reject every file in `invalid/`. Owned by the host track; change only with the schema.

`line.history` exists in both directions with different shapes: `client.line.history*.json` is the request
(`reqId, lineId, limit?`), `host.line.history*.json` the answer (`reqId, lineId, items`).
