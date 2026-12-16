// A fake `codex app-server` (core). One implementation, used in-memory by unit tests and as a
// stdio process (bin/fake-codex.mjs) by the sim tests. Wire shapes follow the recordings in
// fixtures/codex-0.174. Design from seira server/testing/fake-codex-app-server.ts (Apache-2.0)
// and hangar test_support.rs (MIT): modes for the open failures, a recorded call log, push helpers.
import type { Clock } from '@gjetr-live/protocol';
import type { ChannelEnd, MessageChannel } from '../appserver/index.ts';

export type FakeCodexMode = 'answer' | 'silent' | 'error' | 'not-logged-in';

export interface FakeCodexOptions {
	mode?: FakeCodexMode;
	/** SDP returned in thread/realtime/sdp. */
	answerSdp?: string;
	/** Reply text for a turn on a non-voice thread (the CoS). Default: "Answer: <input>". */
	turnReply?: (input: string) => string;
	/** After realtime starts: speak a user line and hand it off after this many ms. */
	script?: { utterance: string; delayMs: number };
	clock?: Clock;
	/** Delay before a turn on a non-voice thread answers. */
	turnDelayMs?: number;
	/**
	 * The answer of `account/rateLimits/read` (shape of codex 0.177: `rateLimits`, `rateLimitsByLimitId`,
	 * `ordinaryUsageAllowed`, `accountId`), or an error to answer with. Default: a 1 % primary window.
	 */
	rateLimits?: Json | { error: { code: number; message: string } };
}

type Json = Record<string, any>;

export class FakeCodexCore {
	readonly received: Json[] = [];
	/** The `projects` table of the fake's config (trust levels). */
	readonly projects: Record<string, Json> = {};
	readonly opts: FakeCodexOptions;
	#emit: (obj: Json) => void;
	#seq = 0;
	#threads = new Map<string, { realtime: boolean; ephemeral: boolean; turn: string | null; history?: Json[]; input?: string }>();
	#realtimeThread: string | null = null;

	constructor(opts: FakeCodexOptions, emit: (obj: Json) => void) {
		this.opts = opts;
		this.#emit = emit;
	}

	#id(prefix: string): string {
		return `${prefix}-${++this.#seq}`;
	}
	#notify(method: string, params: Json): void {
		this.#emit({ method, params });
	}
	#later(ms: number, fn: () => void): void {
		if (this.opts.clock) this.opts.clock.after(ms, fn);
		else void Promise.resolve().then(fn);
	}

	/** Requests the client made, by method. */
	calls(method: string): Json[] {
		return this.received.filter((m) => m.method === method);
	}

	receive(msg: Json): void {
		this.received.push(msg);
		if (msg.method === undefined) return; // a response to a server request
		const reply = (result: unknown): void => { if (msg.id !== undefined) this.#emit({ id: msg.id, result }); };
		const fail = (code: number, message: string): void => { if (msg.id !== undefined) this.#emit({ id: msg.id, error: { code, message } }); };
		const p: Json = msg.params ?? {};
		switch (msg.method) {
			case 'initialize':
				return reply({ userAgent: 'fake-codex/0.174.0', codexHome: '/tmp/fake-codex' });
			case 'initialized':
				return;
			case 'account/read':
				return reply(this.opts.mode === 'not-logged-in'
					? { account: null, requiresOpenaiAuth: true }
					: { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true });
			case 'account/rateLimits/read': {
				const r = this.opts.rateLimits;
				if (r && 'error' in r) return fail(r.error.code, r.error.message);
				return reply(r ?? { rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300 } } });
			}
			case 'mcpServerStatus/list':
				return reply({ data: [] });
			case 'config/read':
				return reply({ config: { mcp_servers: { 'example-server': { command: 'example' } }, ...(Object.keys(this.projects).length ? { projects: this.projects } : {}) } });
			// Only what `cos init` writes: an upsert of the projects table.
			case 'config/value/write':
				if (p.keyPath !== 'projects' || p.mergeStrategy !== 'upsert') return fail(-32602, 'fake codex: only an upsert of projects');
				Object.assign(this.projects, p.value);
				return reply({ status: 'ok', version: 'sha256:fake', filePath: '/tmp/fake-codex/config.toml' });
			case 'thread/start': {
				const id = this.#id('thread');
				this.#threads.set(id, { realtime: false, ephemeral: !!p.ephemeral, turn: null });
				reply({ thread: { id, ephemeral: !!p.ephemeral }, model: 'gpt-fake' });
				return this.#notify('thread/started', { thread: { id } });
			}
			case 'thread/resume': {
				if (!this.#threads.has(p.threadId)) this.#threads.set(p.threadId, { realtime: false, ephemeral: false, turn: null });
				return reply({ thread: { id: p.threadId }, model: 'gpt-fake' });
			}
			// Read-only (as 0.174 measured 13 Dec): neither loads the thread. Turns newest first.
			case 'thread/read': {
				const t = this.#threads.get(p.threadId);
				if (!t) return fail(-32602, 'thread not found');
				return reply({ thread: { id: p.threadId, model: 'gpt-fake', reasoningEffort: 'medium', cwd: '/tmp/cos', status: { type: 'notLoaded' }, turns: [] } });
			}
			case 'thread/turns/list': {
				const t = this.#threads.get(p.threadId);
				if (!t) return fail(-32602, 'thread not found');
				const all = [...(t.history ?? [])].reverse();
				return reply({ data: all.slice(0, p.limit ?? 20), nextCursor: null, backwardsCursor: null });
			}
			case 'thread/realtime/start': {
				const t = this.#threads.get(p.threadId);
				if (!t) return fail(-32602, 'thread not found');
				reply({});
				if (this.opts.mode === 'not-logged-in') {
					this.#notify('thread/realtime/error', { threadId: p.threadId, message: 'ChatGPT login required' });
					return this.#notify('thread/realtime/closed', { threadId: p.threadId, reason: 'error' });
				}
				if (this.opts.mode === 'error') {
					this.#notify('thread/realtime/error', { threadId: p.threadId, message: 'fake realtime error' });
					return this.#notify('thread/realtime/closed', { threadId: p.threadId, reason: 'error' });
				}
				if (this.opts.mode === 'silent') return;
				t.realtime = true;
				this.#realtimeThread = p.threadId;
				const sessionId = this.#id('rt');
				this.#later(1, () => {
					this.#notify('thread/realtime/sdp', { threadId: p.threadId, sdp: this.opts.answerSdp ?? 'v=0 fake-answer' });
					this.#notify('thread/realtime/started', { threadId: p.threadId, realtimeSessionId: sessionId, version: 'v3' });
					if (this.opts.script) {
						const s = this.opts.script;
						this.#later(s.delayMs, () => {
							this.pushUser(s.utterance);
							this.pushHandoff(this.#id('handoff'), s.utterance);
						});
					}
				});
				return;
			}
			case 'thread/realtime/appendSpeech':
				reply({});
				return this.#later(1, () => this.pushAssistant(String(p.text ?? '')));
			case 'thread/realtime/appendText':
				return reply({});
			case 'thread/realtime/stop': {
				reply({});
				const t = this.#threads.get(p.threadId);
				if (t?.realtime) {
					t.realtime = false;
					if (this.#realtimeThread === p.threadId) this.#realtimeThread = null;
					this.#later(1, () => this.#notify('thread/realtime/closed', { threadId: p.threadId, reason: 'requested' }));
				}
				return;
			}
			case 'turn/start': {
				const t = this.#threads.get(p.threadId);
				if (!t) return fail(-32602, 'thread not found');
				const turnId = this.#id('turn');
				t.turn = turnId;
				reply({ turn: { id: turnId, status: 'inProgress' } });
				this.#notify('turn/started', { threadId: p.threadId, turn: { id: turnId, status: 'inProgress' } });
				const input = (p.input as Json[] | undefined)?.map((i) => i.text ?? '').join('\n') ?? '';
				t.input = input;
				const user = { type: 'userMessage', id: this.#id('item'), content: [{ type: 'text', text: input, text_elements: [] }] };
				this.#notify('item/started', { threadId: p.threadId, turnId, item: user });
				this.#notify('item/completed', { threadId: p.threadId, turnId, item: user });
				this.#later(this.opts.turnDelayMs ?? 1, () => {
					if (t.turn !== turnId) return;
					this.#completeTurn(p.threadId, turnId, (this.opts.turnReply ?? ((s) => `Answer: ${s}`))(input));
				});
				return;
			}
			case 'turn/steer': {
				const t = this.#threads.get(p.threadId);
				if (!t?.turn || t.turn !== p.expectedTurnId) return fail(-32600, 'stale-turn');
				return reply({ turnId: t.turn });
			}
			case 'turn/interrupt': {
				const t = this.#threads.get(p.threadId);
				reply({});
				if (t && t.turn === p.turnId) {
					t.turn = null;
					this.#notify('turn/completed', { threadId: p.threadId, turn: { id: p.turnId, status: 'interrupted', items: [] } });
				}
				return;
			}
			default:
				return fail(-32601, `fake codex: ${msg.method} not supported`);
		}
	}

	#completeTurn(threadId: string, turnId: string, text: string): void {
		const t = this.#threads.get(threadId);
		if (t) t.turn = null;
		const item = { type: 'agentMessage', id: this.#id('item'), text, phase: 'final_answer' };
		this.#notify('item/started', { threadId, turnId, item: { ...item, text: '' } });
		this.#notify('item/completed', { threadId, turnId, item });
		this.#notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } });
		if (t && !t.realtime) {
			const user = { type: 'userMessage', id: `${turnId}-user`, content: [{ type: 'text', text: t.input ?? '', text_elements: [] }] };
			const now = Math.floor((this.opts.clock?.now() ?? Date.now()) / 1000);
			(t.history ??= []).push({ id: turnId, items: [user, item], itemsView: 'full', status: 'completed', error: null, startedAt: now, completedAt: now, durationMs: 0 });
		}
	}

	/** The server's `account/rateLimits/updated` push, as codex sends it after a turn. */
	pushRateLimits(rateLimits: Json): void {
		this.#notify('account/rateLimits/updated', { rateLimits });
	}

	pushUser(text: string): void {
		const threadId = this.#realtimeThread;
		if (!threadId) return;
		this.#notify('thread/realtime/transcript/delta', { threadId, role: 'user', delta: text });
		this.#notify('thread/realtime/transcript/done', { threadId, role: 'user', text });
	}
	pushAssistant(text: string): void {
		const threadId = this.#realtimeThread;
		if (!threadId) return;
		this.#notify('thread/realtime/transcript/delta', { threadId, role: 'assistant', delta: text });
		this.#notify('thread/realtime/transcript/done', { threadId, role: 'assistant', text });
	}
	/** The voice asks for work: handoff_request item, then Codex starts a turn on the voice thread. */
	pushHandoff(id: string, text: string): void {
		const threadId = this.#realtimeThread;
		if (!threadId) return;
		this.#notify('thread/realtime/itemAdded', {
			threadId,
			item: { type: 'handoff_request', handoff_id: id, item_id: id, input_transcript: text, active_transcript: [{ role: 'user', text }] },
		});
		const t = this.#threads.get(threadId)!;
		const turnId = this.#id('turn');
		t.turn = turnId;
		this.#notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } });
	}
	/**
	 * A handoff on a session's own thread (the fused provider, probe §1 and §5): the handoff_request
	 * item, then Codex starts a turn with a `<realtime_delegation>` user item, or, when a turn runs,
	 * steers it with a second such item on the same turn. The turn does not end by itself.
	 */
	pushFusedHandoff(id: string, text: string): string | null {
		const threadId = this.#realtimeThread;
		if (!threadId) return null;
		this.#notify('thread/realtime/itemAdded', {
			threadId,
			item: { type: 'handoff_request', handoff_id: id, item_id: id, input_transcript: text, active_transcript: [{ role: 'user', text }] },
		});
		const t = this.#threads.get(threadId)!;
		let turnId = t.turn;
		if (!turnId) {
			turnId = this.#id('turn');
			t.turn = turnId;
			this.#notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } });
		}
		const wrapped = `<realtime_delegation>\n  <input>${text}</input>\n  <transcript_delta>user: ${text}</transcript_delta>\n</realtime_delegation>`;
		const user = { type: 'userMessage', id: this.#id('item'), content: [{ type: 'text', text: wrapped, text_elements: [] }] };
		this.#notify('item/started', { threadId, turnId, item: user });
		this.#notify('item/completed', { threadId, turnId, item: user });
		return turnId;
	}
	/** An agent message on the thread's running turn (`commentary` or `final_answer`). */
	pushAgentMessage(threadId: string, phase: 'commentary' | 'final_answer' | null, text: string): void {
		const t = this.#threads.get(threadId);
		if (!t?.turn) return;
		const item = { type: 'agentMessage', id: this.#id('item'), text, phase };
		this.#notify('item/started', { threadId, turnId: t.turn, item: { ...item, text: '' } });
		this.#notify('item/completed', { threadId, turnId: t.turn, item });
	}
	/** Ends the thread's running turn. */
	endTurn(threadId: string, status: 'completed' | 'interrupted' | 'failed' = 'completed'): void {
		const t = this.#threads.get(threadId);
		if (!t?.turn) return;
		const turnId = t.turn;
		t.turn = null;
		this.#notify('turn/completed', { threadId, turn: { id: turnId, status, items: [] } });
	}
	/** The thread's running turn. */
	turnOf(threadId: string): string | null {
		return this.#threads.get(threadId)?.turn ?? null;
	}
	/** The provider ends the realtime session on its own. */
	pushClosed(reason = 'transport_closed'): void {
		const threadId = this.#realtimeThread;
		if (!threadId) return;
		this.#realtimeThread = null;
		this.#notify('thread/realtime/closed', { threadId, reason });
	}
}

export interface FakeAppServer {
	core: FakeCodexCore;
	open(): Promise<MessageChannel>;
	/** Ends the channel as if the process died. */
	kill(): void;
}

/** In-memory fake: open() returns a channel connected to a FakeCodexCore. */
export function fakeAppServer(opts: FakeCodexOptions = {}): FakeAppServer {
	let toClient: ((t: string) => void) | null = null;
	let endClient: ((e: ChannelEnd) => void) | null = null;
	const backlog: string[] = [];
	const core = new FakeCodexCore(opts, (obj) => {
		const text = JSON.stringify(obj);
		void Promise.resolve().then(() => (toClient ? toClient(text) : backlog.push(text)));
	});
	return {
		core,
		kill: () => endClient?.({ reason: 'killed' }),
		async open() {
			return {
				send: (text) => void Promise.resolve().then(() => core.receive(JSON.parse(text))),
				onMessage(h) {
					toClient = h;
					for (const t of backlog.splice(0)) h(t);
				},
				onEnd(h) {
					endClient = h;
				},
				close() {
					endClient?.({ reason: 'closed' });
				},
			};
		},
	};
}
