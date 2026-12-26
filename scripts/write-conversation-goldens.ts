// Writes fixtures/conversation/<agent>/<case>/golden.json: what the host reads in each source beside its turns,
// read once by a person, then held by apps/host/test/conversation.test.ts.
// Run: node scripts/write-conversation-goldens.ts
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { golden } from '../apps/host/test/golden.ts';

const root = join(import.meta.dirname, '../fixtures/conversation');
let n = 0;
for (const agent of ['claude', 'codex'] as const) {
	let cases: string[] = [];
	try {
		cases = readdirSync(join(root, agent));
	} catch {
		continue;
	}
	for (const c of cases) {
		writeFileSync(join(root, agent, c, 'golden.json'), JSON.stringify(golden(agent, join(root, agent, c)), null, 2) + '\n');
		n++;
	}
}
console.log(`wrote ${n} goldens`);
