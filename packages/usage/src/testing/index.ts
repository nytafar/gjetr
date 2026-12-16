// Fakes for the ledger's ports (design 10, 3.2). Core: no host APIs; time comes from a Clock.
import type { Clock, FakeClock } from '@gjetr-live/protocol';
import { ReadError, type Discovery, type Identity, type Provider, type ReadOffer, type Sighting, type UsageSource, type UsageStore } from '../types.ts';

type Answer = Sighting[] | Error | ((offer: ReadOffer, signal: AbortSignal) => Sighting[] | Promise<Sighting[]>);

export interface FakeSource {
	readonly source: UsageSource;
	/** What `discover` answers next. Replace it to change what the source sees. */
	discovery: Discovery | Error | (() => Discovery | Promise<Discovery>);
	/** What `read` answers, by offer key. Default: no sightings. */
	answers: Record<string, Answer>;
	/** The offer keys read, in order. */
	readonly reads: string[];
	/** Offer keys whose read saw its signal abort. */
	readonly aborted: string[];
	readonly discovers: number;
	/** The most reads of one offer that were in flight at once. */
	readonly maxInFlight: Record<string, number>;
	/** Holds the next reads of `key` until `release` (or `fail`) is called. */
	hold(key: string): void;
	release(key: string, sightings?: Sighting[]): void;
	fail(key: string, error: Error): void;
}

export function fakeSource(id: string, discovery: Partial<Discovery> = {}, answers: Record<string, Answer> = {}, owns?: readonly Provider[]): FakeSource {
	const reads: string[] = [];
	const aborted: string[] = [];
	const inFlight: Record<string, number> = {};
	const maxInFlight: Record<string, number> = {};
	const held = new Map<string, Array<{ ok: (s: Sighting[]) => void; no: (e: Error) => void }> | null>();
	let discovers = 0;
	const fake: FakeSource = {
		discovery: { sightings: [], offers: [], ...discovery },
		answers,
		reads,
		aborted,
		maxInFlight,
		get discovers() {
			return discovers;
		},
		source: {
			id,
			...(owns ? { owns } : {}),
			async discover() {
				discovers++;
				const d = fake.discovery;
				if (d instanceof Error) throw d;
				return typeof d === 'function' ? await d() : structuredClone(d);
			},
			async read(offer, signal) {
				reads.push(offer.key);
				inFlight[offer.key] = (inFlight[offer.key] ?? 0) + 1;
				maxInFlight[offer.key] = Math.max(maxInFlight[offer.key] ?? 0, inFlight[offer.key]!);
				signal.addEventListener('abort', () => aborted.push(offer.key), { once: true });
				try {
					const q = held.get(offer.key);
					if (q) return await new Promise<Sighting[]>((ok, no) => q.push({ ok, no }));
					const a = fake.answers[offer.key] ?? [];
					if (a instanceof Error) throw a;
					return typeof a === 'function' ? await a(offer, signal) : structuredClone(a);
				} finally {
					inFlight[offer.key]!--;
				}
			},
		},
		hold(key) {
			if (!held.get(key)) held.set(key, []);
		},
		release(key, sightings = []) {
			const q = held.get(key) ?? [];
			held.delete(key);
			for (const p of q) p.ok(sightings);
		},
		fail(key, error) {
			const q = held.get(key) ?? [];
			held.delete(key);
			for (const p of q) p.no(error);
		},
	};
	return fake;
}

export interface MemoryStore extends UsageStore {
	/** The last text saved (or the one it started with). */
	text: string | null;
	saves: number;
	/** Makes `save` reject while true. */
	failing: boolean;
}

/** A store in memory. `load` may be given to hold or fail the load. */
export function memoryStore(text: string | null = null, load?: () => Promise<string | null>): MemoryStore {
	const s: MemoryStore = {
		text,
		saves: 0,
		failing: false,
		load: load ?? (async () => s.text),
		async save(t) {
			if (s.failing) throw new Error('store is failing');
			s.saves++;
			s.text = t;
		},
	};
	return s;
}

/**
 * Advances a fake clock by `ms` in steps of `step`, letting promises settle between steps, so timers set
 * after a source answers are seen. `FakeClock.advance` alone runs only timers that exist when it starts.
 */
export async function advance(clock: FakeClock, ms: number, step = 250): Promise<void> {
	await settle();
	for (let left = ms; left > 0; left -= step) {
		clock.advance(Math.min(step, left));
		await settle();
	}
}

export async function settle(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** The identity of a demo account (`work`, `private`, `spare`), for a fake host that wants its id. */
export const demoIdentity = (provider: 'claude' | 'codex', name: string): Identity => ({ provider, user: `demo-${provider}-${name}` });

/**
 * For `serve --fake`, the gallery's accounts (apps/ui/src/gallery/usageKit.js): three in use (Claude `work` and
 * `private`, Codex `private`, whose 5h figure climbs a point every three minutes), Claude `spare` at its 5h limit,
 * and Codex `work`, which needs a new login and whose figures are from before its 5h window reset. Labels are
 * aliases. Resets come round again, so a fake host that runs for days still shows the same picture. One local offer.
 */
export function demoSource(clock: Clock): UsageSource {
	const start = clock.now();
	const MIN = 60_000;
	const HOUR = 60 * MIN;
	const H5 = 5 * HOUR;
	const D7 = 7 * 24 * HOUR;
	/** The first reset at `start + first`, then every `every`: the next one after now. */
	const next = (now: number, first: number, every: number) => start + first + Math.max(0, Math.ceil((now - start - first) / every)) * every;
	const id = demoIdentity;
	const work = id('claude', 'work');
	const priv = id('claude', 'private');
	const spare = id('claude', 'spare');
	const codex = id('codex', 'private');
	const codexWork = id('codex', 'work');
	return {
		id: 'fake',
		owns: [],
		async discover() {
			return {
				sightings: [
					{ identity: work, provider: 'claude', home: '/demo/.claude-work', label: 'work', plan: 'Team', running: 2 },
					{ identity: priv, provider: 'claude', home: '/demo/.claude', label: 'private', plan: 'Max 5x', isDefault: true, running: 3 },
					{ identity: spare, provider: 'claude', home: '/demo/.claude-spare', label: 'spare', plan: 'Pro' },
					{ identity: codex, provider: 'codex', home: '/demo/.codex', label: 'private', plan: 'Plus', isDefault: true, running: 1 },
					{ identity: codexWork, provider: 'codex', home: '/demo/.codex-work', label: 'work', plan: 'Team', login: 'relogin' },
				],
				offers: [{ key: 'demo', pace: 'local' }],
			};
		},
		async read(offer) {
			if (offer.key !== 'demo') throw new ReadError('unsupported', `no offer ${offer.key}`);
			const now = clock.now();
			const w = (wid: string, usedPercent: number | null, windowMins: number, resetsAt: number, asOf = now, label?: string) => ({
				id: wid, usedPercent, windowMins, resetsAt, asOf, ...(label ? { label } : {}),
			});
			const spareReset = next(now, 2 * HOUR + 38 * MIN, H5);
			// Read before its 5h window reset; nothing newer, since the login is dead.
			const old = start - 5 * HOUR;
			return [
				{ identity: work, provider: 'claude', windows: [w('5h', 91, 300, next(now, 68 * MIN, H5)), w('7d', 48, 10_080, next(now, 70 * HOUR, D7))], blocked: false },
				{
					identity: priv, provider: 'claude', blocked: false,
					windows: [w('5h', 62, 300, next(now, 3.5 * HOUR, H5)), w('7d', 71, 10_080, next(now, 94 * HOUR, D7)), w('model:fable', 10, 10_080, next(now, 94 * HOUR, D7), now, 'Fable')],
				},
				{
					identity: spare, provider: 'claude',
					windows: [w('5h', 100, 300, spareReset), w('7d', 34, 10_080, next(now, 50 * HOUR, D7))],
					blocked: { usableAt: spareReset, by: 'limit' },
				},
				{
					identity: codex, provider: 'codex', blocked: false,
					windows: [w('5h', Math.min(100, 17 + Math.floor((now - start) / (3 * MIN))), 300, next(now, 4.7 * HOUR, H5)), w('7d', 3, 10_080, next(now, 140 * HOUR, D7))],
					credits: { unlimited: false, balance: '412' },
				},
				{ identity: codexWork, provider: 'codex', windows: [w('5h', 40, 300, start - 4.5 * HOUR, old), w('7d', 22, 10_080, start + 20 * HOUR, old)] },
			];
		},
	};
}
