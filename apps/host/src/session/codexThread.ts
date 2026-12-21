// One managed Codex thread as the host holds it (plan samling, step 1.5): its turns are the plugin's,
// folded by the plugin's thread reducer from the plugin's parsed wire; around them, what is the host's own
// and no part of a turn: the server requests the thread waits on (approvals), which prompts of ours have
// landed, whether the server has older turns, and the session's facts (title, model, settings, context,
// limits), read off the raw messages. Pure: the connection is thread.ts.
//
// - A message carries its connection (`epoch`). A snapshot makes its epoch the current one; anything from
//   an older one changes nothing, and requests of an older connection are dropped at a new snapshot (the
//   server delivers what is still pending again, U70).
// - A call a request is open on is `pending` in the draft until the request resolves.
import type { ConversationState, DraftTurn, Facts } from '@gjetr/conversation';
import { codex, codexWire, type codex as CodexTypes } from '@gjetr/plugin/turns';
import { Drafts } from './fromPlugin.ts';

const { eventThreadId, parseNotification, parseThread, parseTurnsPageResult } = codexWire;
type WireTurn = codexWire.WireTurn;
type WireItem = codexWire.WireItem;

type Json = Record<string, unknown>;
type ThreadState = ReturnType<typeof CodexTypes.emptyThread>;
const isRec = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** A server request the thread waits on. `key` is `<gen>:<rpc id>`. */
export interface CodexRequest {
	key: string;
	rpcId: string | number;
	method: string;
	params: Json;
	epoch: number;
	gen: number;
	turnId?: string;
	itemId?: string;
}

export interface ThreadChange {
	changed: readonly string[];
	removed: readonly string[];
}

const NONE: ThreadChange = { changed: [], removed: [] };
const TERMINAL = new Set(['done', 'failed', 'declined', 'interrupted']);

/** Notifications that say nothing a session view shows; any other the plugin's parser does not read is counted. */
const QUIET = new Set([
	'thread/started', 'thread/status/changed', 'thread/readState/changed', 'thread/goal/cleared', 'remoteControl/status/changed',
	'warning', 'deprecationNotice', 'skills/changed', 'account/rateLimits/updated', 'item/reasoning/summaryTextDelta',
	'thread/tokenUsage/updated', 'thread/settings/updated', 'thread/name/updated', 'serverRequest/resolved',
]);

export class CodexThread {
	/** The plugin's thread state: the turns. */
	readonly thread: ThreadState = codex.emptyThread();
	readonly facts: Facts = {};
	readonly requests = new Map<string, CodexRequest>();
	/** clientIds of user messages seen, and the turn each is in: a row with our id has landed (U71). */
	readonly landed = new Map<string, string>();
	/** Older turns exist on the server (a page said nextCursor). */
	moreBefore: string | null = null;
	threadId: string | null = null;
	epoch = 0;
	gen = 0;
	/** Notifications nothing reads, by method (U29). */
	#raw: Record<string, number> = {};
	/** How many images each user message came with, by item id: the plugin's turn has a prompt's words only. */
	#images = new Map<string, number>();
	#drafts = new Drafts('codex', (t) => this.#overlay(t));

	/** The draft the projection and the view read. */
	get state(): ConversationState {
		const s = this.#drafts.sync(this.thread);
		s.raw = { ...this.thread.raw, ...this.#raw };
		s.facts = this.facts;
		return s;
	}

	/** How many images the prompt of turn `turnId` came with (the plugin's turn has its words only). */
	promptImages(turnId: string): number | undefined {
		return this.#images.get(this.thread.prompts.get(turnId) ?? '');
	}

	#overlay(t: DraftTurn): void {
		// A prompt of images alone is a prompt, as Claude's is.
		const images = this.#images.get(this.thread.prompts.get(t.id) ?? '');
		if (images) t.prompt = { ...(t.prompt ?? { text: '' }), images };
		for (const r of this.requests.values()) {
			if (r.turnId !== t.id || !r.itemId) continue;
			const e = t.byId.get(r.itemId);
			if (e && e.t === 'call' && !TERMINAL.has(e.call.status)) e.call.status = 'pending';
		}
	}

	/** Counts the images of the user messages among `items`, before the plugin folds them to their words. */
	#seen(items: readonly WireItem[]): void {
		for (const item of items) {
			if (item.type !== 'userMessage') continue;
			const images = item.content.filter((input) => input.type === 'image' || input.type === 'localImage').length;
			if (images) this.#images.set(item.id, images);
		}
	}

	#folded(r: ReturnType<typeof codex.reduceSnapshot>): ThreadChange {
		for (const m of r.messages) if (m.clientId) this.landed.set(m.clientId, m.turnId);
		this.#drafts.touch(r.changedTurnIds);
		return { changed: r.changedTurnIds, removed: r.removedTurnIds };
	}

	/** A message of this connection may be folded: not from an older connection or generation. */
	#current(epoch: number, gen: number): boolean {
		return gen >= this.gen && (epoch === this.epoch || this.epoch === 0);
	}

	/**
	 * The thread as a connection first reads it: a `thread/resume` answer (the thread, its settings and
	 * `initialTurnsPage`), or `thread/read` with a `thread/turns/list` page beside it as `page`.
	 */
	snapshot(epoch: number, gen: number, result: unknown): ThreadChange {
		if (gen < this.gen || epoch < this.epoch) return NONE;
		const m = isRec(result) ? result : {};
		this.gen = gen;
		if (epoch > this.epoch) for (const [k, r] of this.requests) if (r.epoch < epoch) this.requests.delete(k);
		this.epoch = epoch;
		const turns = this.#threadFacts(m);
		this.#settings(m);
		const raw = isRec(m.initialTurnsPage) ? m.initialTurnsPage : isRec(m.page) ? m.page : null;
		if (raw) {
			const page = parseTurnsPageResult(raw);
			this.moreBefore = page.nextCursor;
			const paged = new Set(page.turns.map((t) => t.id));
			turns.splice(0, turns.length, ...turns.filter((t) => !paged.has(t.id)), ...[...page.turns].reverse());
		}
		// Every turn may have changed place or lost a pending request.
		this.#drafts.touch();
		for (const t of turns) this.#seen(t.items);
		return this.#folded(codex.reduceSnapshot(this.thread, epoch, turns));
	}

	/** Older turns: a `thread/turns/list` page from the cursor, or a `thread/read` answer with its turns. */
	earlier(result: unknown): ThreadChange {
		const m = isRec(result) ? result : {};
		let turns: WireTurn[];
		if (isRec(m.thread)) turns = this.#threadFacts(m);
		else {
			const page = parseTurnsPageResult(m);
			this.moreBefore = page.nextCursor;
			turns = [...page.turns].reverse();
		}
		for (const t of turns) this.#seen(t.items);
		return this.#folded(codex.reduceEarlier(this.thread, turns));
	}

	/** What an answer's `thread` says of the session; its turns, oldest first. */
	#threadFacts(m: Json): WireTurn[] {
		const t = isRec(m.thread) ? m.thread : null;
		if (!t) return [];
		if (str(t.id)) this.threadId = str(t.id);
		if (str(t.name)) this.facts.title = str(t.name);
		if (str(t.cwd)) this.facts.cwd = str(t.cwd);
		if (str(t.cliVersion)) this.facts.version = str(t.cliVersion);
		if (isRec(t.gitInfo) && str(t.gitInfo.branch)) this.facts.branch = str(t.gitInfo.branch);
		if (str(t.model)) this.facts.model = { value: str(t.model), asOf: 'live' };
		if (str(t.reasoningEffort)) this.facts.effort = { value: str(t.reasoningEffort), asOf: 'live' };
		return [...(parseThread(t)?.turns ?? [])];
	}

	#settings(m: Json): void {
		const f = this.facts;
		if (str(m.model)) f.model = { value: str(m.model), asOf: 'live' };
		if (typeof m.reasoningEffort === 'string' || m.reasoningEffort === null) {
			if (m.reasoningEffort) f.effort = { value: str(m.reasoningEffort), asOf: 'live' };
			else delete f.effort;
		}
		if (typeof m.effort === 'string') f.effort = { value: m.effort, asOf: 'live' };
		const sandbox = isRec(m.sandbox) ? str(m.sandbox.type) : isRec(m.sandboxPolicy) ? str(m.sandboxPolicy.type) : '';
		if (str(m.approvalPolicy) || sandbox || str(m.approvalsReviewer)) {
			f.codexMode = {
				...(f.codexMode ?? {}),
				...(str(m.approvalPolicy) ? { approvalPolicy: str(m.approvalPolicy) } : {}),
				...(sandbox ? { sandbox } : {}),
				...(str(m.approvalsReviewer) ? { reviewer: str(m.approvalsReviewer) } : {}),
			};
		}
		if (str(m.cwd)) f.cwd = str(m.cwd);
	}

	notification(epoch: number, gen: number, method: string, params: unknown): ThreadChange {
		if (!this.#current(epoch, gen)) return NONE;
		const p = isRec(params) ? params : {};
		if (this.threadId && str(p.threadId) && str(p.threadId) !== this.threadId) return NONE;
		switch (method) {
			case 'serverRequest/resolved':
				return this.#resolved(gen, p);
			case 'thread/tokenUsage/updated': {
				const u = isRec(p.tokenUsage) ? p.tokenUsage : {};
				const last = isRec(u.last) ? num(u.last.totalTokens) : undefined;
				const window = num(u.modelContextWindow);
				if (last !== undefined) this.facts.context = { used: last, ...(window ? { window, windowSource: 'agent' as const } : {}) };
				return NONE;
			}
			case 'thread/settings/updated':
				if (isRec(p.threadSettings)) this.#settings(p.threadSettings);
				return NONE;
			case 'thread/name/updated':
				if (str(p.threadName)) this.facts.title = str(p.threadName);
				return NONE;
			case 'account/rateLimits/updated': {
				const r = isRec(p.rateLimits) ? p.rateLimits : p;
				const limits: Array<{ name: string; usedPercent: number }> = [];
				for (const [name, v] of Object.entries(r)) if (isRec(v) && num(v.usedPercent) !== undefined) limits.push({ name, usedPercent: num(v.usedPercent)! });
				if (limits.length) this.facts.limits = limits;
				return NONE;
			}
		}
		const ev = parseNotification(method, params);
		if (!ev) {
			if (!QUIET.has(method)) this.#raw[method || '(no method)'] = (this.#raw[method || '(no method)'] ?? 0) + 1;
			return NONE;
		}
		if (ev.type !== 'threadStarted' && this.threadId && eventThreadId(ev) !== this.threadId) return NONE;
		// Before any snapshot (a recording that opens on events) the events' own connection is the current one.
		if (this.thread.epoch !== epoch && this.epoch === 0) this.thread.epoch = epoch;
		if (ev.type === 'itemStarted' || ev.type === 'itemCompleted') this.#seen([ev.item]);
		else if (ev.type === 'turnStarted' || ev.type === 'turnCompleted') this.#seen(ev.turn.items);
		return this.#folded(codex.reduceEvent(this.thread, epoch, ev));
	}

	/** A server request arrived: the thread waits on it until it is answered or resolved. */
	request(epoch: number, gen: number, req: { id: string | number; method: string; params: unknown }): ThreadChange {
		if (!this.#current(epoch, gen)) return NONE;
		const p = isRec(req.params) ? req.params : {};
		if (this.threadId && str(p.threadId) && str(p.threadId) !== this.threadId) return NONE;
		const key = `${gen}:${req.id}`;
		const r: CodexRequest = { key, rpcId: req.id, method: req.method, params: p, epoch, gen, ...(str(p.turnId) ? { turnId: str(p.turnId) } : {}), ...(str(p.itemId) ? { itemId: str(p.itemId) } : {}) };
		this.requests.set(key, r);
		return this.#touched(r);
	}

	#resolved(gen: number, p: Json): ThreadChange {
		const key = `${gen}:${String(p.requestId)}`;
		const r = this.requests.get(key);
		if (!r) return NONE;
		this.requests.delete(key);
		return this.#touched(r);
	}

	#touched(r: CodexRequest): ThreadChange {
		if (!r.turnId || !r.itemId) return NONE;
		this.#drafts.touch([r.turnId]);
		return { changed: [r.turnId], removed: [] };
	}

	/** The request the thread waits on now: the oldest of the newest connection. */
	pending(): CodexRequest | null {
		for (const r of this.requests.values()) if (r.epoch === this.epoch && r.gen === this.gen) return r;
		return null;
	}
}
