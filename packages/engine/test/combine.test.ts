import { describe, expect, it } from 'vitest';
import { combineTargets } from '../src/combine.ts';
import { echoTargets } from '../src/testing/index.ts';
import { NotATerminal, type DelegationEvent, type Targets } from '../src/ports.ts';

const collect = async (it: AsyncIterable<DelegationEvent>) => {
	const out: DelegationEvent[] = [];
	for await (const e of it) out.push(e);
	return out;
};

describe('combineTargets', () => {
	it('lists all lines, routes by owner, survives a failing source', async () => {
		const a = echoTargets({ lines: [{ id: 'cos', kind: 'cos', title: 'CoS', state: 'idle', unheard: 0 }], prefix: 'A' });
		const b = echoTargets({ lines: [{ id: 'hc:t1', kind: 'session', title: 'S', state: 'idle', unheard: 0 }], prefix: 'B' });
		const broken: Targets = { list: () => Promise.reject(new Error('down')), delegate: () => (async function* () {})(), cancel: async () => {} };
		const t = combineTargets(a, broken, b);
		expect((await t.list()).map((l) => l.id)).toEqual(['cos', 'hc:t1']);
		expect((await collect(t.delegate('hc:t1', { id: 'd', text: 'hello' }))).at(-1)).toMatchObject({ type: 'result', text: 'B: hello' });
		expect(await collect(t.delegate('nope', { id: 'e', text: 'x' }))).toEqual([{ type: 'failed', message: 'unknown line nope' }]);
	});

	it('watch subscribes to every source that can watch, and stops them all', async () => {
		const fires: Array<() => void> = [];
		let stops = 0;
		const watching = (): Targets => ({ ...echoTargets(), watch: (h) => (fires.push(h), () => void stops++) });
		const t = combineTargets(watching(), echoTargets(), watching());
		let changes = 0;
		const stop = t.watch!(() => changes++);
		fires.forEach((f) => f());
		expect(changes).toBe(2);
		stop();
		expect(stops).toBe(2);
	});

	it('forwards read to the owner of the line; lines without read are not terminals', async () => {
		const a = echoTargets({ lines: [{ id: 'cos', kind: 'cos', title: 'CoS', state: 'idle', unheard: 0 }] });
		const b: Targets = { ...echoTargets({ lines: [{ id: 'hc:t1', kind: 'session', title: 'S', state: 'idle', unheard: 0 }] }), read: async (id, n) => `${id} ${n}` };
		const t = combineTargets(a, b);
		expect(await t.read!('hc:t1', 10)).toBe('hc:t1 10');
		await expect(t.read!('cos', 10)).rejects.toBeInstanceOf(NotATerminal);
		await expect(t.read!('nope', 10)).rejects.toBeInstanceOf(NotATerminal);
	});
});
