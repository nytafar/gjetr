// What a terminal's row says of its agent beyond its state now: when its last turn ended, only where that is
// known; how many prompts the host holds for it; and what asked for it.
import { describe, expect, it } from 'vitest';
import { workspaceFeed } from '../src/herdr/workspaceFeed.ts';
import type { HostBody, Term } from '@gjetr/protocol';
import { agentHost, claude, ended, replied, said } from './agentHost.ts';

const T = Date.parse('2026-12-12T11:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function feed(h: ReturnType<typeof agentHost>) {
	const sent: HostBody[] = [];
	const f = workspaceFeed({ state: h.herdr, clock: h.clock, hostName: 'box', lineIdOf: () => null, extras: (t) => h.svc.extras(t), hidden: (t) => h.svc.hidden(t) });
	h.svc.bind(() => f.touch());
	f.join((b) => void sent.push(b));
	/** The row as a client holds it. */
	const row = (addr = 't3'): Term | undefined => sent.flatMap((b) => ((b.t === 'workspace' || b.t === 'workspace.patch') && b.terms ? b.terms : [])).findLast((t) => t.addr === addr);
	const status = async (state: string, ms: number) => {
		h.herdr.apply({ kind: 'event', event: { seq: 0, type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state }, status_ms: ms } } });
		await h.settle();
	};
	return { row, status };
}

describe('Term.lastTurnEndedAt', () => {
	it('is when the host saw it stop working, and stays through the next turn', async () => {
		const h = agentHost({ file: [said('hello')], terms: [claude('idle', { status_ms: T })] });
		const f = feed(h);
		await h.settle();
		// Idle since then: not known to be a turn's end.
		expect(f.row()?.statusAt).toBe(iso(T));
		expect(f.row()?.lastTurnEndedAt).toBeUndefined();
		await f.status('working', T + 1000);
		await f.status('blocked', T + 2000);
		expect(f.row()?.lastTurnEndedAt).toBeUndefined();
		await f.status('idle', T + 3000);
		expect(f.row()?.lastTurnEndedAt).toBe(iso(T + 3000));
		await f.status('working', T + 4000);
		expect(f.row()?.lastTurnEndedAt).toBe(iso(T + 3000));
	});

	it('is what hc says when it is done, and not guessed over a gap', async () => {
		const h = agentHost({ terms: [claude('done', { status_ms: T }), claude('working', { address: 't4', status_ms: T })] });
		const f = feed(h);
		await h.settle();
		expect(f.row()?.lastTurnEndedAt).toBe(iso(T));
		// hc was away for a while: t4 rests now, since some time that may not be its turn's end.
		h.herdr.apply({ kind: 'missed', seq: 9, terminals: [claude('idle', { status_ms: T + 9000 }), claude('idle', { address: 't4', status_ms: T + 9000 })] });
		await h.settle();
		expect(f.row('t4')?.statusAt).toBe(iso(T + 9000));
		expect(f.row('t4')?.lastTurnEndedAt).toBeUndefined();
	});

	it('stays through the next turn when only hc’s done said it, also one from before the host looked, until a gap', async () => {
		const h = agentHost({ file: [said('hello')], terms: [claude('done', { status_ms: T })] });
		const f = feed(h);
		await h.settle();
		await f.status('working', T + 1000);
		expect(f.row()?.lastTurnEndedAt).toBe(iso(T));
		// Done with no word of the work before it: hc's own is enough.
		await f.status('unknown', T + 2000);
		await f.status('done', T + 3000);
		await f.status('working', T + 4000);
		expect(f.row()?.lastTurnEndedAt).toBe(iso(T + 3000));
		h.herdr.apply({ kind: 'missed', seq: 9, terminals: [claude('working', { status_ms: T + 9000 })] });
		await h.settle();
		expect(f.row()?.lastTurnEndedAt).toBeUndefined();
	});

	it('is not an older turn’s end when the newest does not say, nor one from before a gap', async () => {
		const h = agentHost({ file: [said('one'), replied('a'), ended(), said('two'), replied('b')], terms: [claude('idle', { status_ms: T })] });
		const f = feed(h);
		await h.link().ask({ t: 'agent.read', addr: 't3', turns: 1 });
		await h.settle();
		expect(f.row()?.lastTurnEndedAt).toBeUndefined();
		await f.status('working', T + 1000);
		await f.status('idle', T + 2000);
		expect(f.row()?.lastTurnEndedAt).toBe(iso(T + 2000));
		h.herdr.apply({ kind: 'missed', seq: 9, terminals: [claude('idle', { status_ms: T + 9000 })] });
		await h.settle();
		expect(f.row()?.lastTurnEndedAt).toBeUndefined();
	});

	it('comes from the conversation once that is read', async () => {
		const h = agentHost({ file: [said('hello'), replied('hi'), ended()] });
		const f = feed(h);
		await h.settle();
		expect(f.row()?.lastTurnEndedAt).toBeUndefined();
		const page = await h.link().ask<{ turns: Array<{ endedTs?: string }> }>({ t: 'agent.read', addr: 't3', turns: 1 });
		await h.settle();
		expect(f.row()?.lastTurnEndedAt).toBe(iso(Date.parse(page.turns[0]!.endedTs!)));
	});
});

describe('Term.heldMessages and Term.origin', () => {
	it('counts what the queue holds, and goes when it has gone', async () => {
		const h = agentHost({ state: 'working' });
		const f = feed(h);
		const c = h.link();
		await c.send('p1', 'one');
		await c.send('p2', 'two');
		expect(f.row()?.heldMessages).toBe(2);
		await f.status('idle', T);
		await h.settle();
		expect(h.typed()).toEqual(['one']);
		expect(f.row()?.heldMessages).toBe(1);
	});

	it('names what asked for it', async () => {
		const h = agentHost({ terms: [claude('idle', { labels: { 'gjetr.origin': 'mcp' } }), claude('idle', { address: 't4' })] });
		const f = feed(h);
		await h.settle();
		expect([f.row()?.origin, f.row('t4')?.origin]).toEqual(['mcp', undefined]);
	});
});
