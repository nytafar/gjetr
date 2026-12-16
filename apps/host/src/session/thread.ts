// ThreadConversation (design 05, 3.3 and 5.3): a managed Codex thread read through its own App
// Server. Each connection is one epoch: initialize, thread/resume as the snapshot, everything that
// arrived before it queued behind it, then the plugin's thread reducer's monotonic merge (./codexThread.ts
// holds the thread). Server requests are left unanswered unless we decide them (B20); an answer goes on
// the epoch the request came on.
import type { AppServer } from '@gjetr-live/codex';
import type { Clock } from '@gjetr-live/protocol';
import type { ConversationState } from '@gjetr-live/conversation';
import { CodexThread, type CodexRequest, type ThreadChange } from './codexThread.ts';

export const RECONNECT_MS = [1000, 2000, 5000, 15_000];
export const INITIAL_TURNS = 20;

export type Changed = (c: { type: 'replaced' } | { type: 'turns'; changed: readonly string[]; removed: readonly string[] } | { type: 'facts' }) => void;

export interface ThreadOptions {
	sock: string;
	threadId: string;
	gen: number;
	clock: Clock;
	connect: (sock: string) => Promise<AppServer>;
	changed: Changed;
	log?: (level: 'info' | 'warn', msg: string) => void;
	/**
	 * CoS's own thread (05 §10): the server is lent by CoS and never closed here, its server requests
	 * are CoS's, and the snapshot is read with thread/read + thread/turns/list. thread/resume would load
	 * the thread on CoS's server with our settings instead of CoS's (measured on 0.174, 13 Dec: the two
	 * reads leave the thread unloaded).
	 */
	borrowed?: boolean;
}

export class ThreadConversation {
	/** The thread: its turns, requests, landed prompts and facts. */
	readonly thread = new CodexThread();
	#o: ThreadOptions;
	#epoch = 0;
	#as: AppServer | null = null;
	/** Our listeners on a borrowed server, removed instead of closing it. */
	#offs: Array<() => void> = [];
	#closed = false;
	#attempt = 0;
	#retry: (() => void) | null = null;
	#problem: string | null = null;
	#loaded = false;
	#loadingEarlier = false;

	constructor(o: ThreadOptions) {
		this.#o = o;
		void this.#connect();
	}

	/** The draft the projection and the view read. */
	get state(): ConversationState {
		return this.thread.state;
	}
	get loaded(): boolean {
		return this.#loaded;
	}
	get problem(): string | null {
		return this.#problem;
	}
	get threadId(): string {
		return this.#o.threadId;
	}
	get connected(): boolean {
		return this.#as !== null && !this.#as.ended;
	}

	async #connect(): Promise<void> {
		if (this.#closed) return;
		const epoch = ++this.#epoch;
		const queued: Array<() => ThreadChange> = [];
		let snapshotIn = false;
		const feed = (fold: () => ThreadChange) => {
			if (this.#closed || epoch !== this.#epoch) return;
			if (!snapshotIn) {
				queued.push(fold);
				return;
			}
			this.#say(this.#fold(fold));
		};
		let as: AppServer;
		try {
			as = await this.#o.connect(this.#o.sock);
		} catch (e) {
			return this.#lost(epoch, `The App Server does not answer: ${e instanceof Error ? e.message : String(e)}`);
		}
		if (this.#closed || epoch !== this.#epoch) return this.#let(as);
		this.#unhook();
		this.#as = as;
		const gen = this.#o.gen;
		const borrowed = this.#o.borrowed === true;
		this.#offs.push(as.on('*', (params, method) => {
			// A lent server carries other threads too (CoS's voice sessions): only this thread's events.
			if (borrowed && typeof params?.threadId === 'string' && params.threadId !== this.#o.threadId) return;
			feed(() => this.thread.notification(epoch, gen, method, params));
		}));
		if (!borrowed) {
			as.onServerRequest((req) => {
				feed(() => this.thread.request(epoch, gen, { id: req.id, method: req.method, params: req.params }));
				return undefined; // left unanswered: answered by answer(), or never
			});
		}
		as.onEnd((end) => {
			if (this.#as === as) this.#as = null;
			this.#lost(epoch, `App Server-lenka falt (${end.reason})`);
		});
		try {
			const snap = borrowed
				? {
					...(await as.request<Record<string, unknown>>('thread/read', { threadId: this.#o.threadId, includeTurns: false }, { timeoutMs: 30_000 })),
					page: await as.request<Record<string, unknown>>('thread/turns/list', { threadId: this.#o.threadId, limit: INITIAL_TURNS, itemsView: 'full' }, { timeoutMs: 30_000 }),
				}
				: await as.request<Record<string, unknown>>('thread/resume', { threadId: this.#o.threadId, excludeTurns: true, initialTurnsPage: { limit: INITIAL_TURNS, itemsView: 'full' } }, { timeoutMs: 30_000 });
			if (this.#closed || epoch !== this.#epoch) return;
			const first = !this.#loaded;
			const folds = [() => this.thread.snapshot(epoch, gen, snap), ...queued.splice(0)].map((f) => this.#fold(f));
			// Loaded before it is said: who hears it (the prompt queue) asks at once whether the thread is at rest.
			snapshotIn = true;
			this.#loaded = true;
			this.#say({ changed: folds.flatMap((c) => c.changed), removed: folds.flatMap((c) => c.removed) }, first);
			this.#attempt = 0;
			if (this.#problem) {
				this.#problem = null;
				this.#o.changed({ type: 'facts' });
			}
		} catch (e) {
			this.#let(as);
			if (this.#as === as) this.#as = null;
			this.#lost(epoch, `${borrowed ? 'thread/read' : 'thread/resume'} feilet: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/** Lets go of a server: closes our own, only unhooks from a lent one. */
	#let(as: AppServer): void {
		if (this.#o.borrowed) this.#unhook();
		else as.close();
	}

	#unhook(): void {
		for (const off of this.#offs.splice(0)) off();
	}

	/** A message that cannot be folded changes nothing, and is counted. */
	#fold(fold: () => ThreadChange): ThreadChange {
		try {
			return fold();
		} catch (e) {
			this.#o.log?.('warn', `codex ${this.#o.threadId}: a message was not read: ${e instanceof Error ? e.message : String(e)}`);
			return { changed: [], removed: [] };
		}
	}

	#say(r: ThreadChange, replaced = false): void {
		if (replaced) this.#o.changed({ type: 'replaced' });
		else if (r.changed.length || r.removed.length) this.#o.changed({ type: 'turns', ...r });
		else this.#o.changed({ type: 'facts' });
	}

	#lost(epoch: number, why: string): void {
		if (this.#closed || epoch !== this.#epoch) return;
		this.#problem = why;
		this.#o.log?.('warn', `codex ${this.#o.threadId}: ${why}`);
		this.#o.changed({ type: 'facts' });
		const wait = RECONNECT_MS[Math.min(this.#attempt++, RECONNECT_MS.length - 1)]!;
		this.#retry?.();
		this.#retry = this.#o.clock.after(wait, () => {
			this.#retry = null;
			void this.#connect();
		});
	}

	/** Older turns, a page from where the held ones begin. */
	async loadEarlier(limit = 20): Promise<void> {
		const as = this.#as;
		const cursor = this.thread.moreBefore;
		if (!as || !cursor || this.#loadingEarlier) return;
		this.#loadingEarlier = true;
		try {
			const page = await as.request<Record<string, unknown>>('thread/turns/list', { threadId: this.#o.threadId, cursor, limit, itemsView: 'full' });
			this.#say(this.#fold(() => this.thread.earlier(page)));
		} finally {
			this.#loadingEarlier = false;
		}
	}

	/** A request to the thread's server on the current link. */
	request<T>(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
		if (!this.#as) return Promise.reject(new Error('The App Server is not connected'));
		return this.#as.request<T>(method, { threadId: this.#o.threadId, ...params }, { timeoutMs });
	}

	/** Answers a server request on the epoch it came on; false when that link is gone or the answer did not go out. */
	reply(r: CodexRequest, result: unknown): boolean {
		if (!this.#as || r.epoch !== this.#epoch || this.#as.ended) return false;
		return this.#as.reply(r.rpcId, result);
	}

	close(): void {
		this.#closed = true;
		this.#retry?.();
		if (this.#as) this.#let(this.#as);
		this.#unhook();
		this.#as = null;
	}
}
