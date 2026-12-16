import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { realHcCli, sendRefusal } from '../src/node.ts';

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
