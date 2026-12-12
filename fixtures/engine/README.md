# Engine replays

Real calls from the line log, replayed through the engine with a fake voice and fake targets
(`packages/engine/test/replay.test.ts`). Words are replaced by neutral text; order, timing (`t`, ms
since the call started), ids and which handoffs repeat which are kept.

One step per line: `call-start`, `call-end`, `user` / `assistant` (a final transcript), `handoff`
(`id`, `text`), `progress` and `result` (`id`, `text`, what CoS answered that delegation), and
`said` (`id`, what the host that took the call spoke; the replay ignores it).

- `cos-handoff-flood.jsonl`: the CoS call of 12 Dec 2026, 16:15–16:24 UTC. The voice re-emitted
  one utterance's handoff 74 times; 81 CoS turns for 6 requests, 47 results spoken.
