// The alert set (design 11, section 6) against the device's v1 rules (android notify/AlertRules.kt and
// NotifyLogicTest), case by case: what notifies there is a new id here, what clears there is an id gone.
import { describe, expect, it } from 'vitest';
import type { Machine, Term } from '@gjetr-live/protocol';
import { AlertsBody } from '@gjetr-live/protocol/v3';
import { alertSet, DONE_KEEP_MS } from '../src/v3/alerts.ts';

const NOW = Date.parse('2026-12-16T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const term = (addr: string, o: Partial<Term> = {}): Term =>
	({ addr, machine: 'box', isAgent: true, agent: 'claude-code', cwd: '/w', attention: 'idle', turn: 3, statusAt: ago(60_000), name: addr, ...o }) as Term;
const blocked = (addr: string, o: Partial<Term> = {}) => term(addr, { attention: 'blocked', status: { state: 'blocked' }, ...o });
const req = (id: string, kind = 'permission', decidable = true) => ({ id, kind, summary: 'Bash: npm test', decidable }) as Term['request'];
const ids = (terms: Term[], machines: Machine[] = [], now = NOW) => {
	const { body } = alertSet({ terms, machines }, now);
	AlertsBody.parse(body);
	return body.alerts.map((a) => a.id);
};

describe('the alert set', () => {
	it('has blocked agents as a permission, a question or an error, as AlertRules.kindOf has them', () => {
		const { body } = alertSet(
			{
				terms: [
					blocked('t1', { request: req('toolu_1') }),
					blocked('t2', { request: req('toolu_2', 'question', false) }),
					blocked('t3', { status: { state: 'error', msg: 'API error' } }),
					blocked('t4', { request: req('plan_4', 'plan', false) }),
				],
				machines: [],
			},
			NOW,
		);
		expect(body.alerts.map((a) => [a.id, a.kind])).toEqual([
			['p:t1:toolu_1', 'permission'],
			['q:t2:toolu_2', 'question'],
			['e:t3:3', 'error'],
			['p:t4:plan_4', 'permission'],
		]);
		expect(body.alerts[0]).toMatchObject({ actions: ['approve', 'deny'], request: { id: 'toolu_1', decidable: true } });
		expect(body.alerts[3]).toMatchObject({ actions: [] });
		expect(body.summary).toMatchObject({ needs: 4, done: 0, working: 0 });
	});

	it('a new request is a new id; one that becomes decidable keeps its id', () => {
		expect(ids([blocked('t1', { request: req('a') })])).toEqual(['p:t1:a']);
		expect(ids([blocked('t1', { request: req('b') })])).toEqual(['p:t1:b']);
		expect(ids([blocked('t1', { request: req('a', 'permission', false) })])).toEqual(['p:t1:a']);
	});

	it('a blocked agent whose request is not known is still in the set, by hc\'s block', () => {
		const at = ago(5_000);
		const { body } = alertSet({ terms: [blocked('t1', { statusAt: at })], machines: [] }, NOW);
		expect(body.alerts).toMatchObject([{ id: `p:t1:3:${Date.parse(at)}`, kind: 'permission', actions: [] }]);
		expect(body.alerts[0]).not.toHaveProperty('request');
	});

	it('done is in the set for ten minutes after the turn, so Mark unread later does not notify', () => {
		expect(ids([term('t1', { attention: 'done', turn: 4, statusAt: ago(60_000) })])).toEqual(['d:t1:4']);
		expect(ids([term('t1', { attention: 'done', turn: 4, statusAt: ago(DONE_KEEP_MS + 1) })])).toEqual([]);
		const { nextChange } = alertSet({ terms: [term('t1', { attention: 'done', statusAt: ago(60_000) })], machines: [] }, NOW);
		expect(nextChange).toBe(NOW - 60_000 + DONE_KEEP_MS);
	});

	it('leaving blocked or done, or going away, takes the id out', () => {
		expect(ids([term('t1', { attention: 'working', status: { state: 'working' } })])).toEqual([]);
		expect(ids([term('t1', { attention: 'idle' })])).toEqual([]);
		expect(ids([])).toEqual([]);
	});

	it('shells never notify', () => {
		expect(ids([blocked('t1', { isAgent: false, request: req('x') }), term('t2', { isAgent: false, attention: 'done' })])).toEqual([]);
	});

	it('a machine is in the set while unreachable, with the time it was first seen so', () => {
		const seen = new Map<string, number>();
		const down: Machine[] = [{ name: 'box', state: 'local' }, { name: 'mac', state: 'unreachable', why: 'ssh: timed out' }];
		const a = alertSet({ terms: [], machines: down }, NOW, seen).body;
		const b = alertSet({ terms: [], machines: down }, NOW + 60_000, seen).body;
		expect(a.alerts).toEqual(b.alerts);
		expect(a.alerts).toMatchObject([{ id: 'm:mac', kind: 'machine-down', why: 'ssh: timed out', at: new Date(NOW).toISOString() }]);
		expect(alertSet({ terms: [], machines: [{ name: 'mac', state: 'connected' }] }, NOW, seen).body.alerts).toEqual([]);
		expect(seen.size).toBe(0);
		expect(a.summary.machines).toEqual([{ name: 'box', state: 'local' }, { name: 'mac', state: 'unreachable' }]);
	});

	it('the same workspace gives the same set: ids and content are stable', () => {
		const ws = [blocked('t1', { request: req('a') }), term('t2', { attention: 'done' }), term('t3', { attention: 'working', status: { state: 'working' } })];
		expect(alertSet({ terms: ws, machines: [] }, NOW).body).toEqual(alertSet({ terms: ws, machines: [] }, NOW + 1000).body);
	});
});

describe('fillLast: a done alert’s answer line', () => {
	const body = (id = 'd:tx:7', at = '') => ({
		alerts: [{ id, kind: 'done' as const, at, addr: 'tx', machine: 'box', name: 'tx', turnId: '7' }],
		summary: { needs: 0, done: 1, working: 0, machines: [] },
	});
	it('holds the alert back while its line is read, then sends it with it, reading once', async () => {
		const { fillLast } = await import('../src/v3/link3.ts');
		let reads = 0;
		let again = 0;
		const read = async (addr: string) => {
			reads++;
			return `Answer from ${addr}`;
		};
		const first = body();
		expect(fillLast(first, read, () => again++, 1000)).toBe(3000);
		expect(first.alerts).toEqual([]);
		fillLast(body(), read, () => again++, 1500);
		await new Promise((r) => setTimeout(r, 0));
		expect(reads).toBe(1);
		expect(again).toBe(2);
		const next = body();
		expect(fillLast(next, read, () => again++, 1600)).toBeNull();
		expect(next.alerts[0]).toMatchObject({ last: 'Answer from tx' });
	});
	it('sends it without a line when the read takes too long', async () => {
		const { fillLast, LAST_WAIT_MS } = await import('../src/v3/link3.ts');
		const never = () => new Promise<string | null>(() => {});
		const b = body('d:slow:1');
		fillLast(b, never, () => {}, 0);
		expect(b.alerts).toEqual([]);
		const later = body('d:slow:1');
		expect(fillLast(later, never, () => {}, LAST_WAIT_MS)).toBeNull();
		expect(later.alerts).toHaveLength(1);
		expect(later.alerts[0]).not.toHaveProperty('last');
	});
	it('sends an old done alert at once (a restart), its line in a later set', async () => {
		const { fillLast, FRESH_MS } = await import('../src/v3/link3.ts');
		const now = Date.parse('2026-12-17T03:00:00Z');
		const at = new Date(now - FRESH_MS - 1000).toISOString();
		let again = 0;
		const b = body('d:old:3', at);
		expect(fillLast(b, async () => 'Line', () => again++, now)).toBeNull();
		expect(b.alerts).toHaveLength(1);
		await new Promise((r) => setTimeout(r, 0));
		expect(again).toBe(1);
		const next = body('d:old:3', at);
		fillLast(next, async () => 'Line', () => {}, now + 100);
		expect(next.alerts[0]).toMatchObject({ last: 'Line' });
	});
});
