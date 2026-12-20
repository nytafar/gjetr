// codexFusedProvider: the fused live provider (design 09, ADR-0001). GPT-Live runs on a Codex
// session's own thread, through that session's app-server socket, as the probe did
// (research/codex-session-voice-probe.md): v3, client-managed handoffs, no startup context, and the
// voice instructions as the first initial item.
//
// The work is Codex's: a handoff starts a turn on the thread, or steers the one that runs, and Codex
// does that itself. This provider never starts a turn for a handoff; it follows them. One turn can
// carry several handoffs: its final answer goes to the newest one, and the others end `merged` into
// it. Working notes (`phase: commentary`) are progress, the final (`phase: final_answer`) is the
// result the engine speaks with appendSpeech. A request typed on the line is the user writing in
// the session: it starts a turn, or steers the running one.
//
// Parking is the engine's: it closes the voice session (thread/realtime/stop) and opens a new one
// on the same thread. The work and its connection live on; a final that comes while parked is
// delivered like any other, and the engine speaks it once the voice is back.
import type { Clock } from '@gjetr/protocol';
import { MAX_SDP_BYTES } from '@gjetr/protocol';
import {
	VoiceOpenError,
	type DelegationEvent,
	type DelegationRequest,
	type LiveProvider,
	type Readout,
	type VoiceCapabilities,
	type VoiceEvent,
	type VoiceOpenRequest,
	type VoiceSession,
} from '@gjetr/engine';
import { RpcCallError, type AppServer } from '../appserver/index.ts';
import { decodeRealtime } from '../realtime/dialect.ts';
import { CODEX_MEDIA_PLAN, classifyError } from '../realtime/index.ts';

/** The Codex session a fused line talks to. */
export interface FusedSession {
	/** The app-server's Unix socket: a new one means a new connection. */
	sock: string;
	threadId: string;
	/** The voice instructions for this session (a harness folder's voice.md, rendered); null: the engine's. */
	instructions?: string | null;
}

export interface CodexFusedOptions {
	id?: string;
	/**
	 * Where the session is now. Asked at each call and each request; it may start the session.
	 * `broken`: a socket that did not answer, so the session can be brought back.
	 */
	session: (broken?: string) => Promise<FusedSession>;
	/** Connects to a socket (initialize done). */
	connect: (sock: string) => Promise<AppServer>;
	clock: Clock;
	/** How long to wait for the SDP answer. */
	answerTimeoutMs?: number;
	/** How long a handoff may wait for Codex to put it on a turn. */
	turnTimeoutMs?: number;
	log?: (level: 'info' | 'warn', msg: string) => void;
	trace?: boolean;
	/** How the engine reads results aloud on this provider's calls (a profile's); absent: the engine's own rules. */
	readout?: Readout;
	/** Longest text one appendSpeech carries; default 3200. */
	maxSayChars?: number;
	/** `includeStartupContext` on thread/realtime/start; default false, as Codex's own client sends. */
	includeStartupContext?: boolean;
	/** false: no voice instructions are sent, and the voice runs on Codex's built-in prompt. Default true. */
	voiceInstructions?: boolean;
}

export interface CodexFusedProvider extends LiveProvider {
	/** Drops the connection. Work in Codex goes on. */
	close(): void;
}

/** The request inside a `<realtime_delegation>` user item, or null when the item is not one. */
export function delegationInput(text: string): string | null {
	if (!text.includes('<realtime_delegation>')) return null;
	const m = /<input>([\s\S]*?)<\/input>/.exec(text);
	return (m?.[1] ?? '').trim();
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

function userText(item: Record<string, unknown>): string {
	const content = Array.isArray(item.content) ? (item.content as Array<Record<string, unknown>>) : [];
	return content.map((c) => (typeof c.text === 'string' ? c.text : '')).join('\n');
}

/** A delegation's event stream. */
class Stream implements AsyncIterable<DelegationEvent> {
	#buf: DelegationEvent[] = [];
	#wait: (() => void) | null = null;
	ended = false;
	push(e: DelegationEvent): void {
		if (this.ended) return;
		this.#buf.push(e);
		if (e.type === 'failed' || e.type === 'merged' || (e.type === 'result' && e.final)) this.ended = true;
		this.#wait?.();
	}
	async *[Symbol.asyncIterator](): AsyncIterator<DelegationEvent> {
		for (;;) {
			const e = this.#buf.shift();
			if (e) {
				yield e;
				if (e.type === 'failed' || e.type === 'merged' || (e.type === 'result' && e.final)) return;
				continue;
			}
			await new Promise<void>((r) => (this.#wait = r));
			this.#wait = null;
		}
	}
}

interface Turn {
	id: string;
	/** Requests on this turn, oldest first (handoffs and typed ones). */
	requests: string[];
	final?: string;
	/** An agent message without a phase (older Codex): the answer if no final comes. */
	last?: string;
	ended: boolean;
}

interface Link {
	sock: string;
	threadId: string;
	as: AppServer;
	offs: Array<() => void>;
}

export function codexFusedProvider(opts: CodexFusedOptions): CodexFusedProvider {
	const caps: VoiceCapabilities = { mediaPlan: CODEX_MEDIA_PLAN, seed: null, maxSayChars: opts.maxSayChars ?? 3200, ...(opts.readout ? { readout: opts.readout } : {}) };
	const log = opts.log ?? (() => {});
	const turnTimeoutMs = opts.turnTimeoutMs ?? 120_000;

	let link: Link | null = null;
	let linking: Promise<Link> | null = null;
	let opening = false;
	/** Handoffs the voice made that no turn has taken yet, oldest first. */
	let unplaced: Array<{ id: string; text: string }> = [];
	const turns = new Map<string, Turn>();
	const turnOf = new Map<string, string>();
	const streams = new Map<string, Stream>();
	const seenItems = new Set<string>();
	let active: string | null = null;
	/** Pushes to a request's stream; a stream that ended is let go. */
	const send = (id: string, e: DelegationEvent) => {
		const st = streams.get(id);
		if (!st) return;
		st.push(e);
		if (st.ended) streams.delete(id);
	};
	/** Voice-session listeners on the link (one at a time). */
	let voiceListener: ((method: string, params: any) => void) | null = null;

	function forget(): void {
		// Bounded memory: keep the latest 200 turns.
		while (turns.size > 200) {
			const oldest = turns.keys().next().value as string;
			const t = turns.get(oldest)!;
			for (const r of t.requests) turnOf.delete(r);
			turns.delete(oldest);
		}
		if (seenItems.size > 2000) seenItems.clear();
	}

	function turn(id: string): Turn {
		let t = turns.get(id);
		if (!t) {
			t = { id, requests: [], ended: false };
			turns.set(id, t);
			forget();
		}
		return t;
	}

	function place(requestId: string, t: Turn): void {
		if (turnOf.has(requestId)) return;
		turnOf.set(requestId, t.id);
		t.requests.push(requestId);
		if (t.final !== undefined) settle(t);
	}

	/** The final answer goes to the newest request someone listens to; the older ones fold into it. */
	function settle(t: Turn): void {
		const answer = t.final ?? t.last;
		const listening = t.requests.filter((r) => streams.has(r));
		if (answer === undefined) {
			if (!t.ended) return;
			for (const r of listening) send(r, { type: 'failed', message: 'the Codex turn ended without an answer' });
			return;
		}
		const newest = listening.at(-1);
		for (const r of listening) send(r, r === newest ? { type: 'result', text: answer, status: 'ok', final: true } : { type: 'merged', into: newest! });
	}

	function onThread(method: string, params: any): void {
		switch (method) {
			case 'thread/realtime/itemAdded': {
				const it = params.item;
				if (it?.type !== 'handoff_request') return;
				const id = String(it.handoff_id ?? it.item_id ?? '');
				const text = String(it.input_transcript ?? '').trim();
				if (id && !turnOf.has(id)) unplaced.push({ id, text });
				return;
			}
			case 'turn/started': {
				const id = params.turn?.id;
				if (typeof id === 'string') {
					turn(id);
					active = id;
				}
				return;
			}
			case 'item/started':
			case 'item/completed': {
				const item = params.item as Record<string, unknown> | undefined;
				const turnId = typeof params.turnId === 'string' ? params.turnId : active;
				if (!item || !turnId) return;
				const t = turn(turnId);
				if (item.type === 'userMessage') {
					const key = `${turnId}:${String(item.id ?? '')}`;
					if (seenItems.has(key)) return;
					seenItems.add(key);
					const input = delegationInput(userText(item));
					if (input === null || unplaced.length === 0) return;
					// The handoff with the same words, else the oldest one waiting.
					const i = Math.max(0, unplaced.findIndex((h) => norm(h.text) === norm(input)));
					const [h] = unplaced.splice(i, 1);
					place(h!.id, t);
					return;
				}
				if (item.type === 'agentMessage' && method === 'item/completed') {
					const text = typeof item.text === 'string' ? item.text.trim() : '';
					if (!text) return;
					if (item.phase === 'commentary') {
						const newest = t.requests.filter((r) => streams.has(r)).at(-1);
						if (newest) send(newest, { type: 'progress', text });
						return;
					}
					if (item.phase === 'final_answer') {
						if (t.final !== undefined) return;
						// A handoff still waiting when an answer comes was put on this turn.
						for (const h of unplaced.splice(0)) place(h.id, t);
						t.final = text;
						settle(t);
						return;
					}
					t.last = text;
				}
				return;
			}
			case 'turn/completed': {
				const id = params.turn?.id;
				if (typeof id !== 'string') return;
				const t = turn(id);
				t.ended = true;
				if (active === id) active = null;
				if (t.final === undefined) {
					if (t.last === undefined) {
						const status = String(params.turn?.status ?? '');
						const why = status === 'interrupted' ? 'the Codex turn was interrupted' : `the Codex turn ended (${status || 'no answer'})`;
						for (const r of t.requests) send(r, { type: 'failed', message: why });
						return;
					}
					settle(t);
				}
				return;
			}
		}
	}

	async function connect(): Promise<Link> {
		let s = await opts.session();
		if (link && !link.as.ended && link.sock === s.sock && link.threadId === s.threadId) return link;
		if (linking) return linking;
		linking = (async () => {
			drop('the Codex session moved');
			let as: AppServer;
			try {
				as = await opts.connect(s.sock);
			} catch (e) {
				log('warn', `the Codex session at ${s.sock} does not answer: ${String(e)}`);
				s = await opts.session(s.sock);
				as = await opts.connect(s.sock);
			}
			const l: Link = { sock: s.sock, threadId: s.threadId, as, offs: [] };
			l.offs.push(as.on('*', (params, method) => {
				if (!params || params.threadId !== l.threadId) return;
				if (opts.trace && !method.endsWith('/delta')) log('info', `fused ${method} ${JSON.stringify(params).slice(0, 400)}`);
				onThread(method, params);
				voiceListener?.(method, params);
			}));
			as.onEnd((end) => {
				if (link === l) drop(`the Codex session's app-server ended (${end.reason})`);
			});
			link = l;
			return l;
		})();
		try {
			return await linking;
		} finally {
			linking = null;
		}
	}

	function drop(why: string): void {
		const l = link;
		link = null;
		if (!l) return;
		for (const off of l.offs) off();
		l.as.close();
		for (const id of [...streams.keys()]) send(id, { type: 'failed', message: why });
		unplaced = [];
		active = null;
		voiceListener?.('thread/realtime/closed', { threadId: l.threadId, reason: 'transport_closed' });
	}

	async function open(req: VoiceOpenRequest, signal: AbortSignal): Promise<VoiceSession> {
		if (opening) throw new VoiceOpenError('busy', 'another voice session is opening');
		if (req.media.sdp.length > MAX_SDP_BYTES) throw new VoiceOpenError('bad-media', 'offer SDP too large');
		opening = true;
		try {
			let s: FusedSession;
			let l: Link;
			try {
				s = await opts.session();
				l = await connect();
			} catch (e) {
				throw new VoiceOpenError('provider-unavailable', e instanceof Error ? e.message : String(e));
			}
			const { as, threadId: tid } = l;
			const decoder = decodeRealtime(tid);
			const events: VoiceEvent[] = [];
			let deliver: ((e: VoiceEvent) => void) | null = null;
			const emit = (e: VoiceEvent) => (deliver ? deliver(e) : events.push(e));
			let answer: ((sdp: string) => void) | null = null;
			let failOpen: ((e: VoiceOpenError) => void) | null = null;
			let lastError: string | null = null;
			let closedSeen = false;
			const closedWaiters: Array<() => void> = [];
			const mine = (method: string, params: any) => {
				if (method === 'thread/realtime/sdp') return answer?.(String(params.sdp ?? ''));
				if (method === 'thread/realtime/error') {
					lastError = String(params.message ?? 'realtime error');
					failOpen?.(new VoiceOpenError(classifyError(lastError), lastError));
					return;
				}
				if (method === 'thread/realtime/closed') {
					if (closedSeen) return;
					closedSeen = true;
					for (const w of closedWaiters.splice(0)) w();
					failOpen?.(new VoiceOpenError(classifyError(lastError ?? String(params.reason ?? '')), lastError ?? `closed: ${String(params.reason)}`));
					if (voiceListener === mine) voiceListener = null;
				}
				for (const e of decoder(method, params, lastError)) emit(e);
			};
			voiceListener = mine;
			const instructions = opts.voiceInstructions === false ? null : s.instructions ?? req.instructions;
			const params = {
				threadId: tid,
				version: 'v3',
				outputModality: 'audio',
				transport: { type: 'webrtc', sdp: req.media.sdp },
				clientManagedHandoffs: true,
				includeStartupContext: opts.includeStartupContext ?? false,
				...(instructions ? { initialItems: [{ role: 'developer', text: instructions }] } : {}),
			};
			if (opts.trace) log('info', `fused start ${tid} instructions ${JSON.stringify(instructions ?? null).slice(0, 400)}`);
			let sdp: string;
			try {
				sdp = await new Promise<string>((resolve, reject) => {
					const cancel = opts.clock.after(opts.answerTimeoutMs ?? 20_000, () => fail(new VoiceOpenError('no-answer', 'no SDP answer in time')));
					const onAbort = () => fail(new VoiceOpenError('no-answer', 'aborted'));
					const done = () => {
						cancel();
						signal.removeEventListener('abort', onAbort);
					};
					function fail(e: VoiceOpenError) {
						done();
						reject(e);
					}
					answer = (x) => { done(); resolve(x); };
					failOpen = fail;
					signal.addEventListener('abort', onAbort, { once: true });
					as.request('thread/realtime/start', params, { timeoutMs: 30_000 }).catch((e: unknown) => {
						const msg = e instanceof RpcCallError ? e.message : String(e);
						fail(new VoiceOpenError(classifyError(msg), msg));
					});
				});
			} catch (e) {
				if (voiceListener === mine) voiceListener = null;
				if (!closedSeen) as.request('thread/realtime/stop', { threadId: tid }, { timeoutMs: 5000 }).catch(() => {});
				throw e;
			}
			answer = null;
			failOpen = null;
			let closing: Promise<void> | null = null;
			return {
				media: { kind: 'webrtc', sdp },
				providerSessionId: tid,
				onEvent(h) {
					deliver = h;
					for (const e of events.splice(0)) h(e);
				},
				async say(text) {
					// appendSpeech answers OK with no call running too (probe §3): only the engine's queue calls this, on a live call.
					const at = opts.clock.now();
					await as.request('thread/realtime/appendSpeech', { threadId: tid, text }, { timeoutMs: 10_000 });
					// Lengths and times only: the acknowledgement means Codex queued the text, not that it was voiced.
					if (opts.trace) log('info', `fused appendSpeech ${tid}: ${text.length} chars acknowledged in ${opts.clock.now() - at} ms`);
				},
				close() {
					if (closing) return closing;
					closing = (async () => {
						if (!closedSeen && !as.ended) {
							await as.request('thread/realtime/stop', { threadId: tid }, { timeoutMs: 5000 }).catch(() => {});
							if (!closedSeen) await new Promise<void>((r) => { closedWaiters.push(r); opts.clock.after(5000, r); });
						}
						if (voiceListener === mine) voiceListener = null;
					})();
					return closing;
				},
			};
		} finally {
			opening = false;
		}
	}

	function delegate(_lineId: string, req: DelegationRequest): AsyncIterable<DelegationEvent> {
		const stream = new Stream();
		streams.set(req.id, stream);
		send(req.id, { type: 'accepted' });
		if (req.via === 'text') void typed(req);
		else {
			const placed = turnOf.get(req.id);
			if (placed) settle(turns.get(placed)!);
			else opts.clock.after(turnTimeoutMs, () => {
				if (!turnOf.has(req.id)) send(req.id, { type: 'failed', message: 'Codex put the request on no turn' });
			});
		}
		return stream;
	}

	/** A request typed on the line: the user writing in the session. Starts a turn, or steers the running one. */
	async function typed(req: DelegationRequest): Promise<void> {
		try {
			const l = await connect();
			const input = [{ type: 'text', text: req.text, text_elements: [] }];
			if (active) {
				const running = active;
				try {
					await l.as.request('turn/steer', { threadId: l.threadId, input, expectedTurnId: running }, { timeoutMs: 30_000 });
					place(req.id, turn(running));
					return;
				} catch (e) {
					log('info', `steer failed, starting a turn: ${String(e)}`);
				}
			}
			const r = await l.as.request<{ turn?: { id?: string } }>('turn/start', { threadId: l.threadId, input }, { timeoutMs: 30_000 });
			const id = r?.turn?.id;
			if (!id) throw new Error('Codex did not say which turn it started');
			place(req.id, turn(id));
		} catch (e) {
			send(req.id, { type: 'failed', message: e instanceof Error ? e.message : String(e) });
		}
	}

	async function cancel(_lineId: string, delegationId: string): Promise<void> {
		const id = turnOf.get(delegationId);
		const t = id ? turns.get(id) : undefined;
		if (!t || t.ended || !link) return;
		await link.as.request('turn/interrupt', { threadId: link.threadId, turnId: t.id }, { timeoutMs: 10_000 }).catch((e: unknown) => log('warn', `interrupt failed: ${String(e)}`));
	}

	return {
		id: opts.id ?? 'codex-fused',
		capabilities: () => caps,
		open,
		delegate,
		cancel,
		close: () => drop('closed'),
	};
}
