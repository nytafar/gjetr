import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentOf, HerdrState, isAgentTerminal, seenTurn, SeenTracker, type HerdrChange, type HerdrInput, type SeenTerminal } from '../src/index.ts';

const dir = join(import.meta.dirname, '../../../fixtures/herdr');

describe('fixtures/herdr', () => {
	for (const name of readdirSync(dir)) {
		it(name, () => {
			const s = new HerdrState();
			for (const line of readFileSync(join(dir, name, 'events.jsonl'), 'utf8').split('\n')) {
				if (line.trim()) s.apply(JSON.parse(line) as HerdrInput);
			}
			const docFile = join(dir, name, 'doc.json');
			if (existsSync(docFile)) s.apply({ kind: 'doc', value: JSON.parse(readFileSync(docFile, 'utf8')) });
			const expected = JSON.parse(readFileSync(join(dir, name, 'expected.json'), 'utf8')) as Record<string, unknown>;
			const terminals = s.terminals().map((t) => ({
				address: t.address, state: t.state, attention: s.attention(t), turn: t.turn, seenTurn: seenTurn(t), pinned: s.pinned(t),
				agent: agentOf(t) ?? null, isAgent: isAgentTerminal(t), ...s.placement(t.address),
			}));
			expect(terminals).toEqual(expected.terminals);
			expect(s.spaces()).toEqual(expected.spaces);
			if (expected.machines) expect(s.machines()).toEqual(expected.machines);
		});
	}
});

describe('HerdrState', () => {
	it('tells watchers what changed, and nothing for dropped events', () => {
		const s = new HerdrState();
		const got: HerdrChange[] = [];
		s.watch((c) => got.push(c));
		s.apply({ kind: 'snapshot', seq: 5, terminals: [{ address: 't1', state: 'live' }] });
		s.apply({ kind: 'event', event: { seq: 4, type: 'turn', terminal: 't1', data: { turn: 3 } } });
		s.apply({ kind: 'event', event: { seq: 6, type: 'turn', terminal: 't1', data: { turn: 3 } } });
		s.apply({ kind: 'event', event: { seq: 7, type: 'keep', terminal: 't1', data: { keep: true } } });
		expect(got.map((c) => (c.reset ? 'reset' : c.terms.join()))).toEqual(['reset', 't1']);
	});

	it('leaves out the hidden dictation terminal, from the snapshot and from events', () => {
		const s = new HerdrState();
		const dictation = { 'gjetr.dictation': 'auto' };
		s.apply({ kind: 'snapshot', seq: 1, terminals: [{ address: 't1', state: 'live', argv: ['claude'] }, { address: 't2', state: 'live', argv: ['claude'], labels: dictation }] });
		expect(s.terminals().map((t) => t.address)).toEqual(['t1']);
		s.apply({ kind: 'event', event: { seq: 2, type: 'created', terminal: 't3', data: { address: 't3', state: 'live', argv: ['claude'], labels: dictation } } });
		s.apply({ kind: 'event', event: { seq: 3, type: 'status', terminal: 't3', data: { status: { state: 'working' } } } });
		expect(s.terminals().map((t) => t.address)).toEqual(['t1']);
	});
});

describe('SeenTracker', () => {
	const live = (turn: number, seen?: number, state = 'idle'): SeenTerminal => ({
		state: 'live', status: { state }, turn, labels: seen === undefined ? {} : { 'herdr.seen': String(seen) },
	});

	it('writes only while looking, once per turn, only upwards and also when missing', async () => {
		const writes: number[] = [];
		const t = new SeenTracker(async (turn) => void writes.push(turn));
		t.update(live(3, 2));
		expect(writes).toEqual([]);
		t.setLooking(true);
		expect(writes).toEqual([3]);
		t.update(live(3, 3));
		t.update(live(3, 2)); // marked unread elsewhere while still on screen: not overruled
		expect(writes).toEqual([3]);
		t.update(live(4, 2, 'working'));
		expect(writes).toEqual([3, 4]);
		t.setLooking(false);
		t.update(live(5, 4));
		t.setLooking(true);
		expect(writes).toEqual([3, 4, 5]);
		const fresh = new SeenTracker(async (turn) => void writes.push(turn));
		fresh.update(live(0));
		fresh.setLooking(true);
		expect(writes).toEqual([3, 4, 5, 0]);
	});

	it('leaves terminals that are not live or never reported, and tries again after a failed write', async () => {
		let fail = true;
		const writes: number[] = [];
		const t = new SeenTracker(async (turn) => {
			if (fail) throw new Error('no');
			writes.push(turn);
		});
		t.setLooking(true);
		t.update({ state: 'live', status: null, turn: 2, labels: {} });
		t.update({ state: 'finished', status: { state: 'idle' }, turn: 2, labels: {} });
		t.update(live(2, 1));
		await Promise.resolve();
		await Promise.resolve();
		fail = false;
		t.update(live(2, 1));
		expect(writes).toEqual([2]);
	});
});
