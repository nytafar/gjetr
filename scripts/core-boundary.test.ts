// Core packages must stay embeddable (Gjetr plugin, browsers): no node:*, obsidian or electron imports.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
// package dir -> subpaths (relative to src) that are allowed to be non-core
export const CORE: Record<string, string[]> = {
	'packages/protocol': [],
	'packages/engine': ['testing/node'],
	'packages/codex': ['appserver/node', 'testing/node'],
	'packages/transport': ['ws-host', 'ws-host3', 'ws-client-node'],
	'packages/client': ['browser', 'local-control', 'testing/node'],
	'packages/targets-hc': ['node'],
	'packages/hc': ['node'],
	'packages/herdr': [],
	'packages/conversation': [],
	'packages/usage': [],
};
const FORBIDDEN = /(?:from|import)\s*\(?\s*['"](node:[^'"]+|obsidian|electron|fs|path|child_process|os|net|ws)['"]/;

function* files(dir: string): Generator<string> {
	for (const n of readdirSync(dir)) {
		const p = join(dir, n);
		if (statSync(p).isDirectory()) yield* files(p);
		else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) yield p;
	}
}

it('core packages import no host modules', () => {
	const bad: string[] = [];
	for (const [pkg, allowed] of Object.entries(CORE)) {
		const src = join(root, pkg, 'src');
		try { statSync(src); } catch { continue; }
		for (const f of files(src)) {
			const rel = relative(src, f);
			if (allowed.some((a) => rel === `${a}.ts` || rel.startsWith(`${a}/`))) continue;
			const text = readFileSync(f, 'utf8');
			const m = FORBIDDEN.exec(text);
			if (m) bad.push(`${pkg}/src/${rel}: ${m[0]}`);
		}
	}
	expect(bad).toEqual([]);
});
