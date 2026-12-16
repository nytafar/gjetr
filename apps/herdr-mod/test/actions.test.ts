import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module shipped with the mod
import { lineForTerminal, perform, status, summary } from '../mod/actions.js';

type Call = { command: string; args: string[] };
function fakeExec(script: (c: Call, n: number) => { code: number; stdout?: string; stderr?: string }) {
	const calls: Call[] = [];
	const exec = async (command: string, args: string[]) => {
		const c = { command, args };
		calls.push(c);
		const r = script(c, calls.length);
		return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
	};
	return { exec, calls };
}
const noWait = async () => {};

describe('herdr mod actions', () => {
	it('maps a terminal to its session line', () => {
		expect(lineForTerminal('t7')).toBe('hc:t7');
		expect(lineForTerminal('server/t7')).toBe('hc:server/t7');
		expect(lineForTerminal(null)).toBeNull();
	});

	it('dials through gjetr-live', async () => {
		const { exec, calls } = fakeExec(() => ({ code: 0, stdout: 'cos: starting\n' }));
		expect(await perform(exec, { kind: 'dial', line: 'cos' }, noWait)).toEqual({ ok: true, text: 'cos: starting' });
		expect(calls).toEqual([{ command: 'gjetr-live', args: ['dial', 'cos'] }]);
	});

	it('starts local mode in a kept hc terminal when it is not running, then dials again', async () => {
		const { exec, calls } = fakeExec((c, n) => {
			if (c.args[0] === 'dial') return n === 1 ? { code: 1, stderr: 'local mode is not running (start `gjetr-live local`)' } : { code: 0, stdout: 'hc:t7: starting' };
			if (c.args[0] === 'status') return { code: 0, stdout: JSON.stringify({ host: { name: 'desktop' }, local: { link: 'up', call: null } }) };
			return { code: 0 };
		});
		expect(await perform(exec, { kind: 'dial', line: 'hc:t7' }, noWait)).toEqual({ ok: true, text: 'hc:t7: starting' });
		expect(calls.map((c) => `${c.command} ${c.args.join(' ')}`)).toEqual([
			'gjetr-live dial hc:t7',
			'hc run --bg --keep --no-parent --no-notify --name gjetr-live-local -- gjetr-live local',
			'gjetr-live status --json',
			'gjetr-live dial hc:t7',
		]);
	});

	it('hang up reports the error text when it fails', async () => {
		const { exec } = fakeExec(() => ({ code: 1, stderr: 'local mode is not running (start `gjetr-live local`)\n' }));
		expect(await perform(exec, { kind: 'hangup' }, noWait)).toEqual({ ok: false, text: 'local mode is not running (start `gjetr-live local`)' });
	});

	it('summarises status', async () => {
		const { exec } = fakeExec(() => ({ code: 1, stdout: JSON.stringify({ host: null, hostError: 'no host running here' }) }));
		expect(summary(await status(exec))).toBe('The host is not running: no host running here');
		expect(summary({ host: { name: 'box' }, lines: [{ unheard: 2 }], local: { call: null } })).toBe('box: ready, 2 answers wait');
		expect(summary({ host: { name: 'desktop' }, local: { call: { lineId: 'cos', phase: 'active', muted: true } } })).toBe('On a call: cos (active, muted)');
		const missing = await status(async () => Promise.reject(new Error('spawn gjetr-live ENOENT')));
		expect(summary(missing)).toMatch(/ENOENT/);
	});
});
