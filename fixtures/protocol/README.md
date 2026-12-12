# Protocol fixtures

One valid and one invalid sample per message of wire protocol v1, named `<client|host>.<t>[.<variant>].json`.
Both the TS host (`packages/protocol`) and the Kotlin client (`android/core`) must accept every file in `valid/`
(and re-encode it to equal JSON) and reject every file in `invalid/`. Owned by the host track; change only with the schema.
