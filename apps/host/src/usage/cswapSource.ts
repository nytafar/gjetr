// cswapSource (design 10, 3.2): the Claude accounts claude-swap holds, through exactly `cswap list --json`.
// cswap polls the provider for its accounts, so every row but an API-key login is `owned`: nobody else may
// spend its budget. Beyond the schemaVersion 1 contract it reads only the secret-free slot index
// (`sequence.json`) and the slot profiles' `.claude.json`, for the account id a row lacks; never cswap's
// `credentials/` and never its usage cache.
import { execFile } from 'node:child_process';
import { access, constants, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { ReadError, type Discovery, type Identity, type Sighting, type SightingWindow, type UsageSource } from '@gjetr-live/usage';

/** Runs cswap with these arguments and environment; resolves with stdout. Rejects with `code` 'ENOENT' when there is no cswap. */
export type RunCswap = (args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<string>;

export interface CswapSourceDeps {
	run?: RunCswap;
	/** Is cswap on this machine? Default: an executable `cswap` on PATH. */
	present?: () => Promise<boolean>;
	/** cswap's data dir (holds `sequence.json` and `sessions/`). Default: as cswap resolves it. */
	dataDir?: string;
	env?: NodeJS.ProcessEnv;
	uid?: number;
	timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;

export function cswapSource(deps: CswapSourceDeps = {}): UsageSource {
	const env = deps.env ?? process.env;
	const dataDir = deps.dataDir ?? cswapDataDir(env);
	const uid = deps.uid ?? process.getuid?.() ?? -1;
	const run = deps.run ?? execCswap(deps.timeoutMs ?? TIMEOUT_MS);
	const present = deps.present ?? (() => onPath('cswap', env));
	return {
		id: 'cswap',
		owns: ['claude'],
		async discover(): Promise<Discovery> {
			if (!(await present())) return { sightings: [], offers: [], absent: true };
			return { sightings: [], offers: [{ key: 'list', pace: 'delegated' }] };
		},
		async read(offer, signal) {
			if (offer.key !== 'list') throw new ReadError('unsupported', `cswap has no offer ${offer.key}`);
			const childEnv: NodeJS.ProcessEnv = { ...env };
			// `active` is the login of the default home: run as a plain shell would, not inside a session profile.
			delete childEnv.CLAUDE_CONFIG_DIR;
			delete childEnv.CLAUDE_SECURESTORAGE_CONFIG_DIR;
			if (uid === 0) childEnv.CONTAINER = '1';
			let out: string;
			try {
				out = await run(['list', '--json'], childEnv, signal);
			} catch (e) {
				const err = e as NodeJS.ErrnoException & { stdout?: string };
				// cswap prints its error envelope on stdout and exits non-zero.
				if (typeof err.stdout === 'string' && err.stdout.trim().startsWith('{')) out = err.stdout;
				else throw new ReadError('unavailable', `cswap list failed: ${err.code === 'ENOENT' ? 'not found' : err.message.split('\n')[0]}`);
			}
			return parseCswapList(out, await slotIds(dataDir));
		},
	};
}

/** cswap's data dir: `$XDG_DATA_HOME/claude-swap` (default ~/.local/share/claude-swap) on Linux, ~/.claude-swap-backup elsewhere. */
export function cswapDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
	const home = env.HOME || homedir();
	if (platform === 'linux') {
		const xdg = env.XDG_DATA_HOME?.replace(/^~(?=\/|$)/, home);
		if (xdg && isAbsolute(xdg)) return join(xdg, 'claude-swap');
		return join(home, '.local', 'share', 'claude-swap');
	}
	return join(home, '.claude-swap-backup');
}

function execCswap(timeoutMs: number): RunCswap {
	return (args, env, signal) =>
		new Promise((ok, no) => {
			execFile('cswap', args, { env, encoding: 'utf8', timeout: timeoutMs, signal, maxBuffer: 8 * 1024 * 1024 }, (e, stdout) => {
				if (e) no(Object.assign(e, { stdout }));
				else ok(stdout);
			});
		});
}

export async function onPath(bin: string, env: NodeJS.ProcessEnv, skip?: (dir: string) => boolean): Promise<string | null> {
	for (const dir of (env.PATH ?? '').split(delimiter)) {
		if (!dir || skip?.(dir)) continue;
		const p = join(dir, bin);
		if (await access(p, constants.X_OK).then(() => true, () => false)) return p;
	}
	return null;
}

// ---------- the slot index ----------

export interface SlotId {
	user: string;
	/** The organisation as the index has it ('' when cswap stored none); a row must agree with it. */
	indexOrg: string;
	/** The organisation of the identity: the index's, else the slot profile's (cswap stores '' when it had no profile to copy it from). */
	org?: string;
	/** The slot profile's `oauthAccount` agrees (true), disagrees (false), or there is no profile to ask (undefined). */
	profile?: boolean;
}

/**
 * Account ids per slot number, from `sequence.json` (`accounts.<n>.uuid`, `.organizationUuid`), each
 * cross-checked against `sessions/<n>-<slug>/.claude.json` where that profile exists. Null when the index
 * cannot be read: every row then has no proven identity.
 */
export async function slotIds(dataDir: string): Promise<Map<number, SlotId> | null> {
	let seq: unknown;
	try {
		seq = JSON.parse(await readFile(join(dataDir, 'sequence.json'), 'utf8'));
	} catch {
		return null;
	}
	const accounts = (seq as { accounts?: unknown })?.accounts;
	if (!accounts || typeof accounts !== 'object') return null;
	let sessionDirs: string[] = [];
	try {
		sessionDirs = await readdir(join(dataDir, 'sessions'));
	} catch {
		// no session profiles yet
	}
	const out = new Map<number, SlotId>();
	for (const [n, a] of Object.entries(accounts as Record<string, unknown>)) {
		const rec = a as { uuid?: unknown; organizationUuid?: unknown };
		if (!/^\d+$/.test(n) || typeof rec?.uuid !== 'string' || !rec.uuid) continue;
		const indexOrg = typeof rec.organizationUuid === 'string' ? rec.organizationUuid : '';
		const id: SlotId = { user: rec.uuid, indexOrg, ...(indexOrg ? { org: indexOrg } : {}) };
		const dir = sessionDirs.find((d) => d.startsWith(`${n}-`));
		if (dir) {
			try {
				const prof = JSON.parse(await readFile(join(dataDir, 'sessions', dir, '.claude.json'), 'utf8')) as { oauthAccount?: { accountUuid?: unknown; organizationUuid?: unknown } };
				const oa = prof.oauthAccount;
				const profOrg = typeof oa?.organizationUuid === 'string' ? oa.organizationUuid : '';
				if (oa && typeof oa.accountUuid === 'string') id.profile = oa.accountUuid === id.user && (!profOrg || !indexOrg || profOrg === indexOrg);
				if (id.profile && !id.org && profOrg) id.org = profOrg;
			} catch {
				// no profile yet, or one being written: the index stands alone
			}
		}
		out.set(Number(n), id);
	}
	return out;
}

// ---------- the list ----------

interface CswapWindow {
	pct?: unknown;
	resetsAt?: unknown;
	name?: unknown;
}

/** Maps `cswap list --json` (schemaVersion 1) to sightings. `slots` is `slotIds`; null means no row is proven. */
export function parseCswapList(text: string, slots: Map<number, SlotId> | null): Sighting[] {
	let doc: Record<string, unknown>;
	try {
		doc = JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new ReadError('unavailable', 'cswap list printed no JSON');
	}
	if (doc?.schemaVersion !== 1) throw new ReadError('unsupported', `cswap list speaks schema ${String(doc?.schemaVersion)}, not 1`);
	if (doc.error) {
		const e = doc.error as { type?: unknown; message?: unknown };
		throw new ReadError('unavailable', `cswap: ${String(e.type ?? 'error')}: ${String(e.message ?? '')}`.slice(0, 300));
	}
	if (!Array.isArray(doc.accounts)) throw new ReadError('unavailable', 'cswap list has no accounts');
	return (doc.accounts as Array<Record<string, unknown>>).map((row) => mapRow(row, slots));
}

function mapRow(row: Record<string, unknown>, slots: Map<number, SlotId> | null): Sighting {
	const n = typeof row.number === 'number' ? row.number : NaN;
	const status = typeof row.usageStatus === 'string' ? row.usageStatus : 'unavailable';
	const s: Sighting = { identity: identityOf(row, n, slots), provider: 'claude', local: `slot ${n}` };
	const label = str(row.alias) ?? str(row.email);
	if (label) s.label = label;
	const plan = str((row.plan as { label?: unknown } | undefined)?.label);
	if (plan) s.plan = plan;
	if (typeof row.active === 'boolean') s.isDefault = row.active;
	if (status === 'relogin_required' || status === 'no_credentials') s.login = 'relogin';
	else if (status === 'api_key') s.login = 'key';
	else s.login = 'ok';
	s.owned = status !== 'api_key';

	const live = row.usage && typeof row.usage === 'object' ? (row.usage as Record<string, unknown>) : null;
	const usage = live ?? (row.lastGoodUsage && typeof row.lastGoodUsage === 'object' ? (row.lastGoodUsage as Record<string, unknown>) : null);
	const asOf = time(live ? row.usageFetchedAt : row.lastGoodFetchedAt);
	if (usage && asOf != null) {
		const windows: SightingWindow[] = [];
		const add = (id: string, w: unknown, windowMins?: number, label?: string) => {
			if (!w || typeof w !== 'object') return;
			const c = w as CswapWindow;
			const resetsAt = time(c.resetsAt);
			windows.push({ id, usedPercent: typeof c.pct === 'number' ? c.pct : null, asOf, ...(label ? { label } : {}), ...(windowMins ? { windowMins } : {}), ...(resetsAt != null ? { resetsAt } : {}) });
		};
		add('5h', usage.fiveHour, 300);
		add('7d', usage.sevenDay, 10_080);
		if (Array.isArray(usage.scoped)) for (const w of usage.scoped as CswapWindow[]) if (typeof w?.name === 'string' && w.name) add(`model:${slug(w.name)}`, w, undefined, w.name.slice(0, 60));
		s.windows = windows;
		const spend = usage.spend as { used?: unknown; limit?: unknown; pct?: unknown; currency?: unknown; resetsAt?: unknown } | undefined;
		if (spend && typeof spend === 'object') {
			const resetsAt = time(spend.resetsAt);
			s.credits = {
				...(typeof spend.pct === 'number' ? { usedPercent: Math.min(100, Math.max(0, spend.pct)) } : {}),
				...(typeof spend.used === 'number' && typeof spend.limit === 'number' ? { balance: `${spend.used}/${spend.limit} ${String(spend.currency ?? '')}`.trim().slice(0, 40) } : {}),
				...(resetsAt != null ? { resetsAt } : {}),
			};
		}
	}
	const usableAt = time(row.usableAt);
	if (usableAt != null) s.blocked = { usableAt, by: 'limit' };
	else if (live) s.blocked = false;

	if (status === 'unavailable' || status === 'token_expired' || status === 'keychain_unavailable' || status === 'foreign_credential') {
		const err = str(row.usageError) ?? status;
		const retryAt = time(row.usageRetryAt);
		const kind = /429/.test(err) ? 'rate-limited' : 'unavailable';
		s.failing = { kind, ...(retryAt != null ? { retryAt } : {}) };
	}
	return s;
}

/**
 * A row's identity: its slot in the index, which must exist and agree with the row's organisation, and
 * whose profile (where there is one) must name the same account. Anything else is unproven.
 */
function identityOf(row: Record<string, unknown>, n: number, slots: Map<number, SlotId> | null): Identity | null {
	const slot = Number.isInteger(n) ? slots?.get(n) : undefined;
	if (!slot || slot.profile === false) return null;
	const org = typeof row.organizationUuid === 'string' ? row.organizationUuid : '';
	if (org !== slot.indexOrg) return null;
	return { provider: 'claude', user: slot.user, ...(slot.org ? { org: slot.org } : {}) };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

function time(v: unknown): number | undefined {
	if (typeof v !== 'string') return undefined;
	const t = Date.parse(v);
	return Number.isNaN(t) ? undefined : t;
}

export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'model';
