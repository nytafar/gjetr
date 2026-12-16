import { fakeClock, parseHostMessage, type FakeClock } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { fnv1a64 } from '../src/id.ts';
import { accountId, createUsage, ReadError, type Identity, type Sighting, type UsageBody, type UsagePolicy } from '../src/index.ts';
import { advance, demoSource, fakeSource, memoryStore, settle, type FakeSource, type MemoryStore } from '../src/testing/index.ts';

const T0 = Date.parse('2026-12-15T12:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

const A: Identity = { provider: 'claude', user: 'acc-a', org: 'org-1' };
const B: Identity = { provider: 'claude', user: 'acc-b', org: 'org-1' };
const C: Identity = { provider: 'codex', user: 'acc-c' };

function start(sources: FakeSource[], opts: { store?: MemoryStore; clock?: FakeClock; policy?: Partial<UsagePolicy> } = {}) {
	const clock = opts.clock ?? fakeClock(T0);
	const store = opts.store ?? memoryStore();
	const logs: string[] = [];
	const usage = createUsage({ sources: sources.map((s) => s.source), store, clock, policy: { jitter: 0, ...opts.policy }, log: (_l, m) => logs.push(m) });
	const bodies: Array<{ at: number; body: UsageBody }> = [];
	usage.watch((body) => bodies.push({ at: clock.now(), body }));
	return { clock, store, usage, bodies, logs, last: () => bodies.at(-1)?.body };
}

/** A source whose reads record when they happened. */
function timed(clock: FakeClock, fake: FakeSource, key: string, answer: () => Sighting[] | Error = () => []) {
	const at: number[] = [];
	fake.answers[key] = () => {
		at.push(clock.now() - T0);
		const a = answer();
		if (a instanceof Error) throw a;
		return a;
	};
	return at;
}

const win = (id: string, usedPercent: number | null, asOf: number, resetsAt?: number) => ({ id, usedPercent, asOf, ...(resetsAt != null ? { resetsAt } : {}) });

describe('the ownership rule', () => {
	it('never reads an account directly that another source owns', async () => {
		const cswap = fakeSource('cswap', { sightings: [{ identity: A, provider: 'claude', owned: true }], offers: [{ key: 'list', pace: 'delegated' }] });
		const direct = fakeSource('claude', { offers: [{ key: 'direct:/h/.claude', pace: 'spending', spends: A }] });
		const { clock } = start([cswap, direct]);
		await advance(clock, HOUR, 1000);
		expect(direct.reads).toEqual([]);
		expect(cswap.reads.length).toBeGreaterThan(0);
	});

	it('holds direct reads until the delegated read has answered, and obeys ownership that only the read reports', async () => {
		const cswap = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] });
		const direct = fakeSource('claude', { offers: [{ key: 'direct:a', pace: 'spending', spends: A }, { key: 'direct:b', pace: 'spending', spends: B }] });
		cswap.hold('list');
		const { clock } = start([cswap, direct]);
		await advance(clock, 10 * MIN, 1000);
		expect(direct.reads).toEqual([]);
		cswap.answers.list = [{ identity: A, provider: 'claude', owned: true }];
		cswap.release('list', cswap.answers.list);
		await advance(clock, HOUR, 1000);
		expect(direct.reads).toContain('direct:b');
		expect(direct.reads).not.toContain('direct:a');
	});

	it('a failed delegated read is no answer: direct reads wait for one that succeeds', async () => {
		const cswap = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] }, { list: new Error('cswap timed out') });
		const direct = fakeSource('claude', { offers: [{ key: 'direct:a', pace: 'spending', spends: A }, { key: 'direct:b', pace: 'spending', spends: B }] });
		const { clock } = start([cswap, direct]);
		await advance(clock, HOUR, 1000);
		expect(cswap.reads.length).toBeGreaterThan(3);
		expect(direct.reads).toEqual([]);
		cswap.answers.list = [{ identity: A, provider: 'claude', owned: true }];
		await advance(clock, 11 * MIN, 1000);
		expect(direct.reads).toEqual(['direct:b']);
	});

	it('the start gate is per provider: a failing cswap holds Claude reads, not Codex ones', async () => {
		const run = async (owns: readonly ('claude' | 'codex')[] | undefined) => {
			const cswap = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] }, { list: new Error('cswap timed out') }, owns);
			cswap.discovery = owns ? { sightings: [], offers: [{ key: 'list', pace: 'delegated' }] } : cswap.discovery;
			const hung = fakeSource('cswap2', {}, {}, owns);
			hung.discovery = () => new Promise(() => {});
			const direct = fakeSource('direct', { offers: [{ key: 'claude', pace: 'spending', spends: A }, { key: 'codex', pace: 'spending', spends: C }] }, {}, []);
			const clock = fakeClock(T0);
			start([cswap, hung, direct], { clock });
			await advance(clock, HOUR, 1000);
			return [...new Set(direct.reads)];
		};
		expect(await run(['claude'])).toEqual(['codex']);
		expect(await run(undefined)).toEqual([]); // declares nothing: may own anything, holds both
	});

	it('reads nothing directly while an owning source shows an account it cannot identify', async () => {
		const cswap = fakeSource('cswap', {
			sightings: [
				{ identity: B, provider: 'claude', owned: true },
				{ identity: null, provider: 'claude', local: 'slot 2', owned: true },
			],
		});
		const direct = fakeSource('claude', { offers: [{ key: 'direct:a', pace: 'spending', spends: A }, { key: 'codex', pace: 'spending', spends: C }] });
		const { clock } = start([cswap, direct]);
		await advance(clock, HOUR, 1000);
		expect(direct.reads.filter((k) => k === 'direct:a')).toEqual([]);
		expect(direct.reads).toContain('codex'); // another provider is not at stake
		cswap.discovery = { sightings: [{ identity: B, provider: 'claude', owned: true }], offers: [] };
		await advance(clock, 31 * SEC, 1000);
		expect(direct.reads.filter((k) => k === 'direct:a')).toEqual(['direct:a']);
	});

	it('spends nothing before every source has answered discover once, and a failed discover is no answer', async () => {
		let answer!: (d: { sightings: Sighting[]; offers: [] }) => void;
		const slow = fakeSource('cswap');
		slow.discovery = () => new Promise((ok) => (answer = ok));
		const broken = fakeSource('other');
		broken.discovery = new Error('no such tool');
		const direct = fakeSource('claude', { offers: [{ key: 'direct:a', pace: 'spending', spends: A }] });
		const { clock, last } = start([slow, broken, direct]);
		await advance(clock, 5 * MIN, 1000);
		expect(direct.reads).toEqual([]);
		expect(last()?.problems).toEqual([{ source: 'other', message: 'discover failed: no such tool' }]);
		answer({ sightings: [], offers: [] });
		broken.discovery = { sightings: [], offers: [], absent: true };
		await advance(clock, 31 * SEC, 1000);
		expect(direct.reads).toEqual(['direct:a']);
		expect(last()?.problems).toBeUndefined();
	});

	it('an absent tool owns nothing: direct reads run when cswap is not on the machine', async () => {
		const cswap = fakeSource('cswap', { absent: true });
		const direct = fakeSource('claude', { offers: [{ key: 'direct:a', pace: 'spending', spends: A }] });
		const { clock } = start([cswap, direct]);
		await advance(clock, SEC);
		expect(direct.reads).toEqual(['direct:a']);
	});

	it('one spending read per identity: the first offer that names it wins', async () => {
		const one = fakeSource('claude', { offers: [{ key: 'direct:/h1', pace: 'spending', spends: C }] });
		const two = fakeSource('codex', { offers: [{ key: 'limits:/h2', pace: 'spending', spends: C }] });
		const { clock } = start([one, two]);
		await advance(clock, 2 * HOUR, 1000);
		expect(one.reads.length).toBeGreaterThan(1);
		expect(two.reads).toEqual([]);
	});
});

describe('pace', () => {
	const busy = (id: Identity, running: number): Sighting => ({ identity: id, provider: id.provider, home: '/h', running });

	it('reads a quiet account every 30 min and a busy one more often, faster while it moves', async () => {
		const count = async (running: number, step: number) => {
			let p = 10;
			const s = fakeSource('codex', { sightings: [busy(C, running)], offers: [{ key: 'limits', pace: 'spending', spends: C }] });
			const clock = fakeClock(T0);
			const at = timed(clock, s, 'limits', () => [{ identity: C, provider: 'codex', windows: [win('5h', (p += step), clock.now())] }]);
			start([s], { clock });
			await advance(clock, 2 * HOUR, 1000);
			return at;
		};
		expect(await count(0, 0)).toEqual([0, 30, 60, 90, 120].map((m) => m * MIN));
		const flat = await count(1, 0);
		const moving = await count(1, 2);
		expect(flat.slice(0, 3)).toEqual([0, 5 * MIN, 12.5 * MIN]);
		expect(flat.at(-1)! - flat.at(-2)!).toBe(15 * MIN); // drifted to the ceiling
		expect(moving.slice(0, 3)).toEqual([0, 5 * MIN, 8 * MIN]);
		expect(moving.length).toBeGreaterThan(flat.length * 2);
	});

	it('asks cswap every minute while an account of its provider is busy, else every 10 min', async () => {
		const run = async (running: number) => {
			const cswap = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] }, { list: [{ identity: A, provider: 'claude', owned: true }] });
			const logins = fakeSource('claude', { sightings: [busy(A, running)] });
			const clock = fakeClock(T0);
			start([cswap, logins], { clock });
			await advance(clock, HOUR - SEC, 1000);
			return cswap.reads.length;
		};
		expect(await run(0)).toBe(6);
		expect(await run(2)).toBe(60);
	});

	it('reads local offers every 10 s, with jitter inside ±10 %', async () => {
		const s = fakeSource('codex', { offers: [{ key: 'rollouts', pace: 'local' }] });
		const clock = fakeClock(T0);
		const at = timed(clock, s, 'rollouts');
		start([s], { clock, policy: { jitter: 0.1 } });
		await advance(clock, 5 * MIN, 100);
		const gaps = at.slice(1).map((t, i) => t - at[i]!);
		expect(gaps.length).toBeGreaterThan(20);
		for (const g of gaps) expect(g).toBeGreaterThanOrEqual(9 * SEC), expect(g).toBeLessThanOrEqual(11 * SEC + 100);
	});

	it('pulls the next read of a blocked account to when it can serve again', async () => {
		const s = fakeSource('codex', { offers: [{ key: 'limits', pace: 'spending', spends: C }] });
		const clock = fakeClock(T0);
		const at = timed(clock, s, 'limits', () => [{ identity: C, provider: 'codex', blocked: { by: 'limit', usableAt: T0 + 7 * MIN } }]);
		start([s], { clock });
		await advance(clock, 20 * MIN, 1000);
		expect(at).toEqual([0, 7 * MIN + 30 * SEC]);
	});

	it('skips a spending read when another source gave a newer figure inside the interval', async () => {
		const rollouts = fakeSource('codex-rollouts', { offers: [{ key: 'rollouts', pace: 'local' }] });
		const probe = fakeSource('codex', { offers: [{ key: 'limits', pace: 'spending', spends: C }] });
		const clock = fakeClock(T0);
		timed(clock, rollouts, 'rollouts', () => [{ identity: C, provider: 'codex', windows: [win('5h', 10, clock.now())] }]);
		start([rollouts, probe], { clock });
		await advance(clock, HOUR, 1000);
		expect(probe.reads).toEqual([]);
	});

	it('skips it too when the newer figure came from another offer of the same source', async () => {
		const codex = fakeSource('codex', { offers: [{ key: 'rollouts', pace: 'local' }, { key: 'limits:/h/.codex', pace: 'spending', spends: C }] }, {}, []);
		const clock = fakeClock(T0);
		timed(clock, codex, 'rollouts', () => [{ identity: C, provider: 'codex', windows: [win('5h', 10, clock.now())] }]);
		start([codex], { clock });
		await advance(clock, HOUR, 1000);
		expect(codex.reads.filter((k) => k !== 'rollouts')).toEqual([]);
	});

	it('does not skip a spending read for its own earlier figure', async () => {
		const codex = fakeSource('codex', { offers: [{ key: 'limits:/h/.codex', pace: 'spending', spends: C }] }, {}, []);
		const clock = fakeClock(T0);
		const at = timed(clock, codex, 'limits:/h/.codex', () => [{ identity: C, provider: 'codex', windows: [win('5h', 10, clock.now())] }]);
		start([codex], { clock });
		await advance(clock, HOUR + MIN, 1000);
		expect(at).toEqual([0, 30 * MIN, HOUR]);
	});
});

describe('single-flight', () => {
	it('never reads one offer twice at once, nor discovers twice at once', async () => {
		const s = fakeSource('codex', { offers: [{ key: 'rollouts', pace: 'local' }] });
		let answer!: () => void;
		let discovering = 0;
		let most = 0;
		s.hold('rollouts');
		const { clock } = start([s]);
		await advance(clock, 5 * MIN, 1000);
		expect(s.reads).toEqual(['rollouts']);
		expect(s.maxInFlight).toEqual({ rollouts: 1 });
		s.discovery = () => {
			most = Math.max(most, ++discovering);
			return new Promise((ok) => (answer = () => (discovering--, ok({ sightings: [], offers: [{ key: 'rollouts', pace: 'local' }] }))));
		};
		await advance(clock, 5 * MIN, 1000);
		expect(most).toBe(1);
		answer();
		s.release('rollouts');
		await advance(clock, 11 * SEC, 1000);
		expect(s.reads).toEqual(['rollouts', 'rollouts']);
	});
});

describe('backoff', () => {
	it('rate-limited: waits Retry-After plus 15 min, shows it, and keeps the wait across a restart it did not save for', async () => {
		const s = fakeSource('claude', { offers: [{ key: 'direct', pace: 'spending', spends: A }], sightings: [{ identity: A, provider: 'claude', label: 'work' }] });
		const clock = fakeClock(T0);
		const at = timed(clock, s, 'direct', () => new ReadError('rate-limited', 'HTTP 429', MIN));
		const store = memoryStore();
		const { last } = start([s], { clock, store });
		await advance(clock, 1000, 100);
		expect(at).toEqual([0]);
		expect(store.text).toContain('rate-limited'); // saved at once, not on the 5 s cadence
		expect(last()?.accounts[0]?.failing).toEqual({ kind: 'rate-limited', retryAt: new Date(T0 + 16 * MIN).toISOString() });

		// The host dies here (no close). A new one on the same store waits out the same 16 minutes.
		const s2 = fakeSource('claude', s.discovery as object);
		const clock2 = fakeClock(T0 + 2 * SEC);
		const at2 = timed(clock2, s2, 'direct', () => [{ identity: A, provider: 'claude', windows: [win('5h', 3, clock2.now())] }]);
		const after = start([s2], { clock: clock2, store });
		await advance(clock2, SEC, 100);
		expect(after.last()?.accounts[0]?.failing?.kind).toBe('rate-limited');
		await advance(clock2, 15 * MIN, 1000);
		expect(at2).toEqual([]);
		await advance(clock2, 2 * MIN, 1000);
		expect(at2).toEqual([16 * MIN]);
		expect(after.last()?.accounts[0]?.failing).toBeUndefined();
	});

	it('rate-limited: 6 min × 1.5ⁿ without Retry-After, then no faster than 6 min for an hour', async () => {
		const s = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }], sightings: [{ identity: A, provider: 'claude', running: 1 }] });
		const clock = fakeClock(T0);
		let fails = 2;
		const at = timed(clock, s, 'list', () => (fails-- > 0 ? new ReadError('rate-limited', 'HTTP 429') : []));
		start([s], { clock });
		await advance(clock, 40 * MIN, 1000);
		expect(at.slice(0, 5)).toEqual([0, 6 * MIN, 15 * MIN, 21 * MIN, 27 * MIN]); // 6, then 9, then every 6 (busy would be 1)
	});

	it('unavailable: 30 s doubling, capped at 10 min', async () => {
		const s = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] });
		const clock = fakeClock(T0);
		const at = timed(clock, s, 'list', () => new Error('cswap crashed'));
		const { last } = start([s], { clock });
		await advance(clock, 40 * MIN, 1000);
		expect(at.slice(0, 7).map((t) => t / SEC)).toEqual([0, 30, 90, 210, 450, 930, 1530]);
		expect(last()?.problems).toEqual([{ source: 'cswap', message: 'unavailable: cswap crashed' }]);
	});

	it('login: not again until the source shows the login changed, across a restart too', async () => {
		const seen = (plan: string): Sighting[] => [{ identity: A, provider: 'claude', home: '/h', plan }];
		const s = fakeSource('claude', { sightings: seen('Max'), offers: [{ key: 'direct', pace: 'spending', spends: A }] });
		const clock = fakeClock(T0);
		const at = timed(clock, s, 'direct', () => new ReadError('login', 'HTTP 401'));
		const store = memoryStore();
		const { usage, last } = start([s], { clock, store });
		await advance(clock, 2 * HOUR, 1000);
		expect(at).toEqual([0]);
		expect(last()?.accounts[0]?.state).toBe('relogin');
		await usage.close();

		const s2 = fakeSource('claude', { sightings: seen('Max'), offers: [{ key: 'direct', pace: 'spending', spends: A }] });
		const clock2 = fakeClock(T0 + 2 * HOUR);
		const at2 = timed(clock2, s2, 'direct', () => []);
		start([s2], { clock: clock2, store });
		await advance(clock2, HOUR, 1000);
		expect(at2).toEqual([]);
		s2.discovery = { sightings: seen('Pro'), offers: [{ key: 'direct', pace: 'spending', spends: A }] };
		await advance(clock2, 31 * SEC, 1000);
		expect(at2.length).toBe(1);
	});

	it('unsupported: once per 30 min, as a problem', async () => {
		const s = fakeSource('cswap', { offers: [{ key: 'list', pace: 'delegated' }] });
		const clock = fakeClock(T0);
		const at = timed(clock, s, 'list', () => new ReadError('unsupported', 'cswap speaks schema 2'));
		const { last } = start([s], { clock });
		await advance(clock, 61 * MIN, 1000);
		expect(at).toEqual([0, 30 * MIN, 60 * MIN]);
		expect(last()?.problems).toEqual([{ source: 'cswap', message: 'unsupported: cswap speaks schema 2' }]);
	});
});

describe('figures', () => {
	it('a failed read keeps the last good figures', async () => {
		const s = fakeSource('codex', { offers: [{ key: 'limits', pace: 'spending', spends: C }] });
		const clock = fakeClock(T0);
		let ok = true;
		timed(clock, s, 'limits', () => (ok ? [{ identity: C, provider: 'codex', plan: 'plus', windows: [win('5h', 40, clock.now())] }] : new Error('timeout')));
		const { last } = start([s], { clock });
		await advance(clock, SEC);
		const good = last()!.accounts[0]!;
		expect(good.windows.map((w) => w.usedPercent)).toEqual([40]);
		ok = false;
		await advance(clock, 31 * MIN, 1000);
		const after = last()!.accounts[0]!;
		expect(after.windows).toEqual(good.windows);
		expect(after.plan).toBe('plus');
		expect(after.failing?.kind).toBe('unavailable');
	});

	it('merges by proven identity, newest asOf per window, and never merges an unproven sighting', async () => {
		const one = fakeSource('cswap', {
			sightings: [
				{ identity: A, provider: 'claude', label: 'work', windows: [win('5h', 50, T0 - 5 * MIN), win('7d', 20, T0 - 5 * MIN)] },
				{ identity: null, provider: 'claude', local: 'slot 3', label: 'work' },
			],
		});
		const two = fakeSource('claude', {
			sightings: [
				{ identity: { ...A }, provider: 'claude', home: '/h', windows: [win('5h', 55, T0 - MIN)] },
				{ identity: null, provider: 'claude', local: 'slot 3' },
			],
		});
		const { clock, last, store, usage } = start([one, two]);
		await advance(clock, SEC);
		const accounts = last()!.accounts;
		expect(accounts).toHaveLength(3);
		const a = accounts.find((x) => x.id === accountId(A))!;
		expect(a.windows.map((w) => [w.id, w.usedPercent])).toEqual([['5h', 55], ['7d', 20]]);
		expect(accounts.filter((x) => x.id !== a.id).map((x) => x.label)).toEqual(['slot 3', 'work']);
		// An older figure arriving later does not replace a newer one.
		one.discovery = { sightings: [{ identity: A, provider: 'claude', windows: [win('5h', 10, T0 - 10 * MIN)] }], offers: [] };
		await advance(clock, 31 * SEC, 1000);
		expect(last()!.accounts.find((x) => x.id === a.id)!.windows[0]!.usedPercent).toBe(55);
		await usage.close();
		expect(store.text).not.toContain('slot 3');
		expect(usage.accountAt({ provider: 'claude', home: '/h' })).toBe(a.id);
	});

	it('blocked comes from the source that states it, else from a full window until it resets', async () => {
		const s = fakeSource('codex', {
			sightings: [
				{ identity: C, provider: 'codex', windows: [win('5h', 100, T0, T0 + HOUR), win('7d', 100, T0, T0 + 2 * HOUR)] },
				{ identity: B, provider: 'claude', windows: [win('5h', 100, T0, T0 + HOUR)], blocked: false },
			],
		});
		const { clock, last } = start([s]);
		await advance(clock, SEC);
		const [b, c] = last()!.accounts;
		expect([b!.state, b!.usableAt]).toEqual(['ok', undefined]);
		expect([c!.state, c!.blockedBy, c!.usableAt]).toEqual(['blocked', 'limit', new Date(T0 + 2 * HOUR).toISOString()]);
	});

	it('forgets an account no source has seen for 7 days', async () => {
		const s = fakeSource('codex', { sightings: [{ identity: C, provider: 'codex', home: '/c' }] });
		const { clock, last, usage } = start([s]);
		await advance(clock, SEC);
		expect(last()!.accounts).toHaveLength(1);
		s.discovery = { sightings: [], offers: [] };
		await advance(clock, 6 * 24 * HOUR, 60_000);
		expect(last()!.accounts).toHaveLength(1);
		await advance(clock, 2 * 24 * HOUR, 60_000);
		expect(last()!.accounts).toHaveLength(0);
		expect(usage.accountAt({ provider: 'codex', home: '/c' })).toBeNull();
	});
});

describe('send rules', () => {
	it('the first watch call waits for the saved state, and carries it before any read', async () => {
		const s = fakeSource('codex', { sightings: [{ identity: C, provider: 'codex', label: 'codex' }] });
		const first = start([s]);
		await advance(first.clock, SEC);
		await first.usage.close();

		let release!: () => void;
		const saved = first.store.text;
		const store = memoryStore(null, () => new Promise((ok) => (release = () => ok(saved))));
		const s2 = fakeSource('codex');
		s2.discovery = () => new Promise(() => {}); // a source that never answers
		const clock = fakeClock(T0 + HOUR);
		const calls: UsageBody[] = [];
		const usage = createUsage({ sources: [s2.source], store, clock });
		usage.watch((b) => calls.push(b));
		await advance(clock, 5 * SEC);
		expect(calls).toEqual([]);
		expect(s2.discovers).toBe(0);
		release();
		await settle();
		expect(calls).toHaveLength(1);
		expect(calls[0]!.accounts.map((a) => a.label)).toEqual(['codex']);
	});

	it('a store that cannot be read is empty, and the first call still comes', async () => {
		const store = memoryStore(null, async () => '{"v":99}');
		const broken = memoryStore(null, async () => 'not json');
		for (const st of [store, broken]) {
			const { bodies } = start([], { store: st });
			await settle();
			expect(bodies.map((b) => b.body.accounts)).toEqual([[]]);
		}
	});

	it('sends a change within a second, and an asOf-only change at most every 60 s', async () => {
		const s = fakeSource('codex', { offers: [{ key: 'rollouts', pace: 'local' }] });
		const clock = fakeClock(T0);
		let p = 10;
		const reads = timed(clock, s, 'rollouts', () => [{ identity: C, provider: 'codex', windows: [win('5h', p, clock.now())] }]);
		const { bodies } = start([s], { clock });
		await advance(clock, 5 * MIN, 100);
		const gaps = bodies.slice(2).map((b, i) => b.at - bodies[i + 1]!.at);
		expect(bodies.length).toBeGreaterThanOrEqual(5);
		for (const g of gaps) expect(g).toBeGreaterThanOrEqual(60 * SEC);
		expect(bodies.length).toBeLessThan(reads.length / 3);
		p = 11;
		await advance(clock, 12 * SEC, 100);
		const read = reads.at(-1)! + T0;
		const sent = bodies.find((b) => b.body.accounts[0]?.windows[0]?.usedPercent === 11);
		expect(sent!.at - read).toBeLessThanOrEqual(SEC);
	});

	it('close aborts reads in flight, leaves no timer, calls no watcher again, and saves', async () => {
		const s = fakeSource('codex', { sightings: [{ identity: C, provider: 'codex' }], offers: [{ key: 'limits', pace: 'spending', spends: C }] });
		s.hold('limits');
		const { clock, usage, bodies, store } = start([s]);
		await advance(clock, SEC);
		const n = bodies.length;
		await usage.close();
		expect(s.aborted).toEqual(['limits']);
		expect(clock.pending()).toBe(0);
		s.release('limits', [{ identity: C, provider: 'codex', windows: [win('5h', 1, clock.now())] }]);
		await advance(clock, HOUR, 1000);
		expect(bodies.length).toBe(n);
		expect(store.text).toContain('acc-c');
	});

	it('a store that fails to save is tried again', async () => {
		const store = memoryStore();
		store.failing = true;
		const s = fakeSource('codex', { sightings: [{ identity: C, provider: 'codex' }] });
		const { clock, logs } = start([s], { store });
		await advance(clock, 6 * SEC);
		expect(store.saves).toBe(0);
		expect(logs.some((l) => l.includes('could not save'))).toBe(true);
		store.failing = false;
		await advance(clock, 6 * SEC);
		expect(store.text).toContain('acc-c');
	});
});

describe('ids and logins', () => {
	it('FNV-1a 64 matches the published vectors', () => {
		expect(fnv1a64('')).toBe('cbf29ce484222325');
		expect(fnv1a64('a')).toBe('af63dc4c8601ec8c');
		expect(fnv1a64('foobar')).toBe('85944171f73967e8');
	});

	it('an id is FNV-1a over provider|user|org, an absent org being empty', () => {
		expect(accountId(C)).toBe(fnv1a64('codex|acc-c|'));
		expect(accountId({ ...C, org: '' })).toBe(accountId(C));
		expect(accountId(A)).toBe(fnv1a64('claude|acc-a|org-1'));
		expect(accountId(A)).not.toBe(accountId({ ...A, org: 'org-2' }));
	});

	it('ids are the same on two hosts and after a restart, and a home follows a switch', async () => {
		const seen = (id: Identity): Sighting[] => [{ identity: id, provider: 'claude', home: '/home/u/.claude' }];
		const one = start([fakeSource('claude', { sightings: seen(A) })]);
		const two = start([fakeSource('cswap', { sightings: [{ identity: A, provider: 'claude', owned: true }] })]);
		await advance(one.clock, SEC);
		await advance(two.clock, SEC);
		expect(one.last()!.accounts[0]!.id).toBe(two.last()!.accounts[0]!.id);
		const home = { provider: 'claude', home: '/home/u/.claude' } as const;
		expect(one.usage.accountAt(home)).toBe(accountId(A));
		expect(one.usage.accountAt({ provider: 'codex', home: '/home/u/.claude' })).toBeNull();
		await one.usage.close();

		const s = fakeSource('claude');
		s.discovery = () => new Promise(() => {});
		const again = start([s], { store: one.store });
		await settle();
		expect(again.usage.accountAt(home)).toBe(accountId(A));
		expect(again.last()!.accounts[0]!.id).toBe(accountId(A));
		s.discovery = { sightings: seen(B), offers: [] };
		const s3 = start([s], { store: one.store });
		await advance(s3.clock, SEC);
		expect(s3.usage.accountAt(home)).toBe(accountId(B));
	});
});

describe('accountAt', () => {
	it('a watcher is called when a home moves to another account, even when the body is the same', async () => {
		const s = fakeSource('claude', { sightings: [{ identity: A, provider: 'claude', home: '/h1' }, { identity: B, provider: 'claude', home: '/h2' }] });
		const { clock, usage, bodies } = start([s]);
		await advance(clock, SEC);
		const n = bodies.length;
		const seen: Array<string | null> = [];
		usage.watch(() => seen.push(usage.accountAt({ provider: 'claude', home: '/h1' })));
		s.discovery = { sightings: [{ identity: B, provider: 'claude', home: '/h1' }, { identity: A, provider: 'claude', home: '/h2' }], offers: [] };
		await advance(clock, 31 * SEC, 100);
		expect(bodies.length).toBe(n + 1);
		expect(seen).toEqual([accountId(A), accountId(B)]);
	});

	it('a home whose login can no longer be proven answers null, and unproven homes stay apart', async () => {
		const s = fakeSource('claude', { sightings: [{ identity: A, provider: 'claude', home: '/h1' }] });
		const { clock, usage, last } = start([s]);
		await advance(clock, SEC);
		expect(usage.accountAt({ provider: 'claude', home: '/h1' })).toBe(accountId(A));
		s.discovery = { sightings: [{ identity: null, provider: 'claude', home: '/h1' }, { identity: null, provider: 'claude', home: '/h3' }], offers: [] };
		await advance(clock, 31 * SEC, 100);
		expect(usage.accountAt({ provider: 'claude', home: '/h1' })).toBeNull();
		expect(last()!.accounts).toHaveLength(3);
	});
});

describe('demoSource', () => {
	it('three accounts in use, one at its limit and one to log in again, with aliases for labels', async () => {
		const clock = fakeClock(T0);
		const usage = createUsage({ sources: [demoSource(clock)], store: memoryStore(), clock, policy: { jitter: 0 } });
		const bodies: UsageBody[] = [];
		usage.watch((b) => bodies.push(b));
		await advance(clock, 10 * MIN, 1000);
		const b = bodies.at(-1)!;
		expect(b.accounts.map((a) => [a.provider, a.label, a.state, a.running])).toEqual([
			['claude', 'private', 'ok', 3],
			['claude', 'work', 'ok', 2],
			['claude', 'spare', 'blocked', 0],
			['codex', 'private', 'ok', 1],
			['codex', 'work', 'relogin', 0],
		]);
		expect(b.accounts[3]!.windows[0]!.usedPercent).toBeGreaterThan(17);
		expect(b.accounts[2]!.usableAt).toBe(b.accounts[2]!.windows[0]!.resetsAt);
		// A day later every reset of an account that is read is still ahead.
		await advance(clock, 24 * HOUR, 60_000);
		const later = bodies.at(-1)!;
		for (const a of later.accounts.slice(0, 4)) for (const w of a.windows) expect(Date.parse(w.resetsAt!)).toBeGreaterThan(clock.now());
		await usage.close();
	});
});

describe('the body on the wire', () => {
	it("parses as the protocol's `usage`, also past the caps and with an account no source can prove", async () => {
		const long = 'x'.repeat(500);
		const many = Array.from({ length: 20 }, (_, i) => win(`model:m${i}`, 150, T0, T0 + HOUR));
		const s = fakeSource('claude', {
			problem: long,
			sightings: [
				{ identity: A, provider: 'claude', label: long, plan: long, windows: many, credits: { balance: '3', usedPercent: 20, resetsAt: T0 + HOUR } },
				{ identity: null, provider: 'claude', local: 'slot 2', failing: { kind: 'rate-limited', retryAt: T0 + MIN } },
			],
		});
		const { clock, last, usage } = start([s]);
		await advance(clock, 2 * SEC);
		const msg = parseHostMessage({ v: 1, t: 'usage', ...last()! });
		expect(msg?.t).toBe('usage');
		expect(last()!.accounts).toHaveLength(2);
		await usage.close();
	});

	it('is stamped with the time it is sent, also for a watcher that joins late', async () => {
		const s = fakeSource('claude', { sightings: [{ identity: A, provider: 'claude', windows: [win('5h', 10, T0)] }] });
		const { clock, usage } = start([s]);
		await advance(clock, 10 * MIN, 1000);
		// Between two discovers nothing is built: the body the ledger holds is from before.
		clock.advance(20 * SEC);
		let got: UsageBody | null = null;
		usage.watch((b) => (got = b));
		expect(Date.parse(got!.at)).toBe(clock.now());
		await usage.close();
	});
});
