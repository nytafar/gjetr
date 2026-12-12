import { describe, expect, it } from 'vitest';
import { combineTargets } from '../src/combine.ts';
import { echoTargets } from '../src/testing/index.ts';
import type { DelegationEvent, Targets } from '../src/ports.ts';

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
		expect((await collect(t.delegate('hc:t1', { id: 'd', text: 'hei' }))).at(-1)).toMatchObject({ type: 'result', text: 'B: hei' });
		expect(await collect(t.delegate('nope', { id: 'e', text: 'x' }))).toEqual([{ type: 'failed', message: 'ukjent linje nope' }]);
	});
});
