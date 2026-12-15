// claudeSource (design 10, 3.2, with the changes of 10-bruk-sammenligning): every Claude login on this
// machine as a sighting, so each home maps to an account and its agents count as running even when only
// cswap has figures for it. Two offers:
// - `statusline` (local, free): what the statusline forwarder spooled (session/statusline.ts).
// - `direct:<home>` (spending): one GET of Anthropic's usage endpoint with the access token Claude Code
//   stored, read at that moment and forgotten. Offered only when cswap is not on this machine; whether it
//   runs at all is still the ledger's ownership rule. On Linux the token and the ids it spends come from
//   `<home>/.credentials.json`; on macOS from the Keychain item "Claude Code-credentials" (the default home
//   only: another config dir has an item of its own name), with the ids from the profile's `oauthAccount`.
// No retry, no renewal, no write to any credential: a 401 is `login`, a 429 is `rate-limited`.
import { execFile } from 'node:child_process';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Clock } from '@gjetr-live/protocol';
import { ReadError, type Discovery, type Identity, type ReadOffer, type Sighting, type SightingWindow, type UsageSource } from '@gjetr-live/usage';
import { onPath, slug } from './cswapSource.ts';
import { readClaude, type Login, type Logins } from './logins.ts';

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const OAUTH_BETA = 'oauth-2025-04-20';
export const KEYCHAIN_SERVICE = 'Claude Code-credentials';

/** Port to the macOS Keychain item "Claude Code-credentials". */
export interface Keychain {
	/** Claude Code's stored credential JSON, or null when there is none to read. Asked only inside a read. */
	read(signal: AbortSignal): Promise<string | null>;
	/** The item's modification date, read from its attributes without its secret; null when unknown. */
	stamp(): Promise<string | null>;
}

export interface ClaudeSourceDeps {
	logins: Pick<Logins, 'scan'>;
	clock: Clock;
	/** Where the statusline forwarder writes (`<state dir>/statusline`). */
	spoolDir: string;
	/** May the direct read be offered? Default: when there is no cswap on this machine. */
	direct?: () => Promise<boolean>;
	/** Whose PATH the default `direct` searches for cswap. */
	env?: NodeJS.ProcessEnv;
	fetch?: typeof fetch;
	/** Default: `security` on macOS, none elsewhere. */
	keychain?: Keychain | null;
	platform?: NodeJS.Platform;
	timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;
const PROFILE_SCOPE = 'user:profile';
/** A spool file nobody has rewritten for this long is gone with its session. */
const SPOOL_MAX_AGE_MS = 8 * 86_400_000;

export function claudeSource(deps: ClaudeSourceDeps): UsageSource {
	const platform = deps.platform ?? process.platform;
	const keychain = deps.keychain !== undefined ? deps.keychain : platform === 'darwin' ? macKeychain() : null;
	const directOn = deps.direct ?? (async () => !(await onPath('cswap', deps.env ?? process.env)));
	const fetchFn = deps.fetch ?? fetch;
	const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
	let logins: Login[] = [];
	// The numbers last taken from each config dir's spool file and when they first appeared there.
	const taken = new Map<string, { key: string; at: number }>();

	return {
		id: 'claude',
		owns: [],
		async discover(): Promise<Discovery> {
			logins = (await deps.logins.scan()).filter((l) => l.provider === 'claude' && l.login !== 'none');
			const direct = await directOn().catch(() => false);
			// With cswap on the machine its rows name and judge the accounts (alias, plan, relogin): a sighting
			// here every 30 s would overwrite that with the email and an 'ok'. Then this source says only where
			// each account is logged in and what runs there.
			const sightings: Sighting[] = logins.map((l) => ({
				identity: l.identity,
				provider: 'claude',
				local: l.home,
				home: l.home,
				isDefault: l.isDefault,
				running: l.pids.length,
				...(direct ? { ...(l.label != null ? { label: l.label } : {}), ...(l.plan != null ? { plan: l.plan } : {}), login: l.login === 'key' ? 'key' : 'ok' } : {}),
			}));
			const offers: ReadOffer[] = [];
			if (await hasSpool(deps.spoolDir)) offers.push({ key: 'statusline', pace: 'local' });
			if (direct) {
				const now = deps.clock.now();
				const seen = new Set<string>();
				// Busy homes first: the ledger runs one spending read per account, the first offer that names it.
				for (const l of [...logins].sort((a, b) => b.pids.length - a.pids.length)) {
					const d = await directSpends(l, now, platform, keychain);
					if (!d) continue;
					const { spends, marker } = d;
					const k = `${spends.user}\0${spends.org ?? ''}`;
					if (seen.has(k)) continue;
					seen.add(k);
					offers.push({ key: `direct:${l.home}`, pace: 'spending', spends, marker });
				}
			}
			return { sightings, offers };
		},
		async read(offer, signal) {
			if (offer.key === 'statusline') return readSpool(deps.spoolDir, logins, taken, deps.clock.now());
			if (!offer.key.startsWith('direct:')) throw new ReadError('unsupported', `claude has no offer ${offer.key}`);
			const home = offer.key.slice('direct:'.length);
			const login = logins.find((l) => l.home === home);
			if (!login?.identity || !offer.spends) throw new ReadError('unavailable', `no Claude login in ${home} any more`);
			return [await readDirect(login, offer.spends, { keychain, platform, fetchFn, timeoutMs, now: deps.clock.now() }, signal)];
		},
	};
}

// ---------- the stored credential ----------

interface Cred {
	user?: string;
	org?: string;
	plan?: string;
	expiresAt?: number;
	scopes?: string[];
	/** The access token. Held only inside one read. */
	access?: string;
}

/** The fields of Claude Code's credential JSON (`{"claudeAiOauth": {...}}`) a read needs. The rest is not looked at. */
function parseCred(text: string): Cred | null {
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return null;
	}
	const o = (doc as { claudeAiOauth?: unknown })?.claudeAiOauth;
	if (!o || typeof o !== 'object') return null;
	const r = o as Record<string, unknown>;
	const s = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
	const cred: Cred = {};
	if (s(r.accountUuid)) cred.user = s(r.accountUuid)!;
	if (s(r.organizationUuid)) cred.org = s(r.organizationUuid)!;
	if (s(r.subscriptionType)) cred.plan = s(r.subscriptionType)!;
	if (typeof r.expiresAt === 'number') cred.expiresAt = r.expiresAt;
	if (Array.isArray(r.scopes)) cred.scopes = r.scopes.filter((x): x is string => typeof x === 'string');
	if (s(r.accessToken)) cred.access = s(r.accessToken)!;
	return cred;
}

async function credFile(home: string): Promise<Cred | null | 'absent'> {
	let text: string;
	try {
		text = await readFile(join(home, '.credentials.json'), 'utf8');
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : null;
	}
	return parseCred(text);
}

const usable = (c: Cred, now: number) => !!c.access && !!c.plan && (c.expiresAt == null || c.expiresAt > now) && (!c.scopes || c.scopes.includes(PROFILE_SCOPE));

/**
 * The account a direct read in this home would spend, or null when none is offered: a subscription login
 * whose stored token has the profile scope and has not expired (Linux, judged from the file), or the
 * default home's profile ids where the token is in the Keychain (macOS: judged at read time, so the
 * Keychain's secret is not read every 30 s). With a `marker` of the credential that changes when Claude
 * Code renews it (the token's expiry; the Keychain item's modification date, else the profile's mtime), so
 * a 401 wait ends once the login is renewed. Never the token or anything made from it.
 */
async function directSpends(l: Login, now: number, platform: NodeJS.Platform, keychain: Keychain | null): Promise<{ spends: Identity; marker: string } | null> {
	if (!l.identity || l.login !== 'ok') return null;
	const c = await credFile(l.home);
	if (c === null) return null;
	if (c !== 'absent') {
		if (!c.user || !usable(c, now) || !sameId(c, l.identity)) return null;
		const marker = c.expiresAt != null ? `expires:${c.expiresAt}` : `mtime:${await mtime(join(l.home, '.credentials.json'))}`;
		return { spends: { provider: 'claude', user: c.user, ...(c.org ? { org: c.org } : {}) }, marker };
	}
	if (platform === 'darwin' && keychain && l.isDefault) {
		const stamp = await keychain.stamp().catch(() => null);
		const marker = stamp ? `keychain:${stamp}` : `profile:${await mtime(join(dirname(l.home), '.claude.json'))}`;
		return { spends: l.identity, marker };
	}
	return null;
}

const mtime = (path: string) => stat(path).then((s) => String(s.mtimeMs), () => 'none');

const sameId = (a: { user?: string; org?: string }, b: Identity) => a.user === b.user && (a.org ?? '') === (b.org ?? '');

async function readDirect(
	login: Login,
	spends: Identity,
	o: { keychain: Keychain | null; platform: NodeJS.Platform; fetchFn: typeof fetch; timeoutMs: number; now: number },
	signal: AbortSignal,
): Promise<Sighting> {
	let cred: Cred | null;
	const file = await credFile(login.home);
	if (file !== 'absent') {
		cred = file;
		if (!cred) throw new ReadError('unavailable', `the credentials in ${login.home} cannot be read`);
		if (!sameId(cred, spends)) throw new ReadError('unavailable', `the login in ${login.home} is another account than discovered`);
	} else if (o.platform === 'darwin' && o.keychain && login.isDefault) {
		const text = await o.keychain.read(signal);
		cred = text ? parseCred(text) : null;
		if (!cred) throw new ReadError('unavailable', 'no Claude credentials could be read from the Keychain');
		const profile = (await readClaude(login.home)).identity;
		if (!profile || !sameId(profile, spends) || (cred.user && !sameId(cred, spends))) throw new ReadError('unavailable', `the login in ${login.home} is another account than discovered`);
	} else {
		throw new ReadError('unavailable', `no stored Claude credentials for ${login.home}`);
	}
	if (!cred.access) throw new ReadError('login', 'no access token is stored');
	if (cred.expiresAt != null && cred.expiresAt <= o.now) throw new ReadError('unavailable', 'the stored access token has expired; Claude Code renews it when it next runs');
	if (cred.scopes && !cred.scopes.includes(PROFILE_SCOPE)) throw new ReadError('unsupported', `the stored token lacks the ${PROFILE_SCOPE} scope`);

	let res: Response;
	try {
		res = await o.fetchFn(USAGE_URL, {
			headers: { Authorization: `Bearer ${cred.access}`, 'anthropic-beta': OAUTH_BETA, Accept: 'application/json', 'User-Agent': 'gjetr-live' },
			signal: AbortSignal.any([signal, AbortSignal.timeout(o.timeoutMs)]),
			redirect: 'error',
		});
	} catch (e) {
		throw new ReadError('unavailable', `usage request failed: ${e instanceof Error ? e.name : 'error'}`);
	} finally {
		cred.access = undefined;
	}
	if (res.status === 401) throw new ReadError('login', 'the usage endpoint answered 401');
	if (res.status === 429) throw new ReadError('rate-limited', 'the usage endpoint answered 429', retryAfterMs(res.headers.get('retry-after'), o.now));
	if (!res.ok) throw new ReadError('unavailable', `the usage endpoint answered ${res.status}`);
	let body: unknown;
	try {
		body = await res.json();
	} catch {
		throw new ReadError('unavailable', 'the usage endpoint sent no JSON');
	}
	return usageSighting(login, spends, body, o.now);
}

/** Retry-After as seconds or an HTTP date, in ms from now. */
export function retryAfterMs(v: string | null, now: number): number | undefined {
	if (!v) return undefined;
	const s = Number(v.trim());
	if (Number.isFinite(s) && s >= 0) return s * 1000;
	const t = Date.parse(v);
	return Number.isNaN(t) ? undefined : Math.max(0, t - now);
}

const pct = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : null);
const isoTime = (v: unknown): number | undefined => {
	if (typeof v !== 'string') return undefined;
	const t = Date.parse(v);
	return Number.isNaN(t) ? undefined : t;
};

/**
 * The usage endpoint's answer as a sighting: `five_hour`/`seven_day` (`utilization` in percent, `resets_at`
 * ISO) as `5h`/`7d`, each `limits[]` entry scoped to a model as `model:<slug>` (the ids cswapSource uses),
 * and `extra_usage` (in cents) as credits, as cswap maps them.
 */
export function usageSighting(login: Pick<Login, 'home'>, identity: Identity, body: unknown, now: number): Sighting {
	const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	const windows: SightingWindow[] = [];
	const add = (id: string, w: unknown, windowMins?: number) => {
		if (!w || typeof w !== 'object') return;
		const r = w as Record<string, unknown>;
		if (!('utilization' in r)) return;
		const resetsAt = isoTime(r.resets_at);
		windows.push({ id, usedPercent: pct(r.utilization), asOf: now, ...(windowMins ? { windowMins } : {}), ...(resetsAt != null ? { resetsAt } : {}) });
	};
	add('5h', b.five_hour, 300);
	add('7d', b.seven_day, 10_080);
	if (Array.isArray(b.limits)) {
		for (const lim of b.limits as Array<Record<string, unknown>>) {
			const name = (lim?.scope as { model?: { display_name?: unknown } } | undefined)?.model?.display_name;
			if (typeof name !== 'string' || !name || typeof lim.percent !== 'number') continue;
			const resetsAt = isoTime(lim.resets_at);
			windows.push({ id: `model:${slug(name)}`, label: name.slice(0, 60), usedPercent: pct(lim.percent), asOf: now, ...(resetsAt != null ? { resetsAt } : {}) });
		}
	}
	const s: Sighting = { identity, provider: 'claude', local: login.home, home: login.home, windows };
	const eu = b.extra_usage as Record<string, unknown> | null | undefined;
	if (eu && typeof eu === 'object' && eu.is_enabled === true) {
		const used = eu.used_credits;
		const limit = eu.monthly_limit;
		const resetsAt = isoTime(eu.resets_at);
		const credits: NonNullable<Sighting['credits']> = {
			...(pct(eu.utilization) != null ? { usedPercent: pct(eu.utilization)! } : {}),
			...(typeof used === 'number' && typeof limit === 'number' ? { balance: `${used / 100}/${limit / 100} ${typeof eu.currency === 'string' ? eu.currency : 'USD'}`.slice(0, 40) } : {}),
			...(limit === null ? { unlimited: true } : {}),
			...(resetsAt != null ? { resetsAt } : {}),
		};
		if (Object.keys(credits).length) s.credits = credits;
	}
	return s;
}

/** `security find-generic-password -s "Claude Code-credentials" -w`. The first read may ask the user to allow it. */
export function macKeychain(timeoutMs = TIMEOUT_MS): Keychain {
	return {
		read: (signal) =>
			new Promise((ok) => {
				execFile('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], { encoding: 'utf8', timeout: timeoutMs, signal }, (e, stdout) => ok(e ? null : stdout));
			}),
		// Without -w `security` prints the item's attributes only; the secret is neither read nor asked for.
		stamp: () =>
			new Promise((ok) => {
				execFile('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE], { encoding: 'utf8', timeout: timeoutMs }, (e, stdout) => ok(e ? null : keychainStamp(stdout)));
			}),
	};
}

/** The `mdat` attribute of `security find-generic-password` output (`"mdat"<timedate>=0x… "20261215213000Z\000"`). */
export function keychainStamp(attrs: string): string | null {
	return /"mdat"<timedate>=[^"\n]*"(\d{14}Z)/.exec(attrs)?.[1] ?? null;
}

// ---------- the statusline spool ----------

const SPOOL_NAME = /^\d+$/;

async function hasSpool(dir: string): Promise<boolean> {
	try {
		return (await readdir(dir)).some((n) => SPOOL_NAME.test(n));
	} catch {
		return false;
	}
}

export interface SpoolReading {
	dir: string;
	writtenAt: number;
	/** The rate_limits as written, for change detection. */
	key: string;
	windows: SightingWindow[];
}

/** One spool file: `<config dir>\n<epoch seconds>\n<the statusline JSON>`. Windows carry no asOf yet (0). */
export function parseSpool(text: string): SpoolReading | null {
	const a = text.indexOf('\n');
	const b = a < 0 ? -1 : text.indexOf('\n', a + 1);
	if (b < 0) return null;
	const dir = text.slice(0, a);
	const epoch = Number(text.slice(a + 1, b));
	if (!dir.startsWith('/') || !Number.isFinite(epoch) || epoch <= 0) return null;
	let doc: unknown;
	try {
		doc = JSON.parse(text.slice(b + 1));
	} catch {
		return null;
	}
	const rl = (doc as { rate_limits?: unknown })?.rate_limits;
	const r = (rl && typeof rl === 'object' ? rl : {}) as Record<string, unknown>;
	const windows: SightingWindow[] = [];
	const parts: unknown[] = [];
	for (const [id, field, mins] of [['5h', 'five_hour', 300], ['7d', 'seven_day', 10_080]] as const) {
		const w = r[field] as Record<string, unknown> | undefined;
		if (!w || typeof w !== 'object' || typeof w.used_percentage !== 'number') continue;
		const resetsAt = typeof w.resets_at === 'number' && w.resets_at > 0 ? w.resets_at * 1000 : undefined;
		parts.push([id, w.used_percentage, resetsAt ?? null]);
		windows.push({ id, usedPercent: pct(w.used_percentage), windowMins: mins, asOf: 0, ...(resetsAt != null ? { resetsAt } : {}) });
	}
	return { dir: resolve(dir), writtenAt: epoch * 1000, key: JSON.stringify(parts), windows };
}

/**
 * The spool's readings for the logins they belong to. Claude Code re-prints what a session last saw, so a
 * rewrite says nothing about its numbers being new: a reading counts only when its numbers differ from
 * the last ones taken from that config dir, with the time they first appeared as `asOf` (the first reading
 * seen in this process counts at the time its file was written). It is given to the login in that dir only
 * when written after the login last changed, and dropped when the dir has no proven login. A file whose
 * windows have all reset, or that nobody has rewritten for 8 days, is deleted.
 */
async function readSpool(dir: string, logins: Login[], taken: Map<string, { key: string; at: number }>, now: number): Promise<Sighting[]> {
	let names: string[];
	try {
		names = (await readdir(dir)).filter((n) => SPOOL_NAME.test(n));
	} catch {
		return [];
	}
	const out: Sighting[] = [];
	for (const name of names) {
		const path = join(dir, name);
		const text = await readFile(path, 'utf8').catch(() => null);
		const r = text === null ? null : parseSpool(text);
		if (!r) continue;
		const live = r.windows.filter((w) => w.resetsAt == null || w.resetsAt > now);
		if (now - r.writtenAt > SPOOL_MAX_AGE_MS || (r.windows.length > 0 && live.length === 0)) {
			await rm(path, { force: true }).catch(() => {});
			continue;
		}
		const login = logins.find((l) => l.home === r.dir && l.identity && l.login === 'ok');
		if (!login?.identity || r.writtenAt <= login.changedAt || live.length === 0) continue;
		const k = `${r.dir}\0${login.identity.user}\0${login.identity.org ?? ''}`;
		const last = taken.get(k);
		if (last?.key === r.key) continue;
		taken.set(k, { key: r.key, at: r.writtenAt });
		out.push({ identity: login.identity, provider: 'claude', local: login.home, home: login.home, windows: live.map((w) => ({ ...w, asOf: r.writtenAt })) });
	}
	return out;
}
