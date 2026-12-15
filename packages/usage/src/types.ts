// The ledger's interface (design 10, 1.2) and the UsageSource seam (1.3).
import type { Clock } from '@gjetr-live/protocol';

export type Provider = 'claude' | 'codex';

// ---------- The wire body (1.1). Local until the `usage` message joins packages/protocol. ----------

export const MAX_ACCOUNTS = 64;
export const MAX_WINDOWS = 16;
export const MAX_PROBLEMS = 8;

export interface UsageWindow {
	/** Stable within the account: '5h', '7d', 'model:<slug>', 'limit:<id>'. */
	id: string;
	label?: string;
	/** 0–100 as the provider said; null when it listed the window without a figure. */
	usedPercent: number | null;
	windowMins?: number;
	resetsAt?: string;
	/** When this figure was read at its source. */
	asOf: string;
}

export type AccountState = 'ok' | 'blocked' | 'relogin' | 'unknown';
export type BlockedBy = 'limit' | 'credits' | 'workspace';
export type FailKind = 'rate-limited' | 'login' | 'unavailable' | 'unsupported';

export interface UsageAccount {
	/** Opaque. The same for one (provider, account, organisation) on every host and after every restart. */
	id: string;
	provider: Provider;
	/** The user's alias for it, else its email. */
	label: string;
	plan?: string;
	state: AccountState;
	usableAt?: string;
	blockedBy?: BlockedBy;
	windows: UsageWindow[];
	credits?: { unlimited?: boolean; balance?: string; usedPercent?: number; resetsAt?: string };
	/** Agent processes on the host that run on this account now. */
	running: number;
	isDefault?: boolean;
	/** The last read failed; `windows` are the last good ones. */
	failing?: { kind: FailKind; retryAt?: string };
}

/** The `usage` message without `v` and `t`. The whole state: a client replaces what it had. */
export interface UsageBody {
	/** The host's clock when it sent this. */
	at: string;
	accounts: UsageAccount[];
	problems?: Array<{ source: string; message: string }>;
}

// ---------- The ledger (1.2) ----------

export interface UsageStore {
	load(): Promise<string | null>;
	save(text: string): Promise<void>;
}

export interface UsageDeps {
	sources: readonly UsageSource[];
	/** One JSON text kept across restarts. */
	store: UsageStore;
	clock: Clock;
	/** Every pace and threshold; defaults in DEFAULT_POLICY. */
	policy?: Partial<UsagePolicy>;
	log?: (level: 'info' | 'warn', msg: string) => void;
}

export interface Usage {
	/**
	 * Calls `fn` with the current body, then after every change (a change within one second; a change
	 * in `asOf` alone at most every 60 s). The first call comes when the saved state has loaded or
	 * failed to load, never before.
	 */
	watch(fn: (body: UsageBody) => void): () => void;
	/** The id of the account logged in at a config dir, or null while that is not known. */
	accountAt(login: LoginRef): string | null;
	/** Stops reading, aborts reads in flight, saves. */
	close(): Promise<void>;
}

export interface LoginRef {
	provider: Provider;
	/** The absolute config dir. */
	home: string;
}

export interface UsagePolicy {
	discoverEveryMs: number;
	localEveryMs: number;
	/** The delegated offer while any account of a provider it has seen is busy, and while none is. */
	delegatedBusyMs: number;
	delegatedQuietMs: number;
	/** A spending offer for a busy account: base, while its tightest window moves, the flat ceiling. */
	spendingBusyMs: number;
	spendingMovingMs: number;
	spendingFlatMaxMs: number;
	/** A spending offer for a quiet account. */
	spendingQuietMs: number;
	/** How far (percentage points) the tightest window must move between reads to count as moving. */
	movingPoints: number;
	/** ± this fraction on every pace. */
	jitter: number;
	/** A blocked account's next spending read is pulled to its `usableAt` plus this. */
	pullAfterUsableMs: number;
	rateLimitedBaseMs: number;
	rateLimitedMaxMs: number;
	/** Added to the server's Retry-After. */
	rateLimitedMarginMs: number;
	/** After a rate-limit the offer is read no faster than rateLimitedBaseMs for this long. */
	rateLimitedSlowForMs: number;
	unavailableBaseMs: number;
	unavailableMaxMs: number;
	unsupportedEveryMs: number;
	/** An account no source has seen for this long is forgotten. */
	forgetAfterMs: number;
	saveEveryMs: number;
	/** A change is sent this long after it happened (at most one second). */
	sendAfterMs: number;
	/** A change in `asOf` alone waits for a real change or this long. */
	asOfOnlyEveryMs: number;
}

// ---------- The UsageSource seam (1.3) ----------

export interface UsageSource {
	/** 'cswap' | 'claude' | 'codex' | 'fake' */
	readonly id: string;
	/**
	 * The providers whose accounts this source may mark `owned` (cswap: ['claude']); [] when it never owns.
	 * A spending read for provider P waits only for sources that may own P accounts. Left out, the source
	 * may own any provider's (the safe default). Sightings marked `owned` are obeyed whatever this says.
	 */
	readonly owns?: readonly Provider[];
	/** What is there, without spending anything: no network, no provider budget. */
	discover(): Promise<Discovery>;
	/** One read of one offer from its latest `discover`. Resolves with what it saw; rejects with ReadError. */
	read(offer: ReadOffer, signal: AbortSignal): Promise<Sighting[]>;
}

export interface Discovery {
	sightings: Sighting[];
	offers: ReadOffer[];
	/** The tool behind this source is not on this machine. Not an error. */
	absent?: boolean;
	problem?: string;
}

export interface ReadOffer {
	/** Stable within the source. The ledger keeps the offer's pace and waits under `<source.id>/<key>`. */
	key: string;
	/**
	 * local:     files and memory on this machine. Free.
	 * delegated: asks a tool that keeps its own budget (cswap). Cheap, but a process.
	 * spending:  costs the provider budget of the account in `spends`.
	 */
	pace: 'local' | 'delegated' | 'spending';
	spends?: Identity;
	/**
	 * A non-secret mark of the stored credential a read would use (its expiry, a modification time); never
	 * the token or a hash of it. A change lifts a `login` wait: the login was renewed.
	 */
	marker?: string;
}

export interface Identity {
	provider: Provider;
	user: string;
	org?: string;
}

export interface SightingWindow {
	id: string;
	label?: string;
	usedPercent: number | null;
	windowMins?: number;
	resetsAt?: number;
	asOf: number;
}

export interface Sighting {
	/** Proven identity, or null when the source cannot prove one. */
	identity: Identity | null;
	provider: Provider;
	/** The source's own handle. Shown for a null identity; never compared across sources. */
	local?: string;
	/** The config dir this login was seen in. */
	home?: string;
	label?: string;
	plan?: string;
	login?: 'ok' | 'relogin' | 'key';
	isDefault?: boolean;
	/** Agent processes seen in `home`. */
	running?: number;
	/** The tool behind this source polls the provider for this account. Nobody else may spend its budget. */
	owned?: boolean;
	windows?: SightingWindow[];
	credits?: { unlimited?: boolean; balance?: string; usedPercent?: number; resetsAt?: number };
	/** false: the source says the account is usable. Absent: it says nothing. */
	blocked?: { usableAt?: number; by: BlockedBy } | false;
	/** The source's own tool reports a failure of its reads (cswap's `usageError`, `usageRetryAt`). */
	failing?: { kind: FailKind; retryAt?: number };
}

export class ReadError extends Error {
	readonly kind: FailKind;
	/** With `rate-limited`: the server's Retry-After. */
	readonly retryAfterMs: number | undefined;
	constructor(kind: FailKind, message: string, retryAfterMs?: number) {
		super(message);
		this.name = 'ReadError';
		this.kind = kind;
		this.retryAfterMs = retryAfterMs;
	}
}
