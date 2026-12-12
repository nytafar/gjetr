// The repo is public (design 05, 4.9): the session view's fixtures hold no private content. They
// must not name Lasse's home, an email address, his machines or his vault. Older fixtures
// (protocol, herdr, terminal) predate the rule and keep made-up names like "hvelv"; the new
// folders are checked in full, and so is every design 05 protocol sample.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '../fixtures');
const DIRS = ['conversation', 'session'];
const PROTOCOL_05 = /^(client|host)\.(session|term\.(start|started|stop|decide|pending|answer|waiting)|host\.setting|ui\.focus|claude\.hook|error\.session|workspace\.patch\.session)/;
const FORBIDDEN: Array<[string, RegExp]> = [
	['home folder', /\/home\/lasse\b/i],
	['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
	['vault', /hvelv/i],
	['machine', /\b(oma|asher|elite|martinmain|rohan|pakkesel)\b/i],
	['name', /\blasse\b/i],
];

function* files(dir: string): Generator<string> {
	if (!existsSync(dir)) return;
	for (const n of readdirSync(dir)) {
		const p = join(dir, n);
		if (statSync(p).isDirectory()) yield* files(p);
		else yield p;
	}
}

it('session view fixtures hold no private content', () => {
	const bad: string[] = [];
	const all = [...DIRS.flatMap((d) => [...files(join(root, d))]), ...[...files(join(root, 'protocol'))].filter((f) => PROTOCOL_05.test(f.split('/').at(-1)!))];
	expect(all.length).toBeGreaterThan(20);
	for (const f of all) {
		if (f.endsWith('NOTICE')) continue;
		const text = readFileSync(f, 'utf8');
		for (const [what, re] of FORBIDDEN) {
			const m = re.exec(text);
			if (m) bad.push(`${f.slice(root.length + 1)}: ${what} (${m[0]})`);
		}
	}
	expect(bad).toEqual([]);
});
