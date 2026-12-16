// Fakes for the engine's ports. Core: no host APIs (time comes from a Clock).
import type { Clock, DelegationOutcome, LineInfo, MediaPlan } from '@gjetr-live/protocol';
import {
	VoiceOpenError,
	type DelegationEvent,
	type DelegationRequest,
	type LineStore,
	type LogEntry,
	type OpenErrorCode,
	type Targets,
	type VoiceCapabilities,
	type VoiceEvent,
	type VoiceOpenRequest,
	type VoiceProvider,
	type VoiceSession,
} from '../ports.ts';

// ---------- VoiceProvider ----------

export interface FakeVoiceSession extends VoiceSession {
	readonly request: VoiceOpenRequest;
	readonly said: string[];
	readonly closed: boolean;
	emit(ev: VoiceEvent): void;
	user(text: string, final?: boolean): void;
	assistant(text: string, final?: boolean): void;
	handoff(id: string, text: string): void;
	/** The provider ends the session on its own. */
	drop(reason?: 'provider' | 'error', message?: string): void;
}

export interface FakeVoiceProvider extends VoiceProvider {
	open(req: VoiceOpenRequest, signal: AbortSignal): Promise<FakeVoiceSession>;
	readonly sessions: FakeVoiceSession[];
	last(): FakeVoiceSession;
	/** The next open() fails with this code. */
	failNext(code: OpenErrorCode, message?: string): void;
	/** The next open() waits until release() is called. */
	holdNext(): { release(): void };
}

export const FAKE_MEDIA_PLAN: MediaPlan = { kind: 'webrtc', dataChannels: ['oai-events'] };

export function fakeVoiceProvider(opts: {
	capabilities?: Partial<VoiceCapabilities>;
	/** Echo each say() back as a final assistant transcript (the fake host does this). */
	echoSpeech?: boolean;
	/** Answer SDP; default is a placeholder that is not a real SDP. */
	answerSdp?: (req: VoiceOpenRequest) => string;
} = {}): FakeVoiceProvider {
	const caps: VoiceCapabilities = {
		mediaPlan: FAKE_MEDIA_PLAN,
		seed: { maxItems: 128, maxTokens: 8192 },
		maxSayChars: 3200,
		...opts.capabilities,
	};
	const sessions: FakeVoiceSession[] = [];
	let failure: { code: OpenErrorCode; message: string } | null = null;
	let hold: Promise<void> | null = null;
	let n = 0;
	return {
		id: 'fake',
		sessions,
		capabilities: () => caps,
		last() {
			const s = sessions.at(-1);
			if (!s) throw new Error('no fake voice session opened');
			return s;
		},
		failNext(code, message = `fake ${code}`) {
			failure = { code, message };
		},
		holdNext() {
			let release!: () => void;
			hold = new Promise<void>((r) => (release = r));
			return { release };
		},
		async open(req, signal) {
			if (hold) {
				const h = hold;
				hold = null;
				await h;
			}
			if (signal.aborted) throw new VoiceOpenError('no-answer', 'aborted');
			if (failure) {
				const f = failure;
				failure = null;
				throw new VoiceOpenError(f.code, f.message);
			}
			const handlers: Array<(e: VoiceEvent) => void> = [];
			const backlog: VoiceEvent[] = [];
			let closed = false;
			let item = 0;
			const emit = (e: VoiceEvent) => {
				if (closed && e.type !== 'closed') return;
				if (handlers.length === 0) backlog.push(e);
				else for (const h of handlers) h(e);
			};
			const id = `fake-session-${++n}`;
			const session: FakeVoiceSession = {
				request: req,
				said: [],
				get closed() {
					return closed;
				},
				media: { kind: 'webrtc', sdp: opts.answerSdp?.(req) ?? `v=0 fake-answer ${req.callId}` },
				providerSessionId: id,
				onEvent(h) {
					handlers.push(h);
					for (const e of backlog.splice(0)) h(e);
				},
				async say(text) {
					if (closed) throw new Error('session closed');
					session.said.push(text);
					if (opts.echoSpeech) session.assistant(text);
				},
				async close() {
					if (closed) return;
					closed = true;
					emit({ type: 'closed', reason: 'requested' });
				},
				emit,
				user: (text, final = true) => emit({ type: 'transcript', role: 'user', text, final, itemId: `u${++item}` }),
				assistant: (text, final = true) => emit({ type: 'transcript', role: 'assistant', text, final, itemId: `a${++item}` }),
				handoff: (hid, text) => emit({ type: 'handoff', id: hid, text }),
				drop(reason = 'provider', message) {
					if (closed) return;
					closed = true;
					emit({ type: 'closed', reason, ...(message ? { message } : {}) });
				},
			};
			sessions.push(session);
			return session;
		},
	};
}

// ---------- Targets ----------

/** Async queue that can be iterated once. */
class EventQueue<T> implements AsyncIterable<T> {
	#items: T[] = [];
	#waiters: Array<(r: IteratorResult<T>) => void> = [];
	#done = false;
	push(v: T): void {
		if (this.#done) return;
		const w = this.#waiters.shift();
		if (w) w({ value: v, done: false });
		else this.#items.push(v);
	}
	end(): void {
		this.#done = true;
		for (const w of this.#waiters.splice(0)) w({ value: undefined, done: true });
	}
	[Symbol.asyncIterator](): AsyncIterator<T> {
		return {
			next: () => {
				const v = this.#items.shift();
				if (v !== undefined) return Promise.resolve({ value: v, done: false });
				if (this.#done) return Promise.resolve({ value: undefined, done: true });
				return new Promise((r) => this.#waiters.push(r));
			},
		};
	}
}

export const ECHO_LINES: LineInfo[] = [
	{ id: 'cos', kind: 'cos', title: 'Chief of Staff (echo)', state: 'idle', unheard: 0, pinned: true, activity: 'idle' },
	{ id: 'echo', kind: 'test', title: 'Echo', state: 'idle', unheard: 0 },
];

/** Answers every delegation with "You said: <text>" after an optional delay, with `outcome` if given. */
export function echoTargets(opts: { lines?: LineInfo[]; clock?: Clock; delayMs?: number; prefix?: string; outcome?: DelegationOutcome } = {}): Targets {
	const lines = opts.lines ?? ECHO_LINES;
	const started = new Set<string>();
	return {
		list: async () => lines.map((l) => ({ ...l })),
		delegate(lineId, req) {
			const q = new EventQueue<DelegationEvent>();
			if (started.has(req.id)) {
				q.push({ type: 'failed', message: 'duplicate delegation' });
				q.end();
				return q;
			}
			started.add(req.id);
			q.push({ type: 'accepted' });
			const answer = () => {
				q.push({ type: 'result', text: `${opts.prefix ?? 'You said'}: ${req.text}`, status: 'ok', final: true, ...(opts.outcome ? { outcome: opts.outcome } : {}) });
				q.end();
			};
			if (opts.clock && opts.delayMs) opts.clock.after(opts.delayMs, answer);
			else answer();
			void lineId;
			return q;
		},
		async cancel() {},
	};
}

export interface FakeTargets extends Targets {
	readonly requests: Array<{ lineId: string; req: DelegationRequest }>;
	/** Push an event to a running delegation. */
	push(delegationId: string, ev: DelegationEvent): void;
	readonly cancelled: string[];
}

/** Scriptable targets: the test pushes events for each delegation. */
export function fakeTargets(lines: LineInfo[] = ECHO_LINES): FakeTargets {
	const queues = new Map<string, EventQueue<DelegationEvent>>();
	const requests: FakeTargets['requests'] = [];
	const cancelled: string[] = [];
	return {
		requests,
		cancelled,
		list: async () => lines.map((l) => ({ ...l })),
		delegate(lineId, req) {
			requests.push({ lineId, req });
			const q = new EventQueue<DelegationEvent>();
			queues.set(req.id, q);
			return q;
		},
		push(delegationId, ev) {
			const q = queues.get(delegationId);
			if (!q) throw new Error(`no delegation ${delegationId}`);
			q.push(ev);
			if (ev.type === 'failed' || ev.type === 'merged' || (ev.type === 'result' && ev.final)) q.end();
		},
		async cancel(_lineId, delegationId) {
			cancelled.push(delegationId);
		},
	};
}

// ---------- LineStore ----------

export interface MemoryLineStore extends LineStore {
	readonly all: LogEntry[];
}

export function memoryLineStore(initial: LogEntry[] = []): MemoryLineStore {
	const all = [...initial];
	return {
		all,
		async append(e) {
			all.push({ ...e });
		},
		async read(lineId, opts) {
			const list = all.filter((e) => e.lineId === lineId);
			return opts?.last ? list.slice(-opts.last) : list;
		},
	};
}
