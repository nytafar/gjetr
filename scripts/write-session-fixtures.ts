// Writes fixtures/session/<case>/{open.json, script.jsonl} from the synthetic builders in
// packages/conversation/src/testing/sessions.ts. Run: node scripts/write-session-fixtures.ts
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionCases } from '../packages/conversation/src/testing/sessions.ts';

const dir = join(import.meta.dirname, '../fixtures/session');
for (const c of sessionCases()) {
	const d = join(dir, c.name);
	rmSync(d, { recursive: true, force: true });
	mkdirSync(d, { recursive: true });
	writeFileSync(join(d, 'open.json'), JSON.stringify(c.open, null, 2) + '\n');
	writeFileSync(join(d, 'script.jsonl'), c.script.map((l) => JSON.stringify(l)).join('\n') + (c.script.length ? '\n' : ''));
}
console.log(`wrote ${sessionCases().length} cases to ${dir}`);
