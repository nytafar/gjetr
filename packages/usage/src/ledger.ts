// The ledger (design 10, 1.2 and 3.1): pacing, single-flight, backoff, the ownership rule, merging,
// persistence and the send rules, behind createUsage. Sources only answer "what is there?" and "read
// this"; all time is here, through the injected Clock, and one wake-up timer drives everything.
import type { Clock } from '@gjetr-live/protocol';
import { accountId, unprovenId } from './id.ts';
import {
	MAX_ACCOUNTS,
	MAX_PROBLEMS,
	MAX_WINDOWS,
	ReadError,
	type BlockedBy,
	type Discovery,
	type FailKind,
	type Identity,
	type LoginRef,
	type Provider,
	type ReadOffer,
	type Sighting,
	type SightingWindow,
	type Usage,
	type UsageAccount,
	type UsageBody,
	type UsageDeps,
	type UsagePolicy,
	type UsageSource,
	type UsageWindow,
} from './types.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

export const DEFAULT_POLICY: UsagePolicy = {
	discoverEveryMs: 30 * SEC,
	localEveryMs: 10 * SEC,
	delegatedBusyMs: 60 * SEC,
	delegatedQuietMs: 10 * MIN,
	spendingBusyMs: 5 * MIN,
	spendingMovingMs: 3 * MIN,
	spendingFlatMaxMs: 15 * MIN,
	spendingQuietMs: 30 * MIN,
	movingPoints: 1,
	jitter: 0.1,
	pullAfterUsableMs: 30 * SEC,
	rateLimitedBaseMs: 6 * MIN,
	rateLimitedMaxMs: 30 * MIN,
	rateLimitedMarginMs: 15 * MIN,
	rateLimitedSlowForMs: HOUR,
	unavailableBaseMs: 30 * SEC,
	unavailableMaxMs: 10 * MIN,
	unsupportedEveryMs: 30 * MIN,
	forgetAfterMs: 7 * 24 * HOUR,
	saveEveryMs: 5 * SEC,
	sendAfterMs: 200,
	asOfOnlyEveryMs: 60 * SEC,
};

const VERSION = 1;

interface Win extends SightingWindow {
	/** What gave this figure: a source's discover (its id) or one of its offers (`<source>/<key>`). */
	from: string;
}

interface Account {
	id: string;
	identity: Identity;
	label?: string;
	plan?: string;
	login?: 'ok' | 'relogin' | 'key';
	windows: Map<string, Win>;
	credits?: Sighting['credits'];
	/** The freshest stated block. */
	blocked?: { usableAt?: number; by: BlockedBy } | false;
	seenAt: number;
}

/** A wait an offer is under, kept across restarts. Times are absolute. */
interface Wait {
	kind?: FailKind;
	/** Consecutive failures of `kind`, from 0. */
	n: number;
	until?: number;
	/** `login`: what the source showed when it failed; the wait ends when that changes. */
	sig?: string;
	/** After a rate-limit: no faster than rateLimitedBaseMs until then. */
	slowUntil?: number;
	message?: string;
}

interface Offer {
	key: string;
	source: UsageSource;
	offer: ReadOffer;
	/** Source order, then offer order: the first spending offer for an identity wins. */
	rank: number;
	active: boolean;
	nextAt: number;
	inFlight: AbortController | null;
	/** It answered or failed once since start. */
	settled: boolean;
	/** It answered once since start. */
	answered: boolean;
	moved: boolean;
	flat: number;
	/** When its last read started. */
	lastAt: number;
}

interface SourceState {
	source: UsageSource;
	discovering: boolean;
	answered: boolean;
	nextAt: number;
	/** The latest successful answer per channel ('discover' or an offer key): presence, ownership. */
	channels: Map<string, Sighting[]>;
	problem?: string;
}

interface Watcher {
	fn: (body: UsageBody) => void;
	full?: string;
	key?: string;
	sentAt: number;
	changedAt?: number;
}

interface Saved {
	v: number;
	accounts: Array<{
		identity: Identity;
		label?: string;
		plan?: string;
		login?: Account['login'];
		windows: Win[];
		credits?: Sighting['credits'];
		blocked?: Account['blocked'];
		seenAt: number;
	}>;
	homes: Array<[Provider, string, string]>;
	waits: Record<string, Wait>;
	next: Record<string, number>;
}

const sameIdentity = (a: Identity, b: Identity) => a.provider === b.provider && a.user === b.user && (a.org ?? '') === (b.org ?? '');
const iso = (ms: number) => new Date(ms).toISOString();
const PROVIDERS: Provider[] = ['claude', 'codex'];

export function createUsage(deps: UsageDeps): Usage {
	const clock: Clock = deps.clock;
	const policy: UsagePolicy = { ...DEFAULT_POLICY, ...deps.policy };
	const log = deps.log ?? (() => {});

	const sources: SourceState[] = deps.sources.map((source) => ({ source, discovering: false, answered: false, nextAt: 0, channels: new Map() }));
	const accounts = new Map<string, Account>();
	const homes = new Map<string, string>(); // `${provider}\0${home}` -> account id
	const waits = new Map<string, Wait>();
	const next = new Map<string, number>(); // spending offers' next read, kept across restarts
	const offers = new Map<string, Offer>();
	const watchers = new Set<Watcher>();

	let loaded = false;
	let closed = false;
	let cancelWake: (() => void) | null = null;
	let wakeAt = Infinity;
	let savedText: string | null = null;
	let savedAt = -Infinity;
	let saving: Promise<void> | null = null;
	let saveAgain = false;
	/** A wait is being written: publish after it is on disk. */
	let holdSends = false;
	let body: UsageBody = { at: iso(clock.now()), accounts: [] };
	/** Bumped when what accountAt answers changes, so that a watcher is called for it. */
	let homesRev = 0;

	// ---------- load ----------

	void (async () => {
		let text: string | null = null;
		try {
			text = await deps.store.load();
		} catch (e) {
			log('warn', `usage: could not load the saved state: ${String(e)}`);
		}
		if (closed) return;
		if (text) {
			try {
				restore(JSON.parse(text) as Saved);
				savedText = text;
			} catch (e) {
				log('warn', `usage: the saved state does not read, starting empty: ${String(e)}`);
				accounts.clear();
				homes.clear();
				waits.clear();
				next.clear();
			}
		}
		loaded = true;
		pump();
	})();

	function restore(s: Saved): void {
		if (!s || s.v !== VERSION) return;
		for (const a of s.accounts) {
			const id = accountId(a.identity);
			accounts.set(id, {
				id,
				identity: a.identity,
				label: a.label,
				plan: a.plan,
				login: a.login,
				windows: new Map(a.windows.map((w) => [w.id, w])),
				credits: a.credits,
				blocked: a.blocked,
				seenAt: a.seenAt,
			});
		}
		for (const [provider, home, id] of s.homes) if (accounts.has(id)) homes.set(`${provider}\0${home}`, id);
		for (const [k, w] of Object.entries(s.waits)) waits.set(k, w);
		for (const [k, at] of Object.entries(s.next)) next.set(k, at);
	}

	function saved(): string {
		const s: Saved = {
			v: VERSION,
			accounts: [...accounts.values()].map((a) => ({
				identity: a.identity,
				label: a.label,
				plan: a.plan,
				login: a.login,
				windows: [...a.windows.values()],
				credits: a.credits,
				blocked: a.blocked,
				seenAt: a.seenAt,
			})),
			homes: [...homes].map(([k, id]) => {
				const [provider, home] = k.split('\0') as [Provider, string];
				return [provider, home, id];
			}),
			waits: Object.fromEntries(waits),
			next: Object.fromEntries(next),
		};
		return JSON.stringify(s);
	}

	function save(): Promise<void> {
		if (saving) {
			saveAgain = true;
			return saving;
		}
		const text = saved();
		if (text === savedText) {
			holdSends = false;
			return Promise.resolve();
		}
		savedAt = clock.now();
		saving = deps.store.save(text).then(
			() => {
				savedText = text;
			},
			(e: unknown) => log('warn', `usage: could not save the state: ${String(e)}`),
		).finally(() => {
			saving = null;
			if (saveAgain && !closed) {
				saveAgain = false;
				void save();
			} else holdSends = false;
			pump();
		});
		return saving;
	}

	/** Waits are written at once, and what they change is published after (design 10-sammenligning, 2). */
	function saveNow(): void {
		holdSends = true;
		void save();
	}

	// ---------- sources ----------

	function discover(s: SourceState): void {
		s.discovering = true;
		let p: Promise<Discovery>;
		try {
			p = s.source.discover();
		} catch (e) {
			p = Promise.reject(e);
		}
		p.then(
			(d) => {
				if (closed) return;
				s.discovering = false;
				s.answered = true;
				s.nextAt = clock.now() + policy.discoverEveryMs;
				s.problem = d.problem;
				const sightings = d.absent ? [] : d.sightings;
				const list = d.absent ? [] : d.offers;
				s.channels.set('discover', sightings);
				apply(s.source.id, sightings);
				const keys = new Set<string>();
				list.forEach((offer, i) => {
					const key = `${s.source.id}/${offer.key}`;
					keys.add(key);
					let o = offers.get(key);
					if (!o) {
						o = { key, source: s.source, offer, rank: 0, active: true, nextAt: next.get(key) ?? 0, inFlight: null, settled: false, answered: false, moved: false, flat: 0, lastAt: -Infinity };
						offers.set(key, o);
					}
					o.offer = offer;
					o.active = true;
					o.rank = sources.indexOf(s) * 10_000 + i;
				});
				for (const o of offers.values()) {
					if (o.source !== s.source || keys.has(o.key)) continue;
					o.active = false;
					s.channels.delete(o.key);
				}
				// A login wait ends when the source shows that the login behind the offer changed.
				for (const o of offers.values()) {
					const w = waits.get(o.key);
					if (o.source !== s.source || !o.active || w?.kind !== 'login') continue;
					if (w.sig !== signature(o)) {
						clearFailure(o, w);
						o.nextAt = clock.now();
					}
				}
				forget();
				pump();
			},
			(e: unknown) => {
				if (closed) return;
				s.discovering = false;
				s.nextAt = clock.now() + policy.discoverEveryMs;
				s.problem = `discover failed: ${e instanceof Error ? e.message : String(e)}`;
				log('warn', `usage: ${s.source.id} ${s.problem}`);
				pump();
			},
		);
	}

	function read(o: Offer): void {
		const ac = new AbortController();
		o.inFlight = ac;
		o.lastAt = clock.now();
		const before = o.offer.spends ? tightest(o.offer.spends) : null;
		let p: Promise<Sighting[]>;
		try {
			p = o.source.read(o.offer, ac.signal);
		} catch (e) {
			p = Promise.reject(e);
		}
		p.then(
			(sightings) => {
				if (closed || ac.signal.aborted) return;
				o.inFlight = null;
				o.settled = true;
				o.answered = true;
				const now = clock.now();
				if (o.active) sourceOf(o).channels.set(o.key, sightings);
				apply(o.key, sightings);
				const w = waits.get(o.key);
				if (w) clearFailure(o, w);
				if (o.offer.spends) {
					const after = tightest(o.offer.spends);
					o.moved = before != null && after != null && Math.abs(after - before) >= policy.movingPoints;
					o.flat = o.moved ? 0 : o.flat + 1;
				}
				o.nextAt = now + interval(o);
				if (o.offer.pace === 'spending') next.set(o.key, o.nextAt);
				pump();
			},
			(e: unknown) => {
				if (closed || ac.signal.aborted) return;
				o.inFlight = null;
				o.settled = true;
				fail(o, e);
				pump();
			},
		);
	}

	function fail(o: Offer, e: unknown): void {
		const now = clock.now();
		const kind: FailKind = e instanceof ReadError ? e.kind : 'unavailable';
		const message = e instanceof Error ? e.message : String(e);
		const prev = waits.get(o.key);
		const n = prev?.kind === kind ? prev.n + 1 : 0;
		const w: Wait = { kind, n, message, slowUntil: prev?.slowUntil };
		if (kind === 'rate-limited') {
			const backoff = Math.min(policy.rateLimitedMaxMs, policy.rateLimitedBaseMs * 1.5 ** n);
			const server = e instanceof ReadError && e.retryAfterMs != null ? e.retryAfterMs + policy.rateLimitedMarginMs : 0;
			w.until = now + Math.max(server, backoff);
			w.slowUntil = w.until + policy.rateLimitedSlowForMs;
		} else if (kind === 'unavailable') {
			w.until = now + Math.min(policy.unavailableMaxMs, policy.unavailableBaseMs * 2 ** n);
		} else if (kind === 'unsupported') {
			w.until = now + policy.unsupportedEveryMs;
		} else {
			w.sig = signature(o);
		}
		waits.set(o.key, w);
		if (w.until != null) o.nextAt = Math.max(o.nextAt, w.until);
		if (o.offer.pace === 'spending') next.set(o.key, o.nextAt);
		log('warn', `usage: ${o.key} ${kind}: ${message}`);
		saveNow();
	}

	function clearFailure(o: Offer, w: Wait): void {
		if (w.slowUntil != null && w.slowUntil > clock.now()) waits.set(o.key, { n: 0, slowUntil: w.slowUntil });
		else waits.delete(o.key);
	}

	/** What a `login` wait compares: the offer and the source's own sightings of its account, without what moves. */
	function signature(o: Offer): string {
		const seen = sourceOf(o).channels.get('discover') ?? [];
		const mine = seen.filter((s) => (o.offer.spends ? s.identity != null && sameIdentity(s.identity, o.offer.spends) : true));
		return JSON.stringify({ offer: o.offer, seen: mine.map((s) => [s.identity, s.local ?? null, s.home ?? null, s.login ?? null, s.label ?? null, s.plan ?? null]) });
	}

	const sourceOf = (o: Offer) => sources.find((s) => s.source === o.source)!;

	// ---------- merge ----------

	function apply(from: string, sightings: readonly Sighting[]): void {
		const now = clock.now();
		for (const s of sightings) {
			if (!s.identity) {
				// The login at this home can no longer be proven: it is no longer known whose it is.
				if (s.home != null && homes.delete(`${s.provider}\0${s.home}`)) homesRev++;
				continue;
			}
			const id = accountId(s.identity);
			let a = accounts.get(id);
			if (!a) {
				a = { id, identity: { provider: s.identity.provider, user: s.identity.user, ...(s.identity.org != null ? { org: s.identity.org } : {}) }, windows: new Map(), seenAt: now };
				accounts.set(id, a);
			}
			a.seenAt = now;
			if (s.label != null) a.label = s.label;
			if (s.plan != null) a.plan = s.plan;
			if (s.login != null) a.login = s.login;
			if (s.credits != null) a.credits = s.credits;
			if (s.blocked != null) a.blocked = s.blocked;
			for (const w of s.windows ?? []) {
				const had = a.windows.get(w.id);
				if (!had || w.asOf >= had.asOf) a.windows.set(w.id, { ...w, from });
			}
			if (s.home != null) {
				const k = `${s.identity.provider}\0${s.home}`;
				if (homes.get(k) !== id) {
					homes.set(k, id);
					homesRev++;
				}
			}
		}
	}

	function forget(): void {
		const cut = clock.now() - policy.forgetAfterMs;
		for (const [id, a] of accounts) {
			if (a.seenAt >= cut) continue;
			accounts.delete(id);
			for (const [k, v] of homes) if (v === id && homes.delete(k)) homesRev++;
		}
	}

	/** Every current sighting (the latest answer of each channel of each source). */
	function* current(): Generator<[string, Sighting]> {
		for (const s of sources) for (const list of s.channels.values()) for (const x of list) yield [s.source.id, x];
	}

	function running(): Map<string, number> {
		const perHome = new Map<string, Map<string, number>>();
		for (const [src, s] of current()) {
			if (!s.identity || !s.running) continue;
			const id = accountId(s.identity);
			const m = perHome.get(id) ?? new Map<string, number>();
			const k = s.home ?? `\0${src}`;
			m.set(k, Math.max(m.get(k) ?? 0, s.running));
			perHome.set(id, m);
		}
		return new Map([...perHome].map(([id, m]) => [id, [...m.values()].reduce((x, y) => x + y, 0)]));
	}

	function tightest(identity: Identity): number | null {
		const a = accounts.get(accountId(identity));
		let t: number | null = null;
		for (const w of a?.windows.values() ?? []) if (w.usedPercent != null && (t == null || w.usedPercent > t)) t = w.usedPercent;
		return t;
	}

	// ---------- pace and the ownership rule ----------

	function busyProvider(src: SourceState, run: Map<string, number>): boolean {
		const providers = new Set<Provider>();
		for (const list of src.channels.values()) for (const s of list) providers.add(s.provider);
		for (const [, s] of current()) {
			if (!providers.has(s.provider)) continue;
			if (s.identity ? (run.get(accountId(s.identity)) ?? 0) > 0 : (s.running ?? 0) > 0) return true;
		}
		return false;
	}

	function interval(o: Offer): number {
		const run = running();
		let ms: number;
		if (o.offer.pace === 'local') ms = policy.localEveryMs;
		else if (o.offer.pace === 'delegated') ms = busyProvider(sourceOf(o), run) ? policy.delegatedBusyMs : policy.delegatedQuietMs;
		else {
			const busy = o.offer.spends != null && (run.get(accountId(o.offer.spends)) ?? 0) > 0;
			if (!busy) ms = policy.spendingQuietMs;
			else if (o.moved) ms = policy.spendingMovingMs;
			else ms = Math.min(policy.spendingFlatMaxMs, policy.spendingBusyMs * 1.5 ** Math.max(0, o.flat - 1));
		}
		const w = waits.get(o.key);
		if (w?.slowUntil != null && w.slowUntil > clock.now()) ms = Math.max(ms, policy.rateLimitedBaseMs);
		return ms * (1 + policy.jitter * (2 * Math.random() - 1));
	}

	/**
	 * The ownership rule. A spending read of `id` waits while (a) any source marks it owned, (b) a source
	 * that owns accounts of its provider shows one it cannot identify (it might be this one), or (c) not
	 * every source has answered `discover` and every delegated offer has answered (and every local one
	 * answered or failed) once since start. (c) closes the start-up race: cswap's rows, with their `owned`, arrive through its
	 * delegated read, and a free local figure that would make the read needless is in before it.
	 *
	 * Several hosts may hold the same accounts (design 10-sammenligning, 4): the budget is shared between
	 * machines, so one host should read an account and the others take its figures. That is a per-host
	 * setting over which sources run; nothing in this rule depends on it.
	 */
	function mayNotSpend(id: Identity): boolean {
		// Only sources that may own this provider's accounts hold it: a failing cswap holds no Codex read.
		const mayOwn = (s: UsageSource) => !s.owns || s.owns.includes(id.provider);
		if (sources.some((s) => mayOwn(s.source) && !s.answered)) return true;
		// A delegated offer must have answered: a failed `cswap list` says nothing about what cswap owns.
		for (const o of offers.values()) {
			if (o.active && o.offer.pace === 'delegated' && !o.answered && mayOwn(o.source)) return true;
			if (o.active && o.offer.pace === 'local' && !o.settled) return true;
		}
		for (const s of sources) {
			let owns = false;
			let unproven = false;
			for (const list of s.channels.values()) {
				for (const x of list) {
					if (x.provider !== id.provider) continue;
					if (x.owned && x.identity && sameIdentity(x.identity, id)) return true;
					if (x.owned) owns = true;
					if (!x.identity) unproven = true;
				}
			}
			if (owns && unproven) return true;
		}
		return false;
	}

	/** The one spending offer that may read `id`: the first, unless a login or unsupported wait has parked it. */
	function lead(id: Identity): Offer | undefined {
		const all = [...offers.values()].filter((o) => o.active && o.offer.pace === 'spending' && o.offer.spends && sameIdentity(o.offer.spends, id)).sort((a, b) => a.rank - b.rank);
		return all.find((o) => {
			const k = waits.get(o.key)?.kind;
			return k !== 'login' && k !== 'unsupported';
		}) ?? all[0];
	}

	function dueAt(o: Offer, now: number): number {
		const w = waits.get(o.key);
		if (w?.kind === 'login') return Infinity;
		let at = Math.max(o.nextAt, w?.until ?? -Infinity);
		if (o.offer.pace === 'spending') {
			const id = o.offer.spends;
			if (!id || lead(id) !== o || mayNotSpend(id)) return Infinity;
			const a = accounts.get(accountId(id));
			const usableAt = a?.blocked ? a.blocked.usableAt : undefined;
			if (usableAt != null && usableAt + policy.pullAfterUsableMs > o.lastAt) at = Math.max(Math.min(at, usableAt + policy.pullAfterUsableMs), w?.until ?? -Infinity, now);
		}
		return at;
	}

	/**
	 * A spending read is skipped when anything but this offer gave its account a newer figure inside the
	 * interval: another source, or another offer of the same one (a Codex home's rollouts replace its probe).
	 */
	function fresherElsewhere(o: Offer): number | null {
		const a = o.offer.spends ? accounts.get(accountId(o.offer.spends)) : undefined;
		if (!a) return null;
		let newest = -Infinity;
		for (const w of a.windows.values()) if (w.from !== o.key && w.asOf > newest) newest = w.asOf;
		const ms = interval(o);
		return newest > clock.now() - ms ? newest + ms : null;
	}

	// ---------- the body ----------

	function build(now: number): UsageBody {
		const run = running();
		const out: UsageAccount[] = [];
		const failing = new Map<string, UsageAccount['failing']>();
		for (const o of offers.values()) {
			const w = waits.get(o.key);
			if (!o.active || !o.offer.spends || !w?.kind) continue;
			failing.set(accountId(o.offer.spends), { kind: w.kind, ...(w.until != null ? { retryAt: iso(w.until) } : {}) });
		}
		const isDefault = new Set<string>();
		const stated = new Map<string, NonNullable<Sighting['failing']>>();
		for (const [, s] of current()) {
			if (!s.identity) continue;
			const id = accountId(s.identity);
			if (s.isDefault) isDefault.add(id);
			if (s.failing && !stated.has(id)) stated.set(id, s.failing);
		}
		for (const a of accounts.values()) {
			const f = failing.get(a.id) ?? toFailing(stated.get(a.id));
			out.push(account(a.id, a.identity.provider, a.label, a.plan, a.login, [...a.windows.values()], a.credits, a.blocked, run.get(a.id) ?? 0, isDefault.has(a.id), f));
		}
		// Unproven sightings: their own accounts under (source, local), never merged, mapped or saved.
		const unproven = new Map<string, { src: string; s: Sighting }>();
		for (const [src, s] of current()) {
			if (s.identity) continue;
			const id = unprovenId(src, s.provider, s.local ?? s.home ?? '');
			const had = unproven.get(id);
			unproven.set(id, { src, s: had ? { ...had.s, ...s } : s });
		}
		for (const [id, { s }] of unproven) {
			out.push(account(id, s.provider, s.label ?? s.local, s.plan, s.login, s.windows ?? [], s.credits, s.blocked, s.running ?? 0, !!s.isDefault, toFailing(s.failing)));
		}
		out.sort((x, y) =>
			PROVIDERS.indexOf(x.provider) - PROVIDERS.indexOf(y.provider) ||
			Number(y.running > 0) - Number(x.running > 0) ||
			Number(!!y.isDefault) - Number(!!x.isDefault) ||
			x.label.localeCompare(y.label) ||
			x.id.localeCompare(y.id),
		);
		const problems: Array<{ source: string; message: string }> = [];
		for (const s of sources) if (s.problem) problems.push({ source: s.source.id, message: s.problem.slice(0, 400) });
		for (const o of offers.values()) {
			const w = waits.get(o.key);
			if (!o.active || !w?.kind) continue;
			if (o.offer.spends && w.kind !== 'unsupported') continue;
			problems.push({ source: o.source.id, message: `${w.kind}: ${w.message ?? ''}`.slice(0, 400) });
		}
		const b: UsageBody = { at: iso(now), accounts: out.slice(0, MAX_ACCOUNTS) };
		if (problems.length) b.problems = problems.slice(0, MAX_PROBLEMS);
		return b;
	}

	function toFailing(f: Sighting['failing']): UsageAccount['failing'] {
		return f ? { kind: f.kind, ...(f.retryAt != null ? { retryAt: iso(f.retryAt) } : {}) } : undefined;
	}

	function account(
		id: string, provider: Provider, label: string | undefined, plan: string | undefined, login: Account['login'],
		wins: SightingWindow[], credits: Sighting['credits'], blocked: Account['blocked'], run: number, isDefault: boolean, failing: UsageAccount['failing'],
	): UsageAccount {
		const order = (w: SightingWindow) => (w.id === '5h' ? 0 : w.id === '7d' ? 1 : 2);
		const windows: UsageWindow[] = [...wins].sort((x, y) => order(x) - order(y) || x.id.localeCompare(y.id)).slice(0, MAX_WINDOWS).map((w) => ({
			id: w.id,
			...(w.label != null ? { label: w.label } : {}),
			usedPercent: w.usedPercent == null ? null : Math.min(100, Math.max(0, w.usedPercent)),
			...(w.windowMins != null ? { windowMins: w.windowMins } : {}),
			...(w.resetsAt != null ? { resetsAt: iso(w.resetsAt) } : {}),
			asOf: iso(w.asOf),
		}));
		// Blocked: what the freshest source stated; else a full 5h or 7d window until the last of them resets.
		let block = blocked === undefined ? undefined : blocked || undefined;
		if (blocked === undefined) {
			const full = wins.filter((w) => (w.id === '5h' || w.id === '7d') && w.usedPercent != null && w.usedPercent >= 100);
			if (full.length) {
				const resets = full.map((w) => w.resetsAt);
				block = { by: 'limit', ...(resets.every((r) => r != null) ? { usableAt: Math.max(...(resets as number[])) } : {}) };
			}
		}
		const state: UsageAccount['state'] = login === 'relogin' || failing?.kind === 'login' ? 'relogin' : block ? 'blocked' : windows.length || blocked === false ? 'ok' : 'unknown';
		const a: UsageAccount = { id, provider, label: (label ?? `${provider} ${id.slice(0, 4)}`).slice(0, 200), state, windows, running: run };
		if (plan != null) a.plan = plan.slice(0, 60);
		if (block) {
			a.blockedBy = block.by;
			if (block.usableAt != null) a.usableAt = iso(block.usableAt);
		}
		if (credits) {
			a.credits = {
				...(credits.unlimited != null ? { unlimited: credits.unlimited } : {}),
				...(credits.balance != null ? { balance: credits.balance } : {}),
				...(credits.usedPercent != null ? { usedPercent: credits.usedPercent } : {}),
				...(credits.resetsAt != null ? { resetsAt: iso(credits.resetsAt) } : {}),
			};
		}
		if (isDefault) a.isDefault = true;
		if (failing) a.failing = failing;
		return a;
	}

	// ---------- the driver ----------

	const fullOf = (b: UsageBody) => `${homesRev} ${JSON.stringify({ ...b, at: undefined })}`;
	const stripAsOf = (b: UsageBody) => `${homesRev} ` + JSON.stringify(b.accounts.map((a) => ({ ...a, windows: a.windows.map(({ asOf: _, ...w }) => w) }))) + JSON.stringify(b.problems ?? null);

	function send(w: Watcher, now: number, full: string, key: string): void {
		w.full = full;
		w.key = key;
		w.sentAt = now;
		w.changedAt = undefined;
		try {
			// `at` is when it is sent: a watcher that joins late gets the body as of now, not of the last change.
			w.fn({ ...body, at: iso(now) });
		} catch (e) {
			log('warn', `usage: a watcher threw: ${String(e)}`);
		}
	}

	function pump(): void {
		if (closed || !loaded) return;
		const now = clock.now();
		let wake = Infinity;

		for (const s of sources) {
			if (!s.discovering && s.nextAt <= now) discover(s);
			if (!s.discovering) wake = Math.min(wake, s.nextAt);
		}
		for (const o of [...offers.values()].sort((a, b) => a.rank - b.rank)) {
			if (!o.active || o.inFlight) continue;
			let at = dueAt(o, now);
			if (at <= now && o.offer.pace === 'spending') {
				const skipTo = fresherElsewhere(o);
				if (skipTo != null) {
					o.nextAt = skipTo;
					next.set(o.key, skipTo);
					at = skipTo;
				}
			}
			if (at <= now) read(o);
			else wake = Math.min(wake, at);
		}

		// Send.
		body = build(now);
		const full = fullOf(body);
		const key = stripAsOf(body);
		for (const w of watchers) {
			if (w.full === full) continue;
			if (w.full === undefined) {
				send(w, now, full, key);
				continue;
			}
			let due: number;
			if (w.key !== key) {
				w.changedAt ??= now;
				due = w.changedAt + policy.sendAfterMs;
			} else {
				w.changedAt = undefined;
				due = w.sentAt + policy.asOfOnlyEveryMs;
			}
			if (due <= now && !holdSends) send(w, now, full, key);
			else if (!holdSends) wake = Math.min(wake, due);
		}

		// Save.
		if (!saving) {
			const text = saved();
			if (text !== savedText) {
				const due = savedAt + policy.saveEveryMs;
				if (due <= now) void save();
				else wake = Math.min(wake, due);
			}
		}

		if (wake !== wakeAt || !cancelWake) {
			cancelWake?.();
			cancelWake = null;
			wakeAt = wake;
			if (wake !== Infinity) {
				cancelWake = clock.after(Math.max(0, wake - now), () => {
					cancelWake = null;
					wakeAt = Infinity;
					pump();
				});
			}
		}
	}

	return {
		watch(fn) {
			const w: Watcher = { fn, sentAt: -Infinity };
			watchers.add(w);
			if (loaded && !closed) send(w, clock.now(), fullOf(body), stripAsOf(body));
			return () => void watchers.delete(w);
		},
		accountAt(login: LoginRef) {
			return homes.get(`${login.provider}\0${login.home}`) ?? null;
		},
		async close() {
			if (closed) return;
			closed = true;
			cancelWake?.();
			cancelWake = null;
			watchers.clear();
			for (const o of offers.values()) o.inFlight?.abort();
			if (!loaded) return;
			if (saving) await saving;
			const text = saved();
			if (text === savedText) return;
			try {
				await deps.store.save(text);
				savedText = text;
			} catch (e) {
				log('warn', `usage: could not save the state: ${String(e)}`);
			}
		},
	};
}
