// Runs gjetr-live's own Claude fold (the host's golden path: plugin reducers -> host drafts -> project())
// on a Claude Code transcript and writes the wire turns as JSON for the demo.
// Usage: node scripts/export-turns.ts <transcript.jsonl> <out.json> [lastTurns]
import { readFileSync, writeFileSync } from 'node:fs';
const ROOT = new URL('../../..', import.meta.url).pathname.replace(/\/$/, '');
const { ClaudeFold } = await import(`${ROOT}/apps/host/test/golden.ts`);
const { project } = await import(`${ROOT}/packages/conversation/src/index.ts`);
const { turnWindow } = await import(`${ROOT}/node_modules/@gjetr-live/plugin/dist/turns.js`);
const { claudePending } = await import(`${ROOT}/apps/host/src/session/view.ts`);

const [src, out, lastArg] = process.argv.slice(2);
const last = lastArg ? Number(lastArg) : Infinity;
const lines = readFileSync(src, 'utf8').split('\n').filter((l) => l.trim());
const f = new ClaudeFold();
f.transcript.window = turnWindow(10000);
const B = 2000;
for (let i = 0; i < lines.length; i += B) f.feed(lines.slice(i, i + B));
const s = f.state;
let turns = project(s, 'all');
const total = turns.length;
if (turns.length > last) turns = turns.slice(-last);
const data = { source: src.split('/').pop(), lines: lines.length, totalTurns: total, earlier: s.earlierIds.length, facts: s.facts, pending: claudePending(s), inAgent: [...(f.transcript.pendingQueue ?? [])], turns };
writeFileSync(out, JSON.stringify(data));
console.log(`${out}: ${turns.length}/${total} turns, ${(JSON.stringify(data).length / 1e6).toFixed(1)} MB`);
