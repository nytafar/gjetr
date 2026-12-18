// HcClient: one framed connection to herdr-core over `hc connect` (or anything that speaks it),
// kept up for the host's lifetime. Callers learn `request`, `subscribe` and `attach`; the
// handshake, frames, credit on the event channel, early-frame buffering, the heartbeat watchdog
// and reconnecting with backoff stay in here (design 04, 7). Contract: herdr-core
// schema/README.md. No Node: the process comes in through HcSpawn, time through a Clock.
import type { Clock } from '@gjetr-live/protocol';
import { encodeHcFrame, HcFrameDecoder, HcFrameKind, LineSplitter, text, u32, utf8, type HcFrame } from './frames.ts';

/** The child process (or what stands in for one), as far as the connection needs it. */
export interface HcProcess {
	write(data: Uint8Array): void;
	/** Closes stdin: the core reads EOF and half-closes. */
	end(): void;
	kill(): void;
	onStdout(h: (chunk: Uint8Array) => void): void;
	onStderr(h: (chunk: Uint8Array) => void): void;
	/** Once: the process exited or could not start. */
	onExit(h: (exit: { code: number | null; signal: string | null; error?: Error }) => void): void;
}

/** Starts a process speaking the hc protocol on stdin/stdout: `hc connect`, or a fake core. */
export type HcSpawn = (argv: readonly string[]) => HcProcess;

/**
 * Every failure a caller sees. `kind` is the core's `data.kind` (`not_found`, `unavailable`,
 * `blocked`, `conflict`, ...) or one of ours: `timeout` (no answer in time), `disconnected` (the
 * connection is not open or went down), `closed` (the client was closed).
 */
export class HcError extends Error {
	readonly kind: string;
	readonly hint: string | null;
	readonly method: string;
	constructor(method: string, kind: string, message: string, hint: string | null = null) {
		super(message);
		this.name = 'HcError';
		this.kind = kind;
		this.method = method;
		this.hint = hint;
	}

	static fromRpc(method: string, error: unknown): HcError {
		const e = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>;
		const data = (typeof e.data === 'object' && e.data !== null ? e.data : {}) as Record<string, unknown>;
		const kind = typeof data.kind === 'string' ? data.kind : typeof e.code === 'number' ? String(e.code) : 'error';
		return new HcError(method, kind, typeof e.message === 'string' ? e.message : 'herdr-core error', typeof data.hint === 'string' ? data.hint : null);
	}
}

export type HcState = 'connecting' | 'open' | 'closed';

export interface HcHello {
	version: string;
	generation: number | null;
	core: { id: string; name: string } | null;
	features: string[];
}

/** One `event` notification. `terminal` is absent on doc events; `machine` is set for another machine's doc. */
export interface HcEvent {
	seq: number;
	type: string;
	terminal?: string;
	machine?: string;
	data: unknown;
}

export interface HcSubscribeHandlers {
	/** The subscribe reply: replace all state. Again after every reconnect (seq restarts with the core). */
	snapshot(seq: number, terminals: unknown[]): void;
	event(ev: HcEvent): void;
	/** The subscriber fell behind (or a machine's stream came back): a fresh snapshot; re-read documents. */
	missed(seq: number, terminals: unknown[]): void;
}

export interface HcAttachOptions {
	terminal: string;
	cols: number;
	rows: number;
	observe?: boolean;
	history?: number;
	resizeNotifications?: boolean;
}

export interface HcCloseInfo {
	/** The core's reason (`exited`, `killed`, `signaled`, ...) or `connection-lost`. */
	reason: string;
	exitCode?: number | null;
	signal?: string | null;
}

export interface HcStreamHandlers {
	data(bytes: Uint8Array): void;
	/** Only to observers that asked for resize notifications; before the DATA it applies to. */
	resize(cols: number, rows: number): void;
	/** The core ended the stream, or the connection went. Not called after `close()`. */
	close(info: HcCloseInfo): void;
}

/** One `terminal.attach` stream. The core starts it with 256 KiB of credit. */
export interface HcStream {
	readonly channel: number;
	/** The core and the attach path accept AUTOMATIC_INPUT (kind 6). */
	readonly automaticInput: boolean;
	readonly resizeNotifications: boolean;
	/** The terminal record from the attach reply. */
	readonly terminal: unknown;
	/**
	 * Starts delivery. Everything that arrived since the reply (the first paint) is handed over
	 * first, in order, synchronously, so nothing is lost while the caller got ready.
	 */
	listen(h: HcStreamHandlers): void;
	/** DATA (keys), RESIZE, FOCUS, AUTOMATIC_INPUT, as given. */
	send(kind: number, payload: Uint8Array): void;
	/** Bytes the viewer has consumed. */
	credit(bytes: number): void;
	/** Detaches (CLOSE to the core). No more handler calls. */
	close(): void;
}

export interface HcClient {
	readonly state: HcState;
	readonly hello: HcHello | null;
	onState(h: (s: HcState) => void): () => void;
	/** One JSON-RPC call. Rejects with HcError; `disconnected` at once when the connection is not open. */
	request<T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T>;
	/** Follows `events.subscribe` across reconnects until closed. */
	subscribe(params: Record<string, unknown>, handlers: HcSubscribeHandlers): { close(): void };
	attach(opts: HcAttachOptions): Promise<HcStream>;
	close(): void;
}

export interface HcClientOptions {
	spawn: HcSpawn;
	clock: Clock;
	argv?: readonly string[];
	/** `hello` must answer within this, or the attempt counts as failed (default 20 s). */
	helloTimeoutMs?: number;
	/** Default request timeout (15 s). */
	requestTimeoutMs?: number;
	/** Reconnect backoff: doubles from min to max (1 s .. 30 s). */
	minBackoffMs?: number;
	maxBackoffMs?: number;
	/** With a subscription open, a silent event channel for this long ends the connection (50 s: three heartbeats). */
	heartbeatTimeoutMs?: number;
	log?: (level: 'info' | 'warn', msg: string) => void;
}

export const HC_GENERATION = 1;
export const EVENTS_INITIAL_CREDIT = 1024 * 1024;
const EARLY_LIMIT = 8 * 1024 * 1024;
const CLOSE_GRACE_MS = 1000;

interface ChannelHandler {
	frame(kind: number, payload: Uint8Array): void;
	ended(): void;
}

interface Pending {
	method: string;
	resolve(v: unknown): void;
	reject(e: Error): void;
	cancel?: () => void;
	/** Runs synchronously with the reply, before any later frame is read (attach, subscribe). */
	onResult?: (v: unknown) => void;
}

interface Conn {
	proc: HcProcess;
	decoder: HcFrameDecoder;
	pending: Map<number, Pending>;
	channels: Map<number, ChannelHandler>;
	early: Map<number, { frames: HcFrame[]; bytes: number }>;
	released: Set<number>;
	nextId: number;
	helloId: number;
	ended: boolean;
	stderr: string;
}

interface Sub {
	params: Record<string, unknown>;
	handlers: HcSubscribeHandlers;
	closed: boolean;
	channel: number | null;
	conn: Conn | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function hcClient(opts: HcClientOptions): HcClient {
	const { clock } = opts;
	const argv = opts.argv ?? ['hc', 'connect'];
	const log = opts.log ?? (() => {});
	const minBackoff = opts.minBackoffMs ?? 1000;
	const maxBackoff = opts.maxBackoffMs ?? 30_000;
	const heartbeatMs = opts.heartbeatTimeoutMs ?? 50_000;
	let state: HcState = 'connecting';
	let hello: HcHello | null = null;
	let conn: Conn | null = null;
	let backoff = minBackoff;
	let cancelRetry: (() => void) | null = null;
	let cancelWatchdog: (() => void) | null = null;
	let lastEventAt = clock.now();
	const stateHandlers = new Set<(s: HcState) => void>();
	const subs = new Set<Sub>();

	function setState(s: HcState): void {
		if (state === s) return;
		state = s;
		for (const h of [...stateHandlers]) h(s);
	}

	// ---------- one connection ----------

	function connect(): void {
		const c: Conn = {
			proc: opts.spawn(argv), decoder: null as unknown as HcFrameDecoder, pending: new Map(), channels: new Map(),
			early: new Map(), released: new Set(), nextId: 1, helloId: 0, ended: false, stderr: '',
		};
		c.decoder = new HcFrameDecoder({
			line: (l) => onLine(c, l),
			frame: (f) => onFrame(c, f),
			error: (e) => abort(c, e.message),
		});
		conn = c;
		c.proc.onStdout((chunk) => c.decoder.push(chunk));
		c.proc.onStderr((chunk) => (c.stderr = (c.stderr + text(chunk)).slice(-2000)));
		c.proc.onExit((exit) => {
			const why = exit.error ? `could not start ${argv.join(' ')}: ${exit.error.message}` : `${argv.join(' ')} exited ${exit.code ?? exit.signal ?? ''}${c.stderr.trim() ? `: ${c.stderr.trim().split('\n').at(-1)}` : ''}`;
			ended(c, why);
		});
		const id = c.nextId++;
		c.helloId = id;
		const cancelHello = clock.after(opts.helloTimeoutMs ?? 20_000, () => abort(c, 'herdr-core did not answer hello'));
		c.pending.set(id, {
			method: 'hello',
			cancel: cancelHello,
			resolve: (r) => opened(c, r),
			reject: (e) => abort(c, `hello refused: ${e.message}`),
		});
		c.proc.write(utf8(JSON.stringify({ jsonrpc: '2.0', id, method: 'hello', params: { generation: HC_GENERATION, framed: true } }) + '\n'));
	}

	function opened(c: Conn, r: unknown): void {
		if (c !== conn || c.ended) return;
		const rec = isRecord(r) ? r : {};
		const core = isRecord(rec.core) ? rec.core : null;
		hello = {
			version: typeof rec.version === 'string' ? rec.version : '',
			generation: typeof rec.generation === 'number' ? rec.generation : null,
			core: core ? { id: String(core.id ?? ''), name: String(core.name ?? '') } : null,
			features: Array.isArray(rec.features) ? rec.features.filter((f): f is string => typeof f === 'string') : [],
		};
		backoff = minBackoff;
		log('info', `herdr-core ${hello.version} connected`);
		setState('open');
		for (const s of subs) startSub(s);
		armWatchdog();
	}

	function ended(c: Conn, why: string): void {
		if (c.ended) return;
		c.ended = true;
		const err = (m: string) => new HcError(m, state === 'closed' ? 'closed' : 'disconnected', `herdr-core connection ${state === 'closed' ? 'closed' : `lost: ${why}`}`);
		for (const p of c.pending.values()) {
			p.cancel?.();
			p.reject(err(p.method));
		}
		c.pending.clear();
		for (const h of [...c.channels.values()]) h.ended();
		c.channels.clear();
		c.early.clear();
		if (conn !== c) return;
		conn = null;
		hello = null;
		cancelWatchdog?.();
		cancelWatchdog = null;
		for (const s of subs) {
			s.channel = null;
			s.conn = null;
		}
		if (state === 'closed') return;
		log('warn', `herdr-core connection lost (${why}); again in ${Math.round(backoff / 1000)} s`);
		setState('connecting');
		cancelRetry = clock.after(backoff, () => {
			cancelRetry = null;
			if (state !== 'closed') connect();
		});
		backoff = Math.min(backoff * 2, maxBackoff);
	}

	function abort(c: Conn, why: string): void {
		if (c.ended) return;
		try { c.proc.kill(); } catch { /* gone */ }
		ended(c, why);
	}

	function onLine(c: Conn, line: string): void {
		const msg = parsePlain(line);
		if (!msg) return;
		if (msg.id === c.helloId && msg.error == null && isRecord(msg.result) && msg.result.framed === true) c.decoder.startFrames();
		dispatch(c, msg);
	}

	function onFrame(c: Conn, f: HcFrame): void {
		if (f.channel === 0) {
			if (f.kind !== HcFrameKind.Data) return;
			const msg = parse(text(f.payload));
			if (msg) dispatch(c, msg);
			return;
		}
		const h = c.channels.get(f.channel);
		if (h) return h.frame(f.kind, f.payload);
		if (c.released.has(f.channel)) {
			if (f.kind === HcFrameKind.Close) c.released.delete(f.channel);
			return;
		}
		// Before its reply was handled: keep it for whoever registers the channel.
		let e = c.early.get(f.channel);
		if (!e) c.early.set(f.channel, (e = { frames: [], bytes: 0 }));
		e.frames.push(f);
		e.bytes += f.payload.length;
		while (e.bytes > EARLY_LIMIT && e.frames.length > 1) e.bytes -= e.frames.shift()!.payload.length;
	}

	function register(c: Conn, channel: number, h: ChannelHandler): void {
		c.released.delete(channel);
		c.channels.set(channel, h);
		const e = c.early.get(channel);
		c.early.delete(channel);
		for (const f of e?.frames ?? []) {
			if (c.channels.get(channel) !== h) break;
			h.frame(f.kind, f.payload);
		}
	}

	function release(c: Conn, channel: number): void {
		c.channels.delete(channel);
		c.released.add(channel);
	}

	function send(c: Conn, channel: number, kind: number, payload?: Uint8Array | string): void {
		if (c.ended || !c.decoder.framed) return;
		c.proc.write(encodeHcFrame(channel, kind, payload));
	}

	function dispatch(c: Conn, msg: Record<string, unknown>): void {
		const id = typeof msg.id === 'number' ? msg.id : null;
		const p = id !== null ? c.pending.get(id) : undefined;
		if (!p || id === null) return; // channel-0 notifications: none documented
		c.pending.delete(id);
		p.cancel?.();
		if (msg.error != null) return p.reject(HcError.fromRpc(p.method, msg.error));
		p.onResult?.(msg.result);
		p.resolve(msg.result);
	}

	function call(c: Conn, method: string, params: Record<string, unknown>, timeoutMs: number, onResult?: (v: unknown) => void): Promise<unknown> {
		const id = c.nextId++;
		return new Promise((resolve, reject) => {
			const cancel = clock.after(timeoutMs, () => {
				if (!c.pending.delete(id)) return;
				reject(new HcError(method, 'timeout', `herdr-core did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`));
			});
			c.pending.set(id, { method, resolve, reject, cancel, ...(onResult ? { onResult } : {}) });
			send(c, 0, HcFrameKind.Data, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
		});
	}

	function openConn(method: string): Conn {
		if (state === 'closed') throw new HcError(method, 'closed', 'herdr-core client is closed');
		if (!conn || state !== 'open') throw new HcError(method, 'disconnected', 'herdr-core is not connected');
		return conn;
	}

	// ---------- event subscriptions ----------

	function armWatchdog(ms = heartbeatMs): void {
		cancelWatchdog?.();
		cancelWatchdog = clock.after(ms, () => {
			cancelWatchdog = null;
			const c = conn;
			if (!c || state !== 'open') return;
			const live = [...subs].some((s) => s.channel !== null);
			const quiet = clock.now() - lastEventAt;
			if (live && quiet >= heartbeatMs) return abort(c, 'herdr-core stopped sending heartbeats');
			armWatchdog(live ? heartbeatMs - quiet : heartbeatMs);
		});
	}

	function startSub(s: Sub): void {
		const c = conn;
		if (!c || s.closed) return;
		s.conn = c;
		const splitter = new LineSplitter();
		const onLineIn = (line: string) => {
			const m = parse(line);
			if (!m) return;
			const p = isRecord(m.params) ? m.params : {};
			if (m.method === 'event' && typeof p.type === 'string') {
				s.handlers.event({
					seq: num(p.seq), type: p.type, data: p.data,
					...(typeof p.terminal === 'string' ? { terminal: p.terminal } : {}),
					...(typeof p.machine === 'string' ? { machine: p.machine } : {}),
				});
			} else if (m.method === 'missed') s.handlers.missed(num(p.seq), Array.isArray(p.terminals) ? p.terminals : []);
		};
		call(c, 'events.subscribe', s.params, opts.requestTimeoutMs ?? 15_000, (r) => {
			// Synchronously with the reply: the channel's first frames may be right behind it.
			if (s.closed || s.conn !== c) return;
			const rec = isRecord(r) ? r : {};
			lastEventAt = clock.now();
			s.handlers.snapshot(num(rec.seq), Array.isArray(rec.terminals) ? rec.terminals : []);
			if (typeof rec.channel !== 'number') return;
			const channel = rec.channel;
			s.channel = channel;
			send(c, channel, HcFrameKind.Credit, u32(EVENTS_INITIAL_CREDIT));
			register(c, channel, {
				frame(kind, payload) {
					if (s.closed) return;
					lastEventAt = clock.now();
					if (kind === HcFrameKind.Data) {
						for (const line of splitter.push(payload)) {
							onLineIn(line);
							if (s.closed) return;
						}
						send(c, channel, HcFrameKind.Credit, u32(payload.length));
					} else if (kind === HcFrameKind.Close && s.conn === c) {
						// The core ended it: subscribe again.
						s.channel = null;
						release(c, channel);
						if (!s.closed && conn === c) startSub(s);
					}
				},
				ended() {},
			});
		}).catch((e: unknown) => {
			if (s.closed || conn !== c) return;
			log('warn', `events.subscribe failed: ${String(e)}`);
			if (!(e instanceof HcError && e.kind === 'disconnected')) abort(c, 'events.subscribe failed');
		});
	}

	// ---------- attach ----------

	function makeStream(c: Conn, rec: Record<string, unknown>): HcStream {
		const channel = num(rec.channel);
		type Ev = { t: 'data'; b: Uint8Array } | { t: 'resize'; cols: number; rows: number } | { t: 'close'; info: HcCloseInfo };
		let queue: Ev[] | null = [];
		let handlers: HcStreamHandlers | null = null;
		let done = false;
		const emit = (ev: Ev) => {
			if (done && ev.t !== 'close') return;
			if (!handlers) return void queue?.push(ev);
			if (ev.t === 'data') handlers.data(ev.b);
			else if (ev.t === 'resize') handlers.resize(ev.cols, ev.rows);
			else handlers.close(ev.info);
		};
		const finish = (info: HcCloseInfo) => {
			if (done) return;
			done = true;
			emit({ t: 'close', info });
		};
		register(c, channel, {
			frame(kind, payload) {
				if (done) return;
				if (kind === HcFrameKind.Data) emit({ t: 'data', b: payload });
				else if (kind === HcFrameKind.Resize && payload.length === 4) {
					const v = new DataView(payload.buffer, payload.byteOffset, 4);
					emit({ t: 'resize', cols: v.getUint16(0, true), rows: v.getUint16(2, true) });
				} else if (kind === HcFrameKind.Close) {
					c.channels.delete(channel);
					finish(closeInfo(payload));
				}
			},
			ended: () => finish({ reason: 'connection-lost' }),
		});
		const features = hello?.features ?? [];
		return {
			channel,
			automaticInput: rec.automatic_input === true && features.includes('automatic_input'),
			resizeNotifications: rec.resize_notifications === true,
			terminal: rec.terminal,
			listen(h) {
				if (handlers) throw new Error('listen() twice');
				handlers = h;
				const q = queue ?? [];
				queue = null;
				for (const ev of q) emit(ev);
			},
			send(kind, payload) {
				if (!done) send(c, channel, kind, payload);
			},
			credit(bytes) {
				if (!done && bytes > 0) send(c, channel, HcFrameKind.Credit, u32(bytes));
			},
			close() {
				if (done) return;
				done = true;
				handlers = null;
				queue = null;
				send(c, channel, HcFrameKind.Close);
				release(c, channel);
			},
		};
	}

	connect();

	return {
		get state() {
			return state;
		},
		get hello() {
			return hello;
		},
		onState(h) {
			stateHandlers.add(h);
			return () => void stateHandlers.delete(h);
		},
		async request<T>(method: string, params: Record<string, unknown> = {}, o: { timeoutMs?: number } = {}): Promise<T> {
			const c = openConn(method);
			return (await call(c, method, params, o.timeoutMs ?? opts.requestTimeoutMs ?? 15_000)) as T;
		},
		subscribe(params, handlers) {
			const s: Sub = { params, handlers, closed: false, channel: null, conn: null };
			subs.add(s);
			if (state === 'open') startSub(s);
			return {
				close() {
					if (s.closed) return;
					s.closed = true;
					subs.delete(s);
					if (s.conn && s.channel !== null) {
						send(s.conn, s.channel, HcFrameKind.Close);
						release(s.conn, s.channel);
					}
				},
			};
		},
		async attach(a) {
			const c = openConn('terminal.attach');
			let stream: HcStream | null = null;
			await call(c, 'terminal.attach', {
				terminal: a.terminal, cols: a.cols, rows: a.rows, observe: a.observe ?? false,
				history: a.history ?? 0, resize_notifications: a.resizeNotifications ?? false,
			}, opts.requestTimeoutMs ?? 15_000, (r) => {
				if (isRecord(r) && typeof r.channel === 'number') stream = makeStream(c, r);
			});
			if (!stream) throw new HcError('terminal.attach', 'error', 'herdr-core answered terminal.attach without a channel');
			return stream;
		},
		close() {
			if (state === 'closed') return;
			setState('closed');
			cancelRetry?.();
			cancelWatchdog?.();
			for (const s of subs) s.closed = true;
			subs.clear();
			const c = conn;
			if (!c) return;
			// End stdin; kill only if herdr-core is still there after the grace. Its exit cancels the kill, so a host
			// that closes its link does not wait out the grace to exit.
			const cancelKill = clock.after(CLOSE_GRACE_MS, () => { try { c.proc.kill(); } catch { /* gone */ } });
			c.proc.onExit(() => cancelKill());
			try { c.proc.end(); } catch { /* gone */ }
			ended(c, 'closed');
		},
	};
}

function closeInfo(payload: Uint8Array): HcCloseInfo {
	if (payload.length === 0) return { reason: 'closed' };
	const m = parse(text(payload));
	if (!m) return { reason: 'closed' };
	const sig = m.signal;
	return {
		reason: typeof m.reason === 'string' ? m.reason : 'closed',
		...('exit_code' in m ? { exitCode: typeof m.exit_code === 'number' ? m.exit_code : null } : {}),
		...('signal' in m ? { signal: sig == null ? null : String(sig) } : {}),
	};
}

function parse(s: string): Record<string, unknown> | null {
	try {
		const v: unknown = JSON.parse(s);
		return isRecord(v) ? v : null;
	} catch {
		return null;
	}
}

/** A plain line before framing: the hello reply, maybe behind a login banner on the same line. */
function parsePlain(line: string): Record<string, unknown> | null {
	const whole = parse(line);
	if (whole) return whole;
	let at = line.indexOf('{', 1);
	for (let i = 0; at >= 0 && i < 32; i++) {
		const m = parse(line.slice(at));
		if (m && (m.id !== undefined || m.method !== undefined)) return m;
		at = line.indexOf('{', at + 1);
	}
	return null;
}

export { HcFrameKind };
