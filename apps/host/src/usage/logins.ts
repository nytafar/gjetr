// Logins (design 10, 1.4 and 3.3): who is logged in where on this machine, and which login a process uses.
// Reads identity fields only. A credential file's text is parsed, the few fields below are taken out of it,
// and the text is dropped: no token is returned, logged or kept.
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Clock } from '@gjetr/protocol';
import type { Identity, LoginRef, Provider } from '@gjetr/usage';
import type { ProcessTable, ProcInfo } from './processTable.ts';

export interface Login extends LoginRef {
	identity: Identity | null;
	/** The login's email, from the profile (Claude) or the id token (Codex). */
	label?: string;
	plan?: string;
	login: 'ok' | 'key' | 'none';
	/** Agent processes running in this home. */
	pids: number[];
	isDefault: boolean;
	/**
	 * When the login in this home last changed: the identity file's mtime when first seen in this host
	 * process, then the time a scan saw another identity there. Guards rollout attribution and probes.
	 */
	changedAt: number;
	/** Codex: `last_refresh`, when Codex last renewed this home's token. */
	refreshedAt?: number;
}

export interface Logins {
	/**
	 * The default homes of the host's own user, the home of every running `claude` and `codex` process, and
	 * every home seen earlier in this host process that still has its identity file. Cached for 15 s;
	 * concurrent calls share one scan.
	 */
	scan(): Promise<Login[]>;
	/**
	 * The login a running process uses, resolved once per process (pid and start time); null for one that is no
	 * agent or not ours. Any number of calls at once share a process scan.
	 */
	ofProcess(pid: number): Promise<LoginRef | null>;
}

export interface LoginsDeps {
	/** null: no adapter for this platform. Then only the default homes are listed and `ofProcess` answers null. */
	procs: ProcessTable | null;
	clock: Clock;
	env: NodeJS.ProcessEnv;
	cacheMs?: number;
}

const CACHE_MS = 15_000;

/** Which agent a process is: `claude`, `codex`, or a node/bun running either. */
export function agentOf(p: Pick<ProcInfo, 'name' | 'argv0' | 'argv'>): Provider | null {
	const names = [p.name, basename(p.argv0)];
	if (names.includes('claude')) return 'claude';
	if (names.includes('codex')) return 'codex';
	if (names.some((n) => /^(node|bun|deno)$/.test(n))) {
		const script = p.argv.slice(1).find((a) => !a.startsWith('-')) ?? '';
		if (/@anthropic-ai[\\/]claude-code|[\\/]claude-code[\\/]|[\\/]claude(\.m?js)?$/.test(script)) return 'claude';
		if (/@openai[\\/]codex|[\\/]codex(\.m?js)?$/.test(script)) return 'codex';
	}
	return null;
}

/** The config dir a process of `provider` uses, from its own environment. */
export function homeOf(provider: Provider, env: Record<string, string>, fallbackHome: string): string {
	const dir = provider === 'claude' ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
	if (dir) return resolve(dir);
	return join(env.HOME || fallbackHome, provider === 'claude' ? '.claude' : '.codex');
}

export function createLogins(deps: LoginsDeps): Logins {
	const userHome = deps.env.HOME || homedir();
	const cacheMs = deps.cacheMs ?? CACHE_MS;
	// The defaults are the plain `claude` and `codex` of the host's user: $HOME-based, as cswap's `active` is
	// when it runs without CLAUDE_CONFIG_DIR. The host's own CLAUDE_CONFIG_DIR and CODEX_HOME are not defaults.
	const defaults: LoginRef[] = [
		{ provider: 'claude', home: join(userHome, '.claude') },
		{ provider: 'codex', home: join(userHome, '.codex') },
	];
	const isDefault = (r: LoginRef) => defaults.some((d) => d.provider === r.provider && d.home === r.home);
	const seen = new Map<string, LoginRef>();
	const resolved = new Map<string, LoginRef | null>(); // `${pid}:${startedAt}` -> its login
	const changed = new Map<string, { who: string; at: number }>(); // home key -> identity seen there, since when
	let cached: { at: number; logins: Login[] } | null = null;
	let inFlight: Promise<Login[]> | null = null;
	let procCache: { at: number; list: ProcInfo[] } | null = null;
	let scans = 0; // process scans started; a scan's number says what it started after
	let running: { n: number; list: Promise<ProcInfo[]> } | null = null; // the newest one, until it answers

	const keyOf = (r: LoginRef) => `${r.provider}\0${r.home}`;

	/** A process list whose scan is numbered after `after`: the running scan where it is one, else a new one. */
	function listAfter(procs: ProcessTable, after: number): Promise<ProcInfo[]> {
		if (running && running.n > after) return running.list;
		const n = ++scans;
		const at = deps.clock.now();
		const list = procs
			.list()
			.catch(() => [] as ProcInfo[])
			.then((list) => {
				procCache = { at, list };
				if (running?.n === n) running = null;
				return list;
			});
		running = { n, list };
		return list;
	}

	async function refOf(p: ProcInfo): Promise<LoginRef | null> {
		const k = `${p.pid}:${p.startedAt}`;
		if (resolved.has(k)) return resolved.get(k)!;
		const provider = agentOf(p);
		let ref: LoginRef | null = null;
		if (provider && deps.procs) {
			const env = await deps.procs.env(p.pid);
			if (env) ref = { provider, home: homeOf(provider, env, userHome) };
		}
		resolved.set(k, ref);
		return ref;
	}

	async function doScan(): Promise<Login[]> {
		const list = deps.procs ? await listAfter(deps.procs, scans) : [];
		const live = new Set(list.map((p) => `${p.pid}:${p.startedAt}`));
		for (const k of resolved.keys()) if (!live.has(k)) resolved.delete(k);
		const pids = new Map<string, number[]>();
		for (const p of list) {
			if (!agentOf(p)) continue;
			const ref = await refOf(p);
			if (!ref) continue;
			seen.set(keyOf(ref), ref);
			pids.set(keyOf(ref), [...(pids.get(keyOf(ref)) ?? []), p.pid]);
		}
		const homes = new Map<string, LoginRef>();
		for (const d of defaults) homes.set(keyOf(d), d);
		for (const [k, r] of seen) homes.set(k, r);
		const out: Login[] = [];
		for (const [k, ref] of homes) {
			const id = ref.provider === 'claude' ? await readClaude(ref.home) : await readCodex(ref.home);
			const running = pids.get(k) ?? [];
			// A home is listed while something runs in it or its identity file is there; a default home also
			// when its directory is (a login that is gone shows as `none`).
			if (!id.file && running.length === 0 && !(isDefault(ref) && (await exists(ref.home)))) {
				if (!isDefault(ref)) seen.delete(k);
				continue;
			}
			const who = id.identity ? `${id.identity.user}\0${id.identity.org ?? ''}` : '';
			const was = changed.get(k);
			const changedAt = !was ? (id.mtime ?? deps.clock.now()) : was.who === who ? was.at : deps.clock.now();
			changed.set(k, { who, at: changedAt });
			out.push({
				provider: ref.provider,
				home: ref.home,
				identity: id.identity,
				...(id.label != null ? { label: id.label } : {}),
				...(id.plan != null ? { plan: id.plan } : {}),
				login: id.login,
				pids: running,
				isDefault: isDefault(ref),
				changedAt,
				...(id.refreshedAt != null ? { refreshedAt: id.refreshedAt } : {}),
			});
		}
		return out;
	}

	return {
		scan() {
			const now = deps.clock.now();
			if (cached && now - cached.at < cacheMs) return Promise.resolve(cached.logins);
			if (inFlight) return inFlight;
			inFlight = doScan().then(
				(logins) => {
					cached = { at: deps.clock.now(), logins };
					inFlight = null;
					return logins;
				},
				(e: unknown) => {
					inFlight = null;
					throw e;
				},
			);
			return inFlight;
		},
		async ofProcess(pid) {
			if (!deps.procs) return null;
			const known = procCache && deps.clock.now() - procCache.at < cacheMs ? procCache.list : listAfter(deps.procs, 0);
			const asked = scans;
			let p = (await known).find((x) => x.pid === pid);
			// Not there: it may have started since. Only a scan that started after this call can tell.
			if (!p) p = (await listAfter(deps.procs, asked)).find((x) => x.pid === pid);
			if (!p) return null;
			const ref = await refOf(p);
			if (ref) seen.set(keyOf(ref), ref);
			return ref;
		},
	};
}

// ---------- identity files ----------

interface Read {
	identity: Identity | null;
	label?: string;
	plan?: string;
	login: Login['login'];
	/** The identity file exists. */
	file: boolean;
	mtime?: number;
	refreshedAt?: number;
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

async function readJson(path: string): Promise<{ json: Record<string, unknown>; mtime: number } | null> {
	try {
		const [text, st] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
		const json = JSON.parse(text) as unknown;
		return json && typeof json === 'object' ? { json: json as Record<string, unknown>, mtime: st.mtimeMs } : null;
	} catch {
		return null;
	}
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * Claude: identity from the credential file's `claudeAiOauth` ids where the credentials are in a file;
 * else (macOS keeps them in the Keychain) from the profile's `oauthAccount`. The label is the profile's email.
 */
export async function readClaude(home: string): Promise<Read> {
	const credsFile = await readJson(join(home, '.credentials.json'));
	let creds: { user?: string; org?: string; plan?: string } = {};
	if (credsFile) {
		const o = obj(credsFile.json.claudeAiOauth);
		creds = { user: str(o.accountUuid), org: str(o.organizationUuid), plan: str(o.subscriptionType) };
	}
	// The default home's profile is ~/.claude.json beside ~/.claude; a CLAUDE_CONFIG_DIR keeps it inside.
	let profileFile = await readJson(join(home, '.claude.json'));
	if (!profileFile && basename(home) === '.claude') profileFile = await readJson(join(dirname(home), '.claude.json'));
	const account = obj(profileFile?.json.oauthAccount);
	const profile = { user: str(account.accountUuid), org: str(account.organizationUuid), email: str(account.emailAddress) };
	const ids = creds.user ? creds : profile;
	const identity: Identity | null = ids.user ? { provider: 'claude', user: ids.user, ...(ids.org ? { org: ids.org } : {}) } : null;
	const mtime = credsFile?.mtime ?? profileFile?.mtime;
	return {
		identity,
		...(profile.email ? { label: profile.email } : {}),
		...(creds.plan ? { plan: creds.plan } : {}),
		login: identity ? 'ok' : 'none',
		file: !!(credsFile || profile.user),
		...(mtime != null ? { mtime } : {}),
	};
}

/** Codex: `<home>/auth.json`. Identity is the ChatGPT user and account id; the email and plan come from the id token's claims. */
export async function readCodex(home: string): Promise<Read> {
	const f = await readJson(join(home, 'auth.json'));
	if (!f) return { identity: null, login: 'none', file: false };
	const tokens = obj(f.json.tokens);
	const claims = idTokenClaims(tokens.id_token);
	const auth = obj(claims['https://api.openai.com/auth']);
	const user = str(auth.chatgpt_user_id) ?? str(auth.user_id);
	const org = str(tokens.account_id) ?? str(auth.chatgpt_account_id);
	const mode = str(f.json.auth_mode);
	const refreshed = str(f.json.last_refresh) ? Date.parse(str(f.json.last_refresh)!) : NaN;
	const chatgpt = mode !== 'apikey' && !!user && !!org;
	const key = !chatgpt && (mode === 'apikey' || !!str(f.json.OPENAI_API_KEY));
	return {
		identity: chatgpt ? { provider: 'codex', user: user!, org: org! } : null,
		...(str(claims.email) ? { label: str(claims.email)! } : {}),
		...(str(auth.chatgpt_plan_type) ? { plan: str(auth.chatgpt_plan_type)! } : {}),
		login: chatgpt ? 'ok' : key ? 'key' : 'none',
		file: true,
		mtime: f.mtime,
		...(Number.isNaN(refreshed) ? {} : { refreshedAt: refreshed }),
	};
}

/** The payload of a JWT, decoded locally. Its signature is not checked: this is our own user's file. */
function idTokenClaims(jwt: unknown): Record<string, unknown> {
	if (typeof jwt !== 'string') return {};
	const part = jwt.split('.')[1];
	if (!part) return {};
	try {
		return obj(JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
	} catch {
		return {};
	}
}
