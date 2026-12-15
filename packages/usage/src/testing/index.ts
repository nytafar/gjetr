// Fakes for the ledger's ports (design 10, 3.2). Core: no host APIs; time comes from a Clock.
import type { Clock, FakeClock } from '@gjetr-live/protocol';
import { ReadError, type Discovery, type Provider, type ReadOffer, type Sighting, type UsageSource, type UsageStore } from '../types.ts';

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

/**
 * For `serve --fake`: two Claude accounts (one blocked until an hour from start, one that needs a new
 * login) and one Codex account whose 5h figure climbs a point every few minutes. One local offer.
 */
export function demoSource(clock: Clock): UsageSource {
	const start = clock.now();
	const HOUR = 3_600_000;
	const work = { provider: 'claude', user: 'demo-claude-work' } as const;
	const priv = { provider: 'claude', user: 'demo-claude-private' } as const;
	const codex = { provider: 'codex', user: 'demo-codex' } as const;
	return {
		id: 'fake',
		owns: [],
		async discover() {
			return {
				sightings: [
					{ identity: work, provider: 'claude', home: '/demo/.claude', label: 'work', plan: 'Max', isDefault: true, running: 1 },
					{ identity: priv, provider: 'claude', home: '/demo/.claude-private', label: 'private@example.com', plan: 'Pro', login: 'relogin' },
					{ identity: codex, provider: 'codex', home: '/demo/.codex', label: 'codex@example.com', plan: 'plus', isDefault: true, running: 1 },
				],
				offers: [{ key: 'demo', pace: 'local' }],
			};
		},
		async read(offer) {
			if (offer.key !== 'demo') throw new ReadError('unsupported', `no offer ${offer.key}`);
			const now = clock.now();
			const climbed = Math.min(100, 20 + Math.floor((now - start) / 180_000));
			return [
				{
					identity: work, provider: 'claude',
					windows: [
						{ id: '5h', usedPercent: 100, windowMins: 300, resetsAt: start + HOUR, asOf: now },
						{ id: '7d', usedPercent: 64, windowMins: 10_080, resetsAt: start + 3 * 24 * HOUR, asOf: now },
					],
					blocked: { usableAt: start + HOUR, by: 'limit' },
				},
				{ identity: priv, provider: 'claude', windows: [{ id: '5h', usedPercent: 12, windowMins: 300, resetsAt: start + 2 * HOUR, asOf: start }] },
				{
					identity: codex, provider: 'codex',
					windows: [
						{ id: '5h', usedPercent: climbed, windowMins: 300, resetsAt: start + 4 * HOUR, asOf: now },
						{ id: '7d', usedPercent: 31, windowMins: 10_080, resetsAt: start + 5 * 24 * HOUR, asOf: now },
					],
					credits: { unlimited: false, balance: '0' },
					blocked: false,
				},
			];
		},
	};
}
