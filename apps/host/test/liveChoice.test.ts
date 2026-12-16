// Which lines the fused provider takes (design 09, ADR-0003).
import { describe, expect, it } from 'vitest';
import { HerdrState } from '@gjetr-live/herdr';
import { fusedBindingFor } from '../src/session/liveChoice.ts';
import { readBindings } from '../src/session/managed.ts';

const term = (address: string, o: Record<string, unknown>) => ({ address, argv: ['sh'], cwd: '/w', state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 1, foreground: null, ...o });
const server = (address: string, id: string, extra: Record<string, string> = {}) =>
	term(address, { labels: { 'gjetr.codex': id, 'gjetr.codex.role': 'server', 'gjetr.codex.sock': `/s/${id}.1.sock`, 'gjetr.codex.bin': '/bin/codex', 'gjetr.codex.gen': '1', 'gjetr.codex.scope': 'cwd:/w', ...extra } });
const tui = (address: string, id: string) => term(address, { argv: ['codex'], status: { app: 'codex', state: 'idle' }, labels: { 'gjetr.codex': id, 'gjetr.codex.role': 'tui', 'gjetr.codex.thread': 'th', 'gjetr.codex.gen': '1' } });

function world(terminals: unknown[]) {
	const s = new HerdrState();
	s.apply({ kind: 'snapshot', seq: 1, terminals });
	const b = readBindings(s.terminals());
	return (lineId: string, kind: 'session' | 'cos' = 'session') => fusedBindingFor({ id: lineId, kind }, (a) => s.terminal(a), b);
}

describe('fused or mediated, by line', () => {
	it('takes a local managed Codex with a thread, by its TUI or its server', () => {
		const pick = world([server('t1', 'b1', { 'gjetr.codex.thread': 'th' }), tui('t2', 'b1')]);
		expect(pick('hc:t2')).toMatchObject({ bindingId: 'b1', thread: 'th', sock: '/s/b1.1.sock' });
		expect(pick('hc:t1')).toMatchObject({ bindingId: 'b1' });
	});

	it('takes an empty managed Codex too: the call starts its thread', () => {
		expect(world([server('d1', 'draft')])('hc:d1')).toMatchObject({ bindingId: 'draft', thread: null });
	});

	it('leaves plain Codex, Claude Code, another machine and the CoS line to the mediated provider', () => {
		const pick = world([
			term('p1', { argv: ['codex'], status: { app: 'codex', state: 'idle' } }),
			term('c1', { argv: ['claude'], status: { app: 'claude-code', state: 'idle' } }),
			server('mac/r1', 'remote', { 'gjetr.codex.thread': 'th' }),
		]);
		expect(pick('hc:p1')).toBeNull();
		expect(pick('hc:c1')).toBeNull();
		expect(pick('hc:mac/r1')).toBeNull();
		expect(pick('cos', 'cos')).toBeNull();
		expect(pick('hc:gone')).toBeNull();
	});
});
