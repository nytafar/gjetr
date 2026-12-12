// A fake herdr-core behind HcSpawn: speaks the real wire (plain hello, then frames) with an
// in-memory model of terminals, documents and machines, and replays recorded attach streams under
// credit. Tests drive it (emit, kill, inspect what was written); the fake host runs on it.
// No Node: output is delivered on the microtask queue, paced replay on a Clock.
import type { Clock } from '@gjetr-live/protocol';
import type { HcProcess, HcSpawn } from '../client.ts';
import { encodeHcFrame, HcFrameDecoder, HcFrameKind, readU32, text, u32, utf8 } from '../frames.ts';

/** One frame of a recorded attach stream; `atMs` is its time since the attach reply. */
export interface RecordedFrame {
	kind: number;
	payload: Uint8Array;
	atMs?: number;
}

export interface FakeCoreOptions {
	terminals?: Array<Record<string, unknown>>;
	docs?: Record<string, unknown>;
	/** `terminal.list` machines (MachineView). */
	machines?: Array<Record<string, unknown>>;
	/** Attach replays by terminal address. A terminal without one attaches to an empty stream. */
	recordings?: Record<string, RecordedFrame[]>;
	/** hello.features (default automatic_input, resize_notifications). */
	features?: string[];
	/** With a clock, recordings play at their recorded pace (scaled by `pace`) instead of at once. */
	clock?: Clock;
	pace?: number;
	/** Loop a paced recording after a pause of this many ms (fake host); default no loop. */
	loopAfterMs?: number;
	/** Echo DATA typed into an attach stream back to it (fake host: typing shows). */
	echo?: boolean;
	/** Never answer hello (tests of the hello limit). */
	silent?: boolean;
	version?: string;
}

export interface FakeCore {
	spawn: HcSpawn;
	readonly terminals: Map<string, Record<string, unknown>>;
	readonly docs: Map<string, { value: unknown; version: number }>;
	machines: Array<Record<string, unknown>>;
	/** Every terminal.label call, in order. */
	readonly labelWrites: Array<{ terminal: string; labels: Record<string, string> }>;
	/** Frames clients sent on attach channels (DATA, RESIZE, FOCUS, AUTOMATIC_INPUT, CLOSE). */
	readonly input: Array<{ terminal: string; kind: number; payload: Uint8Array }>;
	/** Credit granted per attached terminal, summed. */
	readonly credited: Map<string, number>;
	/** Every request by method, in order. */
	readonly calls: Array<{ method: string; params: Record<string, unknown> }>;
	/** Processes spawned so far. */
	spawns(): number;
	/** Emits an event to subscribers and applies it to the model. */
	emit(type: string, terminal: string | undefined, data: unknown, extra?: Record<string, unknown>): void;
	setDoc(name: string, value: unknown): void;
	/** Sends `missed` with a fresh snapshot. */
	missed(): void;
	heartbeat(): void;
	/** The current process exits (a crashed or restarted core). */
	kill(): void;
	/** Writes `bytes` as DATA to every stream attached to `terminal` (under credit). */
	write(terminal: string, bytes: Uint8Array | string): void;
	/** Ends attach streams of `terminal` with a CLOSE reason. */
	closeStreams(terminal: string, reason: Record<string, unknown>): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const defer = (fn: () => void) => void Promise.resolve().then(fn);
const INITIAL_CREDIT = 256 * 1024;

interface Stream {
	channel: number;
	terminal: string;
	credit: number;
	queue: Array<{ kind: number; payload: Uint8Array }>;
	closed: boolean;
	cancel: Array<() => void>;
}

interface Proc extends HcProcess {
	send(bytes: Uint8Array): void;
	exit(code: number | null): void;
	subs: Array<{ channel: number; params: Record<string, unknown> }>;
	streams: Map<number, Stream>;
	channels: number;
	dead: boolean;
}

export function fakeCore(opts: FakeCoreOptions = {}): FakeCore {
	const terminals = new Map<string, Record<string, unknown>>();
	for (const t of opts.terminals ?? []) terminals.set(String(t.address), structuredCloneish(t));
	const docs = new Map<string, { value: unknown; version: number }>();
	for (const [k, v] of Object.entries(opts.docs ?? {})) docs.set(k, { value: v, version: 1 });
	let seq = 100;
	let spawned = 0;
	const procs = new Set<Proc>();
	const core: FakeCore = {
		spawn,
		terminals,
		docs,
		machines: opts.machines ?? [],
		labelWrites: [],
		input: [],
		credited: new Map(),
		calls: [],
		spawns: () => spawned,
		emit(type, terminal, data, extra = {}) {
			seq++;
			apply(type, terminal, data);
			const params = { seq, type, ...(terminal ? { terminal } : {}), data, ...extra };
			for (const p of procs) for (const s of p.subs) notify(p, s.channel, 'event', params);
		},
		setDoc(name, value) {
			const d = docs.get(name);
			const version = (d?.version ?? 0) + 1;
			docs.set(name, { value, version });
			core.emit('doc', undefined, { name, version });
		},
		missed() {
			seq++;
			for (const p of procs) for (const s of p.subs) notify(p, s.channel, 'missed', { seq, terminals: [...terminals.values()] });
		},
		heartbeat() {
			for (const p of procs) for (const s of p.subs) notify(p, s.channel, 'heartbeat', { seq });
		},
		kill() {
			for (const p of [...procs]) p.exit(1);
		},
		write(terminal, bytes) {
			const b = typeof bytes === 'string' ? utf8(bytes) : bytes;
			for (const p of procs) for (const st of p.streams.values()) if (st.terminal === terminal) push(p, st, HcFrameKind.Data, b);
		},
		closeStreams(terminal, reason) {
			for (const p of procs) {
				for (const st of [...p.streams.values()]) {
					if (st.terminal !== terminal) continue;
					endStream(p, st);
					p.send(encodeHcFrame(st.channel, HcFrameKind.Close, JSON.stringify(reason)));
				}
			}
		},
	};

	function apply(type: string, addr: string | undefined, data: unknown): void {
		const d = isRecord(data) ? data : {};
		if (!addr) return;
		if (type === 'created' || type === 'restarted') return void terminals.set(addr, structuredCloneish(d));
		if (type === 'removed') return void terminals.delete(addr);
		const t = terminals.get(addr);
		if (!t) return;
		if (type === 'status') Object.assign(t, d);
		else if (type === 'turn') t.turn = d.turn;
		else if (type === 'title') t.title = d.title;
		else if (type === 'labels') t.labels = d.labels;
		else if (type === 'size') Object.assign(t, { cols: d.cols, rows: d.rows });
		else if (type === 'finished') Object.assign(t, d, { state: 'finished', foreground: null });
		else if (type === 'foreground') t.foreground = data;
	}

	function notify(p: Proc, channel: number, method: string, params: unknown): void {
		p.send(encodeHcFrame(channel, HcFrameKind.Data, JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'));
	}

	function push(p: Proc, st: Stream, kind: number, payload: Uint8Array): void {
		if (st.closed) return;
		st.queue.push({ kind, payload });
		drain(p, st);
	}

	function drain(p: Proc, st: Stream): void {
		while (st.queue.length > 0 && !st.closed) {
			const f = st.queue[0]!;
			// DATA needs credit; RESIZE and the rest do not.
			if (f.kind === HcFrameKind.Data && f.payload.length > st.credit) return;
			st.queue.shift();
			if (f.kind === HcFrameKind.Data) st.credit -= f.payload.length;
			p.send(encodeHcFrame(st.channel, f.kind, f.payload));
		}
	}

	function endStream(p: Proc, st: Stream): void {
		st.closed = true;
		for (const c of st.cancel) c();
		p.streams.delete(st.channel);
	}

	function replay(p: Proc, st: Stream): void {
		const frames = opts.recordings?.[st.terminal] ?? [];
		const clock = opts.clock;
		if (!clock) {
			for (const f of frames) push(p, st, f.kind, f.payload);
			return;
		}
		const pace = opts.pace ?? 1;
		const play = (offset: number) => {
			let last = 0;
			for (const f of frames) {
				last = Math.max(last, (f.atMs ?? 0) / pace);
				st.cancel.push(clock.after(offset + (f.atMs ?? 0) / pace, () => push(p, st, f.kind, f.payload)));
			}
			if (opts.loopAfterMs !== undefined && frames.length > 0) {
				// Each loop starts on a clean screen; the first paint of the recording repaints it.
				st.cancel.push(clock.after(offset + last + opts.loopAfterMs, () => {
					st.cancel = [];
					push(p, st, HcFrameKind.Data, utf8('\x1b[H\x1b[2J'));
					play(0);
				}));
			}
		};
		play(0);
	}

	function handle(p: Proc, msg: Record<string, unknown>): void {
		const id = msg.id;
		const method = String(msg.method ?? '');
		const params = isRecord(msg.params) ? msg.params : {};
		core.calls.push({ method, params });
		const reply = (result: unknown) => p.send(encodeHcFrame(0, HcFrameKind.Data, JSON.stringify({ jsonrpc: '2.0', id, result })));
		const fail = (kind: string, message: string) =>
			p.send(encodeHcFrame(0, HcFrameKind.Data, JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message, data: { kind, hint: '' } } })));
		const find = (addr: unknown) => (typeof addr === 'string' ? terminals.get(addr) : undefined);
		switch (method) {
			case 'events.subscribe': {
				const channel = nextChannel(p);
				p.subs.push({ channel, params });
				reply({ seq, terminals: [...terminals.values()], channel });
				return;
			}
			case 'terminal.list':
				return reply({ terminals: [...terminals.values()], hidden_finished: 0, machines: core.machines });
			case 'terminal.get': {
				const t = find(params.terminal);
				return t ? reply(t) : fail('not_found', `no terminal ${String(params.terminal)}`);
			}
			case 'doc.get': {
				const d = docs.get(String(params.name));
				return reply({ value: d?.value ?? null, version: d?.version ?? 0 });
			}
			case 'terminal.label': {
				const t = find(params.terminal);
				if (!t) return fail('not_found', `no terminal ${String(params.terminal)}`);
				const set = (isRecord(params.labels) ? params.labels : {}) as Record<string, string>;
				core.labelWrites.push({ terminal: String(params.terminal), labels: { ...set } });
				const labels = { ...(isRecord(t.labels) ? (t.labels as Record<string, string>) : {}) };
				for (const [k, v] of Object.entries(set)) {
					if (v === '') delete labels[k];
					else labels[k] = v;
				}
				reply({ labels });
				core.emit('labels', String(params.terminal), { labels });
				return;
			}
			case 'terminal.attach': {
				const t = find(params.terminal);
				if (!t) return fail('not_found', `no terminal ${String(params.terminal)}`);
				if (t.state === 'finished') return fail('unavailable', `${String(params.terminal)} has finished`);
				const channel = nextChannel(p);
				const st: Stream = { channel, terminal: String(params.terminal), credit: INITIAL_CREDIT, queue: [], closed: false, cancel: [] };
				p.streams.set(channel, st);
				const observe = params.observe === true;
				reply({ channel, terminal: t, automatic_input: true, resize_notifications: observe && params.resize_notifications === true });
				if (!observe && typeof params.cols === 'number') Object.assign(t, { cols: params.cols, rows: params.rows });
				replay(p, st);
				return;
			}
			default:
				return fail('unknown_method', `unknown method ${method}`);
		}
	}

	/** Channels are numbered from 1 per connection, as the core does. */
	function nextChannel(p: Proc): number {
		return ++p.channels;
	}

	function spawn(): HcProcess {
		spawned++;
		const out: Array<(b: Uint8Array) => void> = [];
		const exits: Array<(e: { code: number | null; signal: string | null }) => void> = [];
		let helloDone = false;
		const p: Proc = {
			subs: [],
			streams: new Map(),
			channels: 0,
			dead: false,
			send(bytes: Uint8Array) {
				if (p.dead) return;
				defer(() => { if (!p.dead) for (const h of out) h(bytes); });
			},
			exit(code: number | null) {
				if (p.dead) return;
				p.dead = true;
				procs.delete(p);
				for (const st of p.streams.values()) for (const c of st.cancel) c();
				defer(() => { for (const h of exits) h({ code, signal: null }); });
			},
			write(data: Uint8Array) {
				if (p.dead) return;
				decoder.push(data);
			},
			end() { p.exit(0); },
			kill() { p.exit(null); },
			onStdout(h: (b: Uint8Array) => void) { out.push(h); },
			onStderr() {},
			onExit(h: (e: { code: number | null; signal: string | null }) => void) { exits.push(h); },
		};
		const decoder = new HcFrameDecoder({
			line(l) {
				if (helloDone || opts.silent) return;
				const m = JSON.parse(l) as Record<string, unknown>;
				helloDone = true;
				decoder.startFrames();
				const result = { generation: 1, version: opts.version ?? '0.1.21-fake', core: { id: 'fake-core', name: 'fake' }, framed: true, methods: [], features: opts.features ?? ['automatic_input', 'resize_notifications'] };
				p.send(utf8(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n'));
			},
			frame(f) {
				if (f.channel === 0) return handle(p, JSON.parse(text(f.payload)) as Record<string, unknown>);
				const st = p.streams.get(f.channel);
				if (st) {
					if (f.kind === HcFrameKind.Credit) {
						const n = readU32(f.payload) ?? 0;
						st.credit += n;
						core.credited.set(st.terminal, (core.credited.get(st.terminal) ?? 0) + n);
						drain(p, st);
						return;
					}
					core.input.push({ terminal: st.terminal, kind: f.kind, payload: f.payload });
					if (f.kind === HcFrameKind.Close) {
						endStream(p, st);
						p.send(encodeHcFrame(f.channel, HcFrameKind.Close));
					} else if (f.kind === HcFrameKind.Data && opts.echo) push(p, st, HcFrameKind.Data, f.payload);
					return;
				}
				const sub = p.subs.findIndex((s) => s.channel === f.channel);
				if (sub >= 0 && f.kind === HcFrameKind.Close) {
					p.subs.splice(sub, 1);
					p.send(encodeHcFrame(f.channel, HcFrameKind.Close));
				}
			},
			error() { p.exit(2); },
		});
		procs.add(p);
		return p;
	}

	return core;
}

/** Parses a recording file: hc frames (`[channel u32][kind u8][len u32][payload]`), any channel. */
export function parseRecording(bytes: Uint8Array, timesMs?: number[]): RecordedFrame[] {
	const frames: RecordedFrame[] = [];
	const d = new HcFrameDecoder({ line() {}, frame: (f) => frames.push({ kind: f.kind, payload: f.payload }), error() {} });
	d.startFrames();
	d.push(bytes);
	if (timesMs) frames.forEach((f, i) => (f.atMs = timesMs[i] ?? timesMs.at(-1) ?? 0));
	return frames;
}

export { u32 };

function structuredCloneish<T>(v: T): T {
	return JSON.parse(JSON.stringify(v)) as T;
}
