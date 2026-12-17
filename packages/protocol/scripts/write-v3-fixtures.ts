// Writes fixtures/protocol3 (design 11): one file per message under valid/ and invalid/, and binary.json with
// every valid message as the exact bytes on the wire, for the Kotlin and Rust tests. The shell-opened
// messages are v1's fixtures without `v` and `t`; the rest are written here. Run after a change to the schemas:
//   node packages/protocol/scripts/write-v3-fixtures.ts
// The TS test (packages/protocol/test/v3.test.ts) checks that the files match what this writes.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildV3Fixtures } from '../test/v3-fixtures.ts';

const root = new URL('../../../', import.meta.url).pathname;
const out = join(root, 'fixtures/protocol3');
const v1 = (name: string) => JSON.parse(readFileSync(join(root, 'fixtures/protocol/valid', name), 'utf8')) as Record<string, unknown>;
const { valid, invalid, binary } = buildV3Fixtures(v1);
for (const dir of ['valid', 'invalid']) {
	rmSync(join(out, dir), { recursive: true, force: true });
	mkdirSync(join(out, dir), { recursive: true });
}
for (const [name, f] of Object.entries(valid)) writeFileSync(join(out, 'valid', `${name}.json`), JSON.stringify(f, null, '\t') + '\n');
for (const [name, f] of Object.entries(invalid)) writeFileSync(join(out, 'invalid', `${name}.json`), JSON.stringify(f, null, '\t') + '\n');
writeFileSync(join(out, 'binary.json'), JSON.stringify(binary, null, '\t') + '\n');
console.log(`wrote ${Object.keys(valid).length} valid, ${Object.keys(invalid).length} invalid, ${binary.messages.length} binary samples (${readdirSync(out).length} entries)`);
