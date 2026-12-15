// codexSource (design 10, 3.2): Codex logins and their limits. Three ways in:
// - `rollouts` (local, free): the last `token_count.rate_limits` line in each home's session files, and what
//   the host's own app-server pushed in `account/rateLimits/updated`.
// - `limits:<home>` (spending): `account/rateLimits/read`, from the host's own app-server for its own home,
//   else from a short-lived `codex app-server` started in that CODEX_HOME (a probe).
// Codex refreshes its own token under its own lock when it must; this sends no token anywhere.
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { connectAppServer, PeerClosedError, RpcCallError, RpcTimeoutError, type AppServer, type MessageChannel } from '@gjetr-live/codex';
import { stdioChannel } from '@gjetr-live/codex/appserver/node';
import type { Clock } from '@gjetr-live/protocol';
import { ReadError, type BlockedBy, type Discovery, type ReadOffer, type Sighting, type SightingWindow, type UsageSource } from '@gjetr-live/usage';
import type { Login, Logins } from './logins.ts';
import { onPath } from './cswapSource.ts';

/** Starts a `codex app-server` with this CODEX_HOME and initializes it. The caller closes it. */
export type Probe = (home: string, signal: AbortSignal) => Promise<AppServer>;

export interface CodexSourceDeps {
	logins: Pick<Logins, 'scan'>;
	clock: Clock;
	/** The host's own app-server and its home. A home with a server of its own is never probed. */
	own?: { home: string; server: () => AppServer | null };
	/** null: no probes (`cfg.usage.codexProbe: false`); homes without a server of their own run on rollouts alone. */
	probe: Probe | null;
	/** How long a read may take. */
	timeoutMs?: number;
}

const DAY = 86_400_000;
/** Codex renews a token older than about eight days when it starts; a probe must not do that to a home whose login a sibling shares. */
const RENEW_AFTER_MS = 7 * DAY;
const TAIL_BYTES = 64 * 1024;
const MAX_FILES = 24;

export function codexSource(deps: CodexSourceDeps): UsageSource {
	const timeoutMs = deps.timeoutMs ?? 20_000;
	let logins: Login[] = [];
	const files = new Map<string, { offset: number }>(); // rollout file -> where the next read starts
	const taken = new Map<string, number>(); // home -> the newest rollout reading returned
	let pushes: Sighting[] = [];
	let watched: AppServer | null = null;
	let unwatch: (() => void) | null = null;

	function watchOwn(): void {
		const server = deps.own?.server() ?? null;
		if (server === watched) return;
		unwatch?.();
		unwatch = null;
		watched = server;
		if (!server) return;
		unwatch = server.on('account/rateLimits/updated', (params: { rateLimits?: unknown }) => {
			const login = logins.find((l) => l.home === deps.own?.home);
			if (!login?.identity || !params?.rateLimits) return;
			const s = toSighting(login, snapshot(params.rateLimits, 'camel'), deps.clock.now(), false);
			if (s.windows?.length || s.credits) pushes.push(s);
		});
	}

	return {
		id: 'codex',
		owns: [],
		async discover(): Promise<Discovery> {
			logins = (await deps.logins.scan()).filter((l) => l.provider === 'codex' && l.login !== 'none');
			watchOwn();
			const sightings: Sighting[] = logins.map((l) => ({
				identity: l.identity,
				provider: 'codex',
				local: l.home,
				home: l.home,
				...(l.label != null ? { label: l.label } : {}),
				...(l.plan != null ? { plan: l.plan } : {}),
				login: l.login === 'key' ? 'key' : 'ok',
				isDefault: l.isDefault,
				running: l.pids.length,
			}));
			const offers: ReadOffer[] = logins.length ? [{ key: 'rollouts', pace: 'local' }] : [];
			for (const l of probeHomes(logins, deps.clock.now(), deps.own?.home, !!deps.probe)) offers.push({ key: `limits:${l.home}`, pace: 'spending', spends: l.identity! });
			return { sightings, offers };
		},
		async read(offer, signal) {
			if (offer.key === 'rollouts') {
				watchOwn();
				const out = pushes;
				pushes = [];
				for (const l of logins) {
					if (!l.identity) continue;
					const r = await newestRollout(l.home, files, deps.clock.now()).catch(() => null);
					if (!r || r.at <= l.changedAt || r.at <= (taken.get(l.home) ?? -Infinity)) continue;
					taken.set(l.home, r.at);
					out.push(toSighting(l, r.snap, r.at, true));
				}
				return out;
			}
			if (!offer.key.startsWith('limits:')) throw new ReadError('unsupported', `codex has no offer ${offer.key}`);
			const home = offer.key.slice('limits:'.length);
			const login = logins.find((l) => l.home === home);
			if (!login?.identity || !offer.spends) throw new ReadError('unavailable', `no Codex login in ${home} any more`);
			const own = deps.own?.home === home ? deps.own.server() : null;
			let server: AppServer;
			if (own && !own.ended) server = own;
			else if (deps.own?.home === home) throw new ReadError('unavailable', 'the host app-server is not running');
			else if (deps.probe) server = await deps.probe(home, signal).catch((e: unknown) => { throw asReadError(e); });
			else throw new ReadError('unsupported', 'Codex probes are off');
			try {
				const r = await server.request<Record<string, unknown>>('account/rateLimits/read', {}, { timeoutMs }).catch((e: unknown) => { throw asReadError(e); });
				if (typeof r?.accountId === 'string' && r.accountId !== offer.spends.org) throw new ReadError('unavailable', `the login in ${home} is another account than discovered`);
				return limitsSightings(login, r, deps.clock.now());
			} finally {
				if (server !== own) server.close();
			}
		},
	};
}

/**
 * The homes a `limits` read may run in: ChatGPT logins, one per identity (the one with agents running,
 * else the one renewed last), and never one whose token Codex would renew on start while another home holds
 * the same login: that renewal would log the sibling out.
 */
export function probeHomes(logins: Login[], now: number, ownHome: string | undefined, probes: boolean): Login[] {
	const byId = new Map<string, Login[]>();
	for (const l of logins) {
		if (!l.identity || l.login !== 'ok') continue;
		const k = `${l.identity.user}\0${l.identity.org ?? ''}`;
		byId.set(k, [...(byId.get(k) ?? []), l]);
	}
	const out: Login[] = [];
	for (const group of byId.values()) {
		const pick = [...group].sort((a, b) => b.pids.length - a.pids.length || (b.refreshedAt ?? b.changedAt) - (a.refreshedAt ?? a.changedAt))[0]!;
		const hasServer = pick.home === ownHome;
		if (!hasServer && !probes) continue;
		if (!hasServer && group.length > 1 && (pick.refreshedAt == null || now - pick.refreshedAt > RENEW_AFTER_MS)) continue;
		out.push(pick);
	}
	return out;
}

function asReadError(e: unknown): ReadError {
	if (e instanceof ReadError) return e;
	const msg = e instanceof Error ? e.message : String(e);
	if (e instanceof RpcTimeoutError || e instanceof PeerClosedError) return new ReadError('unavailable', msg);
	if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return new ReadError('unavailable', 'codex not found');
	if (e instanceof RpcCallError) {
		const said = msg.slice(e.method.length + 2); // the server's own words, without the method name
		if (/\b429\b|rate.?limited|too many requests/i.test(said)) return new ReadError('rate-limited', msg);
		if (/\b401\b|unauthori[sz]ed|log ?in|sign ?in|not authenticated/i.test(said)) return new ReadError('login', msg);
	}
	return new ReadError('unavailable', msg);
}

// ---------- the snapshot, in either spelling ----------

interface Win {
	usedPercent: number | null;
	windowMins?: number;
	resetsAt?: number;
}
interface Snapshot {
	primary?: Win;
	secondary?: Win;
	credits?: { unlimited?: boolean; balance?: string };
	planType?: string;
	reachedType?: string;
	spendControlReached?: boolean;
	limitName?: string;
}

/** A rate-limit snapshot from the app-server (camelCase) or a rollout line (snake_case). */
export function snapshot(raw: unknown, spelling: 'camel' | 'snake'): Snapshot {
	const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
	const k = (camel: string, snake: string) => r[spelling === 'camel' ? camel : snake];
	const win = (v: unknown): Win | undefined => {
		if (!v || typeof v !== 'object') return undefined;
		const w = v as Record<string, unknown>;
		const pct = spelling === 'camel' ? w.usedPercent : w.used_percent;
		const mins = spelling === 'camel' ? w.windowDurationMins : w.window_minutes;
		const reset = spelling === 'camel' ? w.resetsAt : w.resets_at;
		return {
			usedPercent: typeof pct === 'number' ? pct : null,
			...(typeof mins === 'number' && mins > 0 ? { windowMins: mins } : {}),
			...(typeof reset === 'number' ? { resetsAt: reset < 1e12 ? reset * 1000 : reset } : {}),
		};
	};
	const s: Snapshot = {};
	const p = win(r.primary);
	const q = win(r.secondary);
	if (p) s.primary = p;
	if (q) s.secondary = q;
	const c = r.credits as Record<string, unknown> | null | undefined;
	if (c && typeof c === 'object') {
		const bal = c.balance;
		s.credits = {
			...(typeof c.unlimited === 'boolean' ? { unlimited: c.unlimited } : {}),
			...(typeof bal === 'string' || typeof bal === 'number' ? { balance: String(bal).slice(0, 40) } : {}),
		};
	}
	const plan = k('planType', 'plan_type');
	if (typeof plan === 'string') s.planType = plan;
	const reached = k('rateLimitReachedType', 'rate_limit_reached_type');
	if (typeof reached === 'string' && reached) s.reachedType = reached;
	const spend = k('spendControlReached', 'spend_control_reached');
	if (spend === true) s.spendControlReached = true;
	const name = k('limitName', 'limit_name');
	if (typeof name === 'string' && name) s.limitName = name;
	return s;
}

const winId = (w: Win, fallback: string) => (w.windowMins === 300 ? '5h' : w.windowMins === 10_080 ? '7d' : w.windowMins ? `${w.windowMins}m` : fallback);

function windowsOf(s: Snapshot, asOf: number, prefix = '', label?: string): SightingWindow[] {
	const out: SightingWindow[] = [];
	for (const [w, fallback] of [[s.primary, 'primary'], [s.secondary, 'secondary']] as const) {
		if (!w) continue;
		const id = prefix ? `${prefix}/${winId(w, fallback)}` : winId(w, fallback);
		out.push({ id, usedPercent: w.usedPercent, asOf, ...(label ? { label } : {}), ...(w.windowMins ? { windowMins: w.windowMins } : {}), ...(w.resetsAt != null ? { resetsAt: w.resetsAt } : {}) });
	}
	return out;
}

function blockedOf(s: Snapshot, windows: SightingWindow[], allowed: boolean | undefined): Sighting['blocked'] {
	if (!s.reachedType && !s.spendControlReached && allowed !== false) return false;
	const t = (s.reachedType ?? '').toLowerCase();
	const by: BlockedBy = t.includes('credit') ? 'credits' : t.includes('workspace') || t.includes('spend') || (!t && s.spendControlReached) ? 'workspace' : 'limit';
	if (by !== 'limit') return { by };
	const full = windows.filter((w) => w.usedPercent != null && w.usedPercent >= 100 && w.resetsAt != null);
	const resets = (full.length ? full : windows.filter((w) => w.resetsAt != null)).map((w) => w.resetsAt!);
	return { by, ...(resets.length ? { usableAt: Math.max(...resets) } : {}) };
}

function toSighting(login: Login, s: Snapshot, asOf: number, fromRollout: boolean, allowed?: boolean): Sighting {
	const windows = windowsOf(s, asOf);
	const out: Sighting = { identity: login.identity, provider: 'codex', home: login.home };
	if (windows.length) out.windows = windows;
	if (s.planType) out.plan = s.planType;
	if (s.credits && (s.credits.unlimited != null || s.credits.balance != null)) out.credits = { ...(s.credits.unlimited != null ? { unlimited: s.credits.unlimited } : {}), ...(s.credits.balance != null ? { balance: s.credits.balance } : {}) };
	// A push or a rollout line with no windows says nothing about being blocked.
	if (windows.length || !fromRollout) out.blocked = blockedOf(s, windows, allowed);
	return out;
}

/** The answer of `account/rateLimits/read`. */
export function limitsSightings(login: Login, r: Record<string, unknown>, now: number): Sighting[] {
	const main = snapshot(r.rateLimits, 'camel');
	const s = toSighting(login, main, now, false, typeof r.ordinaryUsageAllowed === 'boolean' ? r.ordinaryUsageAllowed : undefined);
	const mainId = (r.rateLimits as { limitId?: unknown } | undefined)?.limitId;
	const by = r.rateLimitsByLimitId;
	if (by && typeof by === 'object') {
		for (const [id, raw] of Object.entries(by as Record<string, unknown>)) {
			if (id === mainId) continue;
			const snap = snapshot(raw, 'camel');
			s.windows = [...(s.windows ?? []), ...windowsOf(snap, now, `limit:${id}`, (snap.limitName ?? id).slice(0, 60))];
		}
	}
	return [s];
}

// ---------- rollouts ----------

const pad = (n: number) => String(n).padStart(2, '0');

/** The session folders a rollout of today or yesterday may be in (Codex names them by local date; UTC also, to be safe). */
export function rolloutDirs(home: string, now: number): string[] {
	const dirs = new Set<string>();
	for (const t of [now, now - DAY]) {
		const d = new Date(t);
		dirs.add(join(home, 'sessions', String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate())));
		dirs.add(join(home, 'sessions', String(d.getUTCFullYear()), pad(d.getUTCMonth() + 1), pad(d.getUTCDate())));
	}
	return [...dirs];
}

/** The newest `token_count` line with `rate_limits` among a home's recent rollouts, reading each file from where it was left. */
export async function newestRollout(home: string, offsets: Map<string, { offset: number }>, now: number): Promise<{ at: number; snap: Snapshot } | null> {
	const found: Array<{ path: string; mtime: number; size: number }> = [];
	for (const dir of rolloutDirs(home, now)) {
		let names: string[];
		try {
			names = await readdir(dir);
		} catch {
			continue;
		}
		for (const n of names) {
			if (!n.startsWith('rollout-') || !n.endsWith('.jsonl')) continue;
			const p = join(dir, n);
			const st = await stat(p).catch(() => null);
			if (st) found.push({ path: p, mtime: st.mtimeMs, size: st.size });
		}
	}
	found.sort((a, b) => b.mtime - a.mtime);
	let best: { at: number; snap: Snapshot } | null = null;
	for (const f of found.slice(0, MAX_FILES)) {
		const had = offsets.get(f.path);
		let from = had?.offset ?? Math.max(0, f.size - TAIL_BYTES);
		if (from > f.size) from = 0; // the file was replaced
		if (from === f.size) continue;
		const fh = await open(f.path, 'r');
		let text: string;
		try {
			const buf = Buffer.alloc(f.size - from);
			await fh.read(buf, 0, buf.length, from);
			text = buf.toString('utf8');
		} finally {
			await fh.close();
		}
		let start = 0;
		if (!had && from > 0) start = text.indexOf('\n') + 1; // the tail began mid-line
		const end = text.lastIndexOf('\n') + 1; // a last line not yet finished is read next time
		offsets.set(f.path, { offset: from + Buffer.byteLength(text.slice(0, end)) });
		for (const line of text.slice(start, end).split('\n')) {
			if (!line.includes('"rate_limits"')) continue;
			let l: { timestamp?: unknown; payload?: { type?: unknown; rate_limits?: unknown } };
			try {
				l = JSON.parse(line);
			} catch {
				continue;
			}
			if (l.payload?.type !== 'token_count' || !l.payload.rate_limits) continue;
			const at = typeof l.timestamp === 'string' ? Date.parse(l.timestamp) : NaN;
			if (Number.isNaN(at) || (best && at <= best.at)) continue;
			best = { at, snap: snapshot(l.payload.rate_limits, 'snake') };
		}
	}
	const live = new Set(found.map((f) => f.path));
	for (const p of offsets.keys()) if (p.startsWith(join(home, 'sessions')) && !live.has(p)) offsets.delete(p);
	return best;
}

// ---------- the probe ----------

/** The real `codex` binary on PATH, past Omarchy's account shims (which would pick a home of their own). */
export async function realCodex(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
	return onPath('codex', env, (dir) => /[\\/]omarchy[\\/]agent-accounts[\\/]bin[\\/]?$/.test(dir));
}

/** A probe that starts `<bin> app-server` with CODEX_HOME set to the home it is given. */
export function probeWith(bin: string, clock: Clock, env: NodeJS.ProcessEnv = process.env): Probe {
	return async (home, signal) => {
		if (signal.aborted) throw new ReadError('unavailable', 'aborted');
		let channel: MessageChannel | null = null;
		const stop = () => channel?.close();
		signal.addEventListener('abort', stop, { once: true });
		try {
			return await connectAppServer(async () => (channel = await stdioChannel([bin, 'app-server'], { env: { ...env, CODEX_HOME: home } })), {
				client: { name: 'gjetr_live_usage', version: '0' },
				clock,
			});
		} catch (e) {
			stop(); // initialize failed: the child must not outlive the probe
			throw e;
		}
	};
}

