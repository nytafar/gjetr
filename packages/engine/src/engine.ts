// LiveEngine: the deep module behind wire protocol v1 (design 02, 4.2).
// Interface: attach(link, device) + shutdown(). Everything else is hidden here: the call
// lifecycle, one active call per host, routing of handoffs to targets, the speech queue,
// continuity (seed + unheard), idle close, link grace, fan-out and verbatim logging.
import {
	hostMessage,
	negotiate,
	type CallInfo,
	type ClientMessage,
	type DelegationOutcome,
	type Device,
	type EndReason,
	type HostBody,
	type LineEvent,
	type LineInfo,
	type MediaAnswer,
	type RejectCode,
	type ServerLink,
	type Snapshot,
} from '@gjetr-live/protocol';
import { buildSeed, foldLine, historyItems } from './line.ts';
import {
	FEATURE_MESSAGES,
	NotATerminal,
	VoiceOpenError,
	type Clock,
	type DelegationRequest,
	type EngineConfig,
	type FeatureMessage,
	type Features,
	type FeatureSession,
	type LineStore,
	type LogEntry,
	type Targets,
	type VoiceEvent,
	type VoiceProvider,
	type VoiceSession,
} from './ports.ts';
import { nearlySame, normaliseRequest } from './same.ts';
import { speakable } from './speakable.ts';

export interface LiveEngine {
	/** One per connected, authenticated device. The first message on the link must be `hello`. */
	attach(link: ServerLink, device: Device): void;
	/** Ends calls and closes links. Delegations live on in their targets. */
	shutdown(): Promise<void>;
}

export interface EngineDeps {
	voice: VoiceProvider;
	targets: Targets;
	store: LineStore;
	clock: Clock;
	config: EngineConfig;
	/** Opt-in features (design 04): the herdr client's workspace and terminals. */
	features?: Features;
	/** Operational log; never receives utterance text. */
	report?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

interface Conn {
	link: ServerLink;
	device: Device;
	ready: boolean;
	chain: Promise<void>;
	/** Features turned on for this link, and their session. */
	features: Set<string>;
	session: FeatureSession | null;
}

interface SpeechItem {
	text: string;
	delegationId?: string;
	/** Last chunk of its delegation: log `said` once spoken. */
	last: boolean;
	/** First chunk: `answer` is the whole result, checked against what was just said. */
	first: boolean;
	answer: string;
	/** Older results for the same request that this one replaces: heard when it is. */
	covers: string[];
	enqueuedAt: number;
}

/** A distinct request handed off on a call. */
interface Request {
	delegationId: string;
	/** When its result came; unset while it runs. */
	doneAt?: number;
	/** Repeats that joined it. */
	joined: number;
}

interface Call {
	callId: string;
	lineId: string;
	deviceId: string;
	gen: number;
	since: string;
	phase: 'connecting' | 'active' | 'ending';
	ended: boolean;
	connected: boolean;
	/** On hold (client's call.state): nothing is spoken; results stay unheard until taken off hold. */
	held: boolean;
	abort: AbortController;
	session?: VoiceSession;
	answer?: MediaAnswer;
	cancelIdle?: () => void;
	cancelGrace?: () => void;
	cancelPump?: () => void;
	queue: SpeechItem[];
	/** Requests handed off on this call, by normalised text: a repeat joins the one here. */
	requests: Map<string, Request>;
	/** Lasse's utterances so far (a new user transcript item counts one). */
	turn: number;
	lastUserItem?: string;
	/** The utterance each request on this call was handed off in. */
	turnOf: Map<string, number>;
	/** The utterance of the latest distinct handoff: results for requests from before it are stale. */
	latestTurn?: number;
	/** What the voice said lately, to not say it again. */
	heard: Array<{ text: string; at: number }>;
	lastTranscriptAt: number;
	busyUntil: number;
	saying: boolean;
}

/** `line.read`: history lines above the screen. */
const READ_DEFAULT = 200;
const READ_MAX = 2000;
/** `line.history`: items. */
const HISTORY_DEFAULT = 50;
const HISTORY_MAX = 500;
/** Quiet spell after a change report before the lines are listed again. */
const LINES_DEBOUNCE_MS = 300;

export function createLiveEngine(deps: EngineDeps): LiveEngine {
	const { voice, targets, store, clock, config } = deps;
	const policy = config.policy;
	const report = deps.report ?? (() => {});
	const iso = () => new Date(clock.now()).toISOString();

	const conns = new Set<Conn>();
	let lines: LineInfo[] = [];
	const entries = new Map<string, LogEntry[]>();
	const seenDelegations = new Set<string>();
	const pending = new Map<string, { lineId: string; asker?: Conn }>();
	/** Running requests handed off on a call, so their result can mark them done. */
	const requestOf = new Map<string, Request>();
	/** Normalised request text per delegation: results for the same request replace each other. */
	const requestKeys = new Map<string, string>();
	const endedCalls = new Map<string, EndReason>();
	let active: Call | null = null;
	let gen = 0;
	let closed = false;
	let logChain: Promise<void> = Promise.resolve();

	// ---------- log + fan-out (ordered) ----------

	/** Appends to the store (if entry) and then runs after(), keeping global order. */
	function emit(entry: LogEntry | null, after?: () => void): Promise<void> {
		if (entry) {
			const list = entries.get(entry.lineId);
			if (list) list.push(entry);
		}
		logChain = logChain
			.then(() => (entry ? store.append(entry) : undefined))
			.catch((e: unknown) => report('error', `log append failed: ${String(e)}`))
			.then(() => after?.());
		return logChain;
	}

	function sendTo(conn: Conn, body: HostBody): void {
		conn.link.send(hostMessage(body));
	}
	function broadcast(body: HostBody): void {
		for (const c of conns) if (c.ready) sendTo(c, body);
	}
	function connOf(deviceId: string): Conn | undefined {
		for (const c of conns) if (c.ready && c.device.id === deviceId) return c;
		return undefined;
	}
	function lineEvent(lineId: string, event: LineEvent, callId?: string): HostBody {
		return { t: 'event', at: iso(), lineId, ...(callId ? { callId } : {}), event };
	}

	// ---------- lines + memory ----------

	async function lineEntries(lineId: string): Promise<LogEntry[]> {
		let list = entries.get(lineId);
		if (!list) {
			list = await store.read(lineId, { last: 2000 });
			if (!entries.has(lineId)) entries.set(lineId, list);
			list = entries.get(lineId)!;
		}
		return list;
	}

	async function refreshLines(): Promise<void> {
		try {
			const fresh = await targets.list();
			for (const l of fresh) await lineEntries(l.id);
			lines = fresh;
		} catch (e) {
			report('warn', `targets.list failed: ${String(e)}`);
		}
	}

	function linesWithCounts(): LineInfo[] {
		return lines.map((l) => {
			const list = entries.get(l.id);
			const unheard = list ? foldLine(list).unheard.length : 0;
			const working = [...pending.values()].some((p) => p.lineId === l.id);
			const activity = working && l.activity && l.activity !== 'waiting' ? 'working' : l.activity;
			return { ...l, unheard, state: l.state === 'offline' ? 'offline' : working ? 'working' : l.state, ...(activity ? { activity } : {}) };
		});
	}

	function snapshot(): Snapshot {
		const calls: CallInfo[] = active && !active.ended
			? [{ callId: active.callId, lineId: active.lineId, deviceId: active.deviceId, state: active.phase, since: active.since }]
			: [];
		return { lines: linesWithCounts(), calls };
	}

	function broadcastLines(): void {
		broadcast({ t: 'lines', lines: linesWithCounts() });
	}

	// The targets say lines may have changed (hc events, polling): look again after a short quiet
	// spell and tell clients only when something they see changed. Nobody connected: skip.
	let cancelLinesCheck: (() => void) | null = null;
	const unwatch = targets.watch?.(() => {
		if (closed || cancelLinesCheck) return;
		cancelLinesCheck = clock.after(LINES_DEBOUNCE_MS, () => {
			cancelLinesCheck = null;
			if (closed || ![...conns].some((c) => c.ready)) return;
			const before = JSON.stringify(linesWithCounts());
			void refreshLines().then(() => {
				if (!closed && JSON.stringify(linesWithCounts()) !== before) broadcastLines();
			});
		});
	});

	// ---------- call lifecycle ----------

	function isCurrent(call: Call): boolean {
		return active === call && !call.ended;
	}

	function touch(call: Call): void {
		if (call.ended) return;
		call.cancelIdle?.();
		const waiting = [...pending.values()].some((p) => p.lineId === call.lineId) || call.queue.length > 0;
		const ms = waiting ? policy.pendingHoldMs : policy.idleCloseMs;
		call.cancelIdle = clock.after(ms, () => endCall(call, 'idle'));
	}

	function endCall(call: Call, reason: EndReason, message?: string): void {
		if (call.ended) return;
		call.ended = true;
		call.phase = 'ending';
		call.cancelIdle?.();
		call.cancelGrace?.();
		call.cancelPump?.();
		call.abort.abort();
		if (active === call) active = null;
		endedCalls.set(call.callId, reason);
		if (endedCalls.size > 200) endedCalls.delete(endedCalls.keys().next().value!);
		const session = call.session;
		if (session) session.close().catch((e: unknown) => report('warn', `voice close failed: ${String(e)}`));
		void emit(
			{ at: iso(), lineId: call.lineId, kind: 'call-end', callId: call.callId, deviceId: call.deviceId, status: reason, ...(session ? { providerSessionId: session.providerSessionId } : {}) },
			() => broadcast({ t: 'call.ended', callId: call.callId, reason, ...(message ? { message } : {}) }),
		);
		report('info', `call ${call.callId} ended: ${reason}`);
	}

	function reject(conn: Conn, callId: string, code: RejectCode, message: string): void {
		sendTo(conn, { t: 'call.rejected', callId, code, message });
	}

	async function startCall(conn: Conn, msg: Extract<ClientMessage, { t: 'call.start' }>): Promise<void> {
		if (active && active.callId === msg.callId) {
			if (active.answer) sendTo(conn, { t: 'call.accepted', callId: msg.callId, media: active.answer });
			return; // still opening: the accept will come
		}
		const ended = endedCalls.get(msg.callId);
		if (ended) {
			sendTo(conn, { t: 'call.ended', callId: msg.callId, reason: ended });
			return;
		}
		let line = lines.find((l) => l.id === msg.lineId);
		if (!line) {
			await refreshLines();
			line = lines.find((l) => l.id === msg.lineId);
		}
		if (!line) return reject(conn, msg.callId, 'unknown-line', `no line ${msg.lineId}`);
		if (active && active.phase === 'connecting') return reject(conn, msg.callId, 'busy', 'another call is opening');
		if (active) endCall(active, 'taken-over');

		const call: Call = {
			callId: msg.callId, lineId: line.id, deviceId: conn.device.id, gen: ++gen, since: iso(),
			phase: 'connecting', ended: false, connected: false, held: false, abort: new AbortController(),
			queue: [], requests: new Map(), turn: 0, turnOf: new Map(), heard: [], lastTranscriptAt: 0, busyUntil: 0, saying: false,
		};
		active = call;
		await emit({ at: iso(), lineId: call.lineId, kind: 'call-start', callId: call.callId, deviceId: call.deviceId });

		const caps = voice.capabilities();
		const memory = foldLine(await lineEntries(line.id));
		const seed = caps.seed ? buildSeed(memory, caps.seed) : [];
		const template = line.kind === 'cos' ? config.prompts.cos : line.kind === 'test' ? (config.prompts.test ?? config.prompts.session) : config.prompts.session;
		const instructions = template.replaceAll('{{line}}', line.title);

		let session: VoiceSession;
		try {
			session = await voice.open({ callId: call.callId, instructions, seed, media: msg.media }, call.abort.signal);
		} catch (e) {
			if (!isCurrent(call)) return;
			const code: RejectCode = e instanceof VoiceOpenError ? e.code : 'internal';
			const message = e instanceof Error ? e.message : String(e);
			call.ended = true;
			active = null;
			endedCalls.set(call.callId, 'error');
			await emit({ at: iso(), lineId: call.lineId, kind: 'call-end', callId: call.callId, deviceId: call.deviceId, status: `rejected:${code}` });
			const owner = connOf(call.deviceId) ?? conn;
			reject(owner, call.callId, code, message);
			report('warn', `call ${call.callId} rejected: ${code}: ${message}`);
			return;
		}
		if (!isCurrent(call)) {
			session.close().catch(() => {});
			return;
		}
		call.session = session;
		call.answer = session.media;
		const myGen = call.gen;
		session.onEvent((ev) => {
			if (call.gen !== myGen || call.ended) return; // late event from an old session
			onVoiceEvent(call, ev);
		});
		const owner = connOf(call.deviceId);
		if (owner) sendTo(owner, { t: 'call.accepted', callId: call.callId, media: session.media });
		touch(call);
	}

	function onConnected(call: Call): Promise<void> {
		call.connected = true;
		call.phase = 'active';
		touch(call);
		return speakUnheard(call);
	}

	/**
	 * Queues the line's unheard results on the call (after connect, or when taken off hold). Of
	 * several results for the same request only the newest is queued; it covers the older ones.
	 */
	function speakUnheard(call: Call): Promise<void> {
		return lineEntries(call.lineId).then((list) => {
			if (call.ended || call.held) return;
			const queued = new Set(call.queue.flatMap((q) => (q.delegationId ? [q.delegationId, ...q.covers] : [])));
			const unheard = foldLine(list).unheard.filter((u) => !queued.has(u.delegationId));
			const newest = new Map<string, { delegationId: string; text: string; covers: string[] }>();
			for (const u of unheard) {
				const key = requestKey(call.lineId, u.delegationId) ?? `#${u.delegationId}`;
				const older = newest.get(key);
				newest.delete(key); // re-insert: the newest decides the order
				newest.set(key, { delegationId: u.delegationId, text: u.text, covers: older ? [...older.covers, older.delegationId] : [] });
			}
			for (const n of newest.values()) enqueue(call, n.text, n.delegationId, n.covers);
		});
	}

	async function setHeld(call: Call, held: boolean): Promise<void> {
		if (call.held === held) return;
		call.held = held;
		report('info', `call ${call.callId} ${held ? 'on hold' : 'off hold'}`);
		if (held) {
			// What was queued stays unheard (`said` is logged only once spoken) and is spoken later.
			call.queue = [];
			call.cancelPump?.();
			call.cancelPump = undefined;
			broadcastLines();
		} else if (call.connected) {
			await speakUnheard(call);
		}
		touch(call);
	}

	function onVoiceEvent(call: Call, ev: VoiceEvent): void {
		switch (ev.type) {
			case 'transcript': {
				call.lastTranscriptAt = clock.now();
				touch(call);
				const event: LineEvent = { type: 'transcript', role: ev.role, text: ev.text, final: ev.final };
				const entry: LogEntry | null = ev.final && ev.text.trim()
					? { at: iso(), lineId: call.lineId, kind: 'utterance', role: ev.role, text: ev.text, callId: call.callId, ...(call.session ? { providerSessionId: call.session.providerSessionId } : {}), deviceId: call.deviceId }
					: null;
				void emit(entry, () => broadcast(lineEvent(call.lineId, event, call.callId)));
				if (ev.role === 'user' && ev.itemId !== call.lastUserItem) {
					call.turn++;
					call.lastUserItem = ev.itemId;
				}
				if (ev.role === 'assistant' && ev.final) heardNow(call, ev.text);
				schedulePump(call);
				break;
			}
			case 'handoff':
				void emit({ at: iso(), lineId: call.lineId, kind: 'handoff', delegationId: ev.id, callId: call.callId });
				handoff(call, ev.id, ev.text);
				touch(call);
				break;
			case 'closed':
				endCall(call, ev.reason === 'requested' ? 'hangup' : ev.reason === 'provider' ? 'provider-closed' : 'error', ev.message);
				break;
		}
	}

	// ---------- delegation ----------

	/**
	 * The voice provider re-emits the handoff for one utterance, each time with a new id (16:17 on
	 * 12 Dec: 74 times). A handoff with the same normalised text as a request on this call that is
	 * running, or finished within `handoffJoinMs`, joins it: no new turn, no extra result.
	 */
	function handoff(call: Call, delegationId: string, text: string): void {
		if (seenDelegations.has(delegationId)) return;
		const key = normaliseRequest(text);
		const prior = call.requests.get(key);
		if (prior && (prior.doneAt === undefined || clock.now() - prior.doneAt <= policy.handoffJoinMs)) {
			seenDelegations.add(delegationId);
			prior.joined++;
			void emit({ at: iso(), lineId: call.lineId, kind: 'joined', delegationId, joins: prior.delegationId, callId: call.callId });
			report('info', `handoff ${delegationId} joins ${prior.delegationId} (${prior.joined} so far)`);
			return;
		}
		const request: Request = { delegationId, joined: 0 };
		call.requests.set(key, request);
		requestOf.set(delegationId, request);
		call.turnOf.set(delegationId, call.turn);
		call.latestTurn = call.turn;
		dropStale(call);
		delegate(call.lineId, delegationId, text, call.callId);
	}

	function delegate(lineId: string, delegationId: string, text: string, callId?: string, asker?: Conn): void {
		if (seenDelegations.has(delegationId)) return;
		seenDelegations.add(delegationId);
		pending.set(delegationId, { lineId, ...(asker ? { asker } : {}) });
		requestKeys.set(delegationId, normaliseRequest(text));
		// Typed during a call on the line: as fresh as what he last said.
		if (!callId && active && !active.ended && active.lineId === lineId) active.turnOf.set(delegationId, active.turn);
		void emit(
			{ at: iso(), lineId, kind: 'delegation', delegationId, text, ...(callId ? { callId } : {}) },
			() => {
				broadcast(lineEvent(lineId, { type: 'delegation', delegationId, state: 'sent', text }, callId));
				broadcastLines();
			},
		);
		void run(lineId, { id: delegationId, text, via: callId ? 'call' : 'text' });
	}

	async function run(lineId: string, req: DelegationRequest): Promise<void> {
		const { id: delegationId } = req;
		let final = false;
		const finish = (status: 'ok' | 'question' | 'failed', answer: string, outcome?: DelegationOutcome) => {
			final = true;
			const asker = pending.get(delegationId)?.asker;
			pending.delete(delegationId);
			const request = requestOf.get(delegationId);
			if (request) {
				request.doneAt = clock.now();
				requestOf.delete(delegationId);
			}
			// A failure the target reports in its answer shows as failed, but is spoken as it was written.
			const state = status === 'failed' || outcome === 'failed' ? 'failed' : status === 'question' ? 'question' : 'done';
			const reported = outcome ? { outcome } : {};
			void emit({ at: iso(), lineId, kind: 'result', delegationId, text: answer, status, ...reported }, () => {
				broadcast(lineEvent(lineId, { type: 'delegation', delegationId, state, text: answer, ...reported }));
				// An open call on the line speaks it. Otherwise, asked in text by a device that is still
				// here: it has the answer, so it is heard. Otherwise it waits as unheard.
				const onCall = active && !active.ended && active.lineId === lineId && active.connected && !active.held;
				if (!onCall && asker && conns.has(asker)) void emit({ at: iso(), lineId, kind: 'said', delegationId, deviceId: asker.device.id }, broadcastLines);
				else deliver(lineId, delegationId, status === 'failed' ? `Det gikk ikke: ${answer}` : answer);
			});
		};
		try {
			for await (const ev of targets.delegate(lineId, req)) {
				if (final || closed) continue;
				if (ev.type === 'accepted') broadcast(lineEvent(lineId, { type: 'delegation', delegationId, state: 'working' }));
				else if (ev.type === 'progress' || (ev.type === 'result' && !ev.final)) {
					const t = ev.text;
					void emit({ at: iso(), lineId, kind: 'progress', delegationId, text: t }, () =>
						broadcast(lineEvent(lineId, { type: 'delegation', delegationId, state: 'working', text: t })));
				} else if (ev.type === 'result') finish(ev.status, ev.text, ev.outcome);
				else finish('failed', ev.message);
			}
			if (!final && !closed) finish('failed', 'målet svarte ikke');
		} catch (e) {
			if (!final && !closed) finish('failed', e instanceof Error ? e.message : String(e));
		}
	}

	/** Speaks a final answer on the line's open call, or stores it as unheard and notifies. */
	function deliver(lineId: string, delegationId: string, text: string): void {
		const call = active;
		if (call && !call.ended && call.lineId === lineId && call.connected && !call.held) {
			enqueue(call, text, delegationId);
			touch(call);
			return;
		}
		const title = lines.find((l) => l.id === lineId)?.title ?? lineId;
		broadcast(lineEvent(lineId, { type: 'attention', kind: 'result-waiting', text: `${title} har et svar`, delegationId }));
		broadcastLines();
	}

	// ---------- speech queue ----------
	// The queue never replays: of several results for one request only the newest is spoken; a
	// result nearly the same as what the voice said within `repeatWindowMs` is counted heard
	// without being said; and once Lasse has handed off something newer, results for older
	// requests are not spoken on this call (they stay unheard, to be read in the app).

	/** The normalised text of the request a delegation answers, from memory or the line's log. */
	function requestKey(lineId: string, delegationId: string): string | undefined {
		let key = requestKeys.get(delegationId);
		if (key === undefined) {
			const asked = entries.get(lineId)?.find((e) => e.kind === 'delegation' && e.delegationId === delegationId);
			if (!asked) return undefined;
			key = normaliseRequest(asked.text ?? '');
			requestKeys.set(delegationId, key);
		}
		return key;
	}

	/** Asked before the latest handoff on this call (or before the call). */
	function isStale(call: Call, delegationId: string): boolean {
		return call.latestTurn !== undefined && (call.turnOf.get(delegationId) ?? -1) < call.latestTurn;
	}

	function heardNow(call: Call, text: string): void {
		call.heard.push({ text, at: clock.now() });
	}

	function saidLately(call: Call, text: string): boolean {
		const since = clock.now() - policy.repeatWindowMs;
		call.heard = call.heard.filter((h) => h.at >= since);
		return call.heard.some((h) => nearlySame(h.text, text));
	}

	function markSaid(call: Call, delegationIds: string[]): void {
		for (const delegationId of delegationIds) void emit({ at: iso(), lineId: call.lineId, kind: 'said', delegationId, callId: call.callId });
		void emit(null, broadcastLines);
	}

	/** Takes results for requests older than the latest handoff out of the queue. */
	function dropStale(call: Call): void {
		const stale = new Set(call.queue.flatMap((q) => (q.delegationId && isStale(call, q.delegationId) ? [q.delegationId] : [])));
		if (stale.size === 0) return;
		call.queue = call.queue.filter((q) => !q.delegationId || !stale.has(q.delegationId));
		report('info', `not speaking ${[...stale].join(', ')}: a newer request came after`);
	}

	function enqueue(call: Call, text: string, delegationId?: string, covers: string[] = []): void {
		if (delegationId) {
			if (isStale(call, delegationId)) {
				report('info', `not speaking ${delegationId}: a newer request came after`);
				return;
			}
			if (saidLately(call, text)) {
				report('info', `not speaking ${delegationId}: just said`);
				markSaid(call, [delegationId, ...covers]);
				return;
			}
			// Older results for the same request still waiting are replaced by this one.
			const key = requestKey(call.lineId, delegationId);
			const older = new Set(key === undefined ? [] : call.queue.flatMap((q) =>
				q.delegationId && q.delegationId !== delegationId && requestKey(call.lineId, q.delegationId) === key ? [q.delegationId] : []));
			if (older.size > 0) {
				for (const q of call.queue) if (q.delegationId && older.has(q.delegationId)) covers.push(...q.covers);
				covers.push(...older);
				call.queue = call.queue.filter((q) => !q.delegationId || !older.has(q.delegationId));
				report('info', `${delegationId} replaces ${[...older].join(', ')} in the speech queue`);
			}
		}
		const chunks = speakable(text, { maxChars: policy.maxAnswerChars, maxChunkChars: voice.capabilities().maxSayChars });
		const now = clock.now();
		if (chunks.length === 0 && delegationId) {
			markSaid(call, [delegationId, ...covers]);
			return;
		}
		const covered = [...new Set(covers)];
		chunks.forEach((c, i) => call.queue.push({
			text: c, first: i === 0, last: i === chunks.length - 1, answer: text, covers: covered, enqueuedAt: now,
			...(delegationId ? { delegationId } : {}),
		}));
		schedulePump(call);
	}

	/** Before a result is begun: drop it if it has gone stale or was said meanwhile. */
	function dropUnwanted(call: Call): void {
		dropStale(call);
		for (let head = call.queue[0]; head?.first && head.delegationId && saidLately(call, head.answer); head = call.queue[0]) {
			const id = head.delegationId;
			report('info', `not speaking ${id}: just said`);
			markSaid(call, [id, ...head.covers]);
			call.queue = call.queue.filter((q) => q.delegationId !== id);
		}
	}

	function schedulePump(call: Call): void {
		call.cancelPump?.();
		call.cancelPump = undefined;
		if (call.ended || !call.connected || call.saying || call.held) return;
		dropUnwanted(call);
		const head = call.queue[0];
		if (!head) return;
		const now = clock.now();
		const quietAt = call.lastTranscriptAt + policy.quietMs;
		const readyAt = Math.max(quietAt, call.busyUntil);
		const forcedAt = Math.max(head.enqueuedAt + policy.maxHoldMs, call.busyUntil);
		const at = Math.min(readyAt, forcedAt);
		if (at <= now) {
			void sayHead(call);
			return;
		}
		call.cancelPump = clock.after(at - now, () => schedulePump(call));
	}

	async function sayHead(call: Call): Promise<void> {
		const item = call.queue.shift();
		const session = call.session;
		if (!item || !session) return;
		call.saying = true;
		void emit({ at: iso(), lineId: call.lineId, kind: 'speak', callId: call.callId, ...(item.delegationId ? { delegationId: item.delegationId } : {}) });
		try {
			await session.say(item.text);
			call.busyUntil = clock.now() + (item.text.length / policy.charsPerSec) * 1000 + 1000;
			if (item.first && item.delegationId) heardNow(call, item.answer);
			if (item.last && item.delegationId) markSaid(call, [item.delegationId, ...item.covers]);
		} catch (e) {
			report('warn', `say failed: ${String(e)}`);
			if (!call.ended) call.queue.unshift(item);
		} finally {
			call.saying = false;
		}
		touch(call);
		schedulePump(call);
	}

	// ---------- connections ----------

	async function handle(conn: Conn, msg: ClientMessage): Promise<void> {
		if (!conn.ready) {
			if (msg.t !== 'hello') {
				sendTo(conn, { t: 'error', code: 'hello-required', message: 'send hello first', fatal: false });
				return;
			}
			const protocol = negotiate(msg.protocols);
			if (protocol === null) {
				sendTo(conn, { t: 'error', code: 'no-common-protocol', message: `host speaks protocol 1`, fatal: true });
				conn.link.close('no-common-protocol');
				return;
			}
			for (const other of conns) {
				if (other !== conn && other.device.id === conn.device.id) other.link.close('replaced');
			}
			if (active && active.deviceId === conn.device.id) {
				active.cancelGrace?.();
				active.cancelGrace = undefined;
			}
			await refreshLines();
			conn.ready = true;
			const offered = new Set(deps.features?.offered() ?? []);
			for (const f of msg.features ?? []) if (offered.has(f)) conn.features.add(f);
			sendTo(conn, {
				t: 'welcome', protocol, host: config.host, mediaPlan: voice.capabilities().mediaPlan,
				limits: { linkGraceMs: policy.linkGraceMs }, snapshot: snapshot(),
				...(msg.features ? { features: [...conn.features] } : {}),
			});
			if (conn.features.size > 0 && deps.features && !conn.session) {
				conn.session = deps.features.open({
					device: conn.device,
					features: conn.features,
					send: (body) => sendTo(conn, body),
					sendBinary: (data) => conn.link.sendBinary(data),
				});
			}
			return;
		}
		if (FEATURE_MESSAGES.has(msg.t)) {
			const m = msg as FeatureMessage;
			if (conn.session) conn.session.message(m);
			else sendTo(conn, { t: 'error', code: 'feature-off', message: `${m.t} needs a feature this link did not turn on`, fatal: false, ...('reqId' in m ? { reqId: m.reqId } : {}) });
			return;
		}
		switch (msg.t) {
			case 'hello':
				return; // repeated hello: ignore
			case 'sync':
				await refreshLines();
				sendTo(conn, { t: 'snapshot', snapshot: snapshot() });
				return;
			case 'call.start':
				return startCall(conn, msg);
			case 'call.state': {
				const call = active;
				if (!call || call.callId !== msg.callId || call.ended) return;
				if (msg.held !== undefined) await setHeld(call, msg.held);
				if (msg.media === 'connected' && !call.connected) await onConnected(call);
				else if (msg.media === 'failed') endCall(call, 'error', 'media failed');
				else if (msg.media === 'closed') endCall(call, 'hangup');
				return;
			}
			case 'call.end': {
				const call = active;
				if (call && call.callId === msg.callId) endCall(call, 'hangup');
				else if (!endedCalls.has(msg.callId)) sendTo(conn, { t: 'call.ended', callId: msg.callId, reason: 'hangup' });
				return;
			}
			case 'line.send':
				if (!lines.some((l) => l.id === msg.lineId)) await refreshLines();
				if (!lines.some((l) => l.id === msg.lineId)) {
					sendTo(conn, { t: 'error', code: 'unknown-line', message: `no line ${msg.lineId}`, fatal: false });
					return;
				}
				delegate(msg.lineId, msg.delegationId, msg.text, undefined, conn);
				return;
			case 'line.heard':
				return markHeard(conn, msg.lineId, msg.delegationIds);
			case 'line.history':
			case 'line.read':
				// Answered off the connection's chain: a slow `hc read` must not hold up call.state.
				void answer(conn, msg).catch((e: unknown) => {
					report('error', `${msg.t} failed: ${String(e)}`);
					sendTo(conn, { t: 'error', reqId: msg.reqId, code: 'internal', message: 'internal error', fatal: false });
				});
				return;
		}
	}

	async function knownLine(lineId: string): Promise<LineInfo | undefined> {
		if (!lines.some((l) => l.id === lineId)) await refreshLines();
		return lines.find((l) => l.id === lineId);
	}

	async function answer(conn: Conn, msg: Extract<ClientMessage, { t: 'line.read' | 'line.history' }>): Promise<void> {
		const fail = (code: string, message: string) => sendTo(conn, { t: 'error', reqId: msg.reqId, code, message, fatal: false });
		const line = await knownLine(msg.lineId);
		if (!line) return fail('unknown-line', `no line ${msg.lineId}`);
		if (msg.t === 'line.history') {
			const items = historyItems(await lineEntries(line.id), Math.min(msg.limit ?? HISTORY_DEFAULT, HISTORY_MAX));
			sendTo(conn, { t: 'line.history', reqId: msg.reqId, lineId: line.id, items });
			return;
		}
		if (line.kind !== 'session' || !targets.read) return fail('not-a-terminal', `${line.id} is not a terminal`);
		let text: string;
		try {
			text = await targets.read(line.id, Math.min(msg.lines ?? READ_DEFAULT, READ_MAX));
		} catch (e) {
			if (e instanceof NotATerminal) return fail('not-a-terminal', e.message);
			return fail('read-failed', e instanceof Error ? e.message : String(e));
		}
		sendTo(conn, { t: 'line.screen', reqId: msg.reqId, lineId: line.id, text, at: iso() });
	}

	/** Lasse read these results in the app: log them as heard, drop them from the speech queue. */
	async function markHeard(conn: Conn, lineId: string, delegationIds: string[]): Promise<void> {
		if (!(await knownLine(lineId))) {
			sendTo(conn, { t: 'error', code: 'unknown-line', message: `no line ${lineId}`, fatal: false });
			return;
		}
		const wanted = new Set(delegationIds);
		const heard = foldLine(await lineEntries(lineId)).unheard.filter((u) => wanted.has(u.delegationId));
		if (!heard.length) return;
		const call = active;
		if (call && call.lineId === lineId) call.queue = call.queue.filter((q) => !q.delegationId || !wanted.has(q.delegationId));
		for (const u of heard) void emit({ at: iso(), lineId, kind: 'said', delegationId: u.delegationId, deviceId: conn.device.id });
		await emit(null, broadcastLines);
	}

	function attach(link: ServerLink, device: Device): void {
		if (closed) {
			link.close('shutting-down');
			return;
		}
		const conn: Conn = { link, device, ready: false, chain: Promise.resolve(), features: new Set(), session: null };
		conns.add(conn);
		// Terminal frames skip the message chain: they only follow a term.attached already sent.
		link.onBinary((data) => conn.session?.binary(data));
		link.onMessage((msg) => {
			conn.chain = conn.chain.then(() => handle(conn, msg)).catch((e: unknown) => {
				report('error', `handling ${msg.t} failed: ${String(e)}`);
				sendTo(conn, { t: 'error', code: 'internal', message: 'internal error', fatal: false });
			});
		});
		link.onClose(() => {
			conns.delete(conn);
			conn.session?.close();
			conn.session = null;
			const call = active;
			if (call && !call.ended && call.deviceId === device.id && !connOf(device.id)) {
				call.cancelGrace?.();
				call.cancelGrace = clock.after(policy.linkGraceMs, () => {
					if (!connOf(device.id)) endCall(call, 'link-lost');
				});
			}
		});
	}

	async function shutdown(): Promise<void> {
		closed = true;
		unwatch?.();
		cancelLinesCheck?.();
		if (active) endCall(active, 'hangup');
		await logChain;
		for (const c of [...conns]) c.link.close('shutdown');
	}

	return { attach, shutdown };
}
