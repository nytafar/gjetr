import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lastAssistantText } from '../src/index.ts';
import { realHcCli, sendRefusal, TAIL_LINES } from '../src/node.ts';

const refused = (error: object) => new Error(`hc send: ${JSON.stringify({ error })}`);

describe('sendRefusal', () => {
	it('retries a session that is done: it finished its turn and takes a prompt like an idle one', () => {
		expect(sendRefusal(refused({ hint: 'nothing was typed', kind: 'status_mismatch', message: 't1qb is done, not idle' }))).toEqual({ retry: true });
	});
	it('refuses a working or blocked session with its status', () => {
		expect(sendRefusal(refused({ kind: 'status_mismatch', message: 't7 is working, not idle' }))).toEqual({ started: false, status: 'working' });
		expect(sendRefusal(refused({ kind: 'blocked', message: 'a dialog' }))).toEqual({ started: false, status: 'blocked' });
		expect(sendRefusal(refused({ kind: 'busy' }))).toEqual({ started: false, status: 'working' });
	});
	it('is null for anything that is not a refusal', () => {
		expect(sendRefusal(new Error('hc send: connection refused'))).toBeNull();
	});
});

/** A fake `hc` that logs its arguments and refuses `--if idle` with the given error. */
function fakeHc(error: object | null) {
	const dir = mkdtempSync(join(tmpdir(), 'fake-hc-'));
	const log = join(dir, 'calls');
	const bin = join(dir, 'hc');
	const refusal = error ? JSON.stringify({ error }) : '';
	writeFileSync(bin, `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in *"--if idle"*) if [ -n '${refusal}' ]; then echo '${refusal}' >&2; exit 3; fi;; esac
echo '{"started":true,"wait":{"status":"done"}}'
`);
	chmodSync(bin, 0o755);
	return { bin, calls: () => readFileSync(log, 'utf8').trim().split('\n') };
}

describe('realHcCli send', () => {
	it('sends again without --if when the session is done', async () => {
		const hc = fakeHc({ kind: 'status_mismatch', message: 't1qb is done, not idle' });
		expect(await realHcCli(hc.bin).send('t1qb', 'hello', { timeoutS: 5 })).toEqual({ started: true, wait: { status: 'done' } });
		expect(hc.calls()).toEqual(['send --if idle --wait --timeout 5 t1qb hello --json', 'send --wait --timeout 5 t1qb hello --json']);
	});
	it('does not type into a working session', async () => {
		const hc = fakeHc({ kind: 'status_mismatch', message: 't1qb is working, not idle' });
		expect(await realHcCli(hc.bin).send('t1qb', 'hello', { timeoutS: 5 })).toEqual({ started: false, status: 'working' });
		expect(hc.calls()).toHaveLength(1);
	});
});

describe('realHcCli readTail', () => {
	/** An `hc file read` over a file of these lines that gives at most `most` of them at a time, as hc's 8 MB does. */
	function fakeFile(lines: string[], most: number) {
		const dir = mkdtempSync(join(tmpdir(), 'fake-hc-'));
		const bin = join(dir, 'hc');
		writeFileSync(join(dir, 'lines.json'), JSON.stringify(lines));
		writeFileSync(bin, `#!/usr/bin/env node
const lines = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(dir, 'lines.json'))}, 'utf8'));
const arg = (name) => Number(process.argv[process.argv.indexOf(name) + 1]);
const first = arg('--offset');
const some = lines.slice(first - 1, first - 1 + Math.min(arg('--limit'), ${most}));
console.log(JSON.stringify({ first, last: first + some.length - 1, lines: lines.length, text: some.map((l) => l + '\\n').join('') }));
`);
		chmodSync(bin, 0o755);
		return realHcCli(bin);
	}
	const said = (id: number, text: string) => JSON.stringify({ type: 'assistant', message: { id: `m${id}`, content: [{ type: 'text', text }] } });

	it('reads to the end of a file hc gives in parts, so the answer is the newest', async () => {
		const lines = [...Array.from({ length: TAIL_LINES + 500 }, (_, i) => said(i, `old ${i}`)), JSON.stringify({ type: 'user', message: { content: 'said: "how did it go"' } }), said(9999, 'It went well.')];
		const text = await fakeFile(lines, 700).readTail(null, '/t.jsonl');
		expect(text.trimEnd().split('\n')).toEqual(lines.slice(-TAIL_LINES));
		expect(lastAssistantText(text, 'how did it go')).toBe('It went well.');
	});
	it('reads a short file whole, and an empty one as nothing', async () => {
		expect(await fakeFile(['a', 'b'], 700).readTail(null, '/t.jsonl')).toBe('a\nb\n');
		expect(await fakeFile([], 700).readTail(null, '/t.jsonl')).toBe('');
	});
});
