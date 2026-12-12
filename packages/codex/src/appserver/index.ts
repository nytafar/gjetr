// JSON-RPC client for `codex app-server` (design 02, 4.6). Core: no host APIs; time via Clock.
// Ported from Gjetr src/codex/rpc.ts (ours): no `jsonrpc` field, ids keep their type, unknown
// fields ignored. A server request without a handler gets -32601, or nothing with `unhandled: 'leave'`.
import type { Clock } from '@gjetr-live/protocol';

export interface ChannelEnd {
	reason: string;
	error?: Error;
}

/** A text message channel (one JSON value per message). */
export interface MessageChannel {
	/** False when the text did not go out (the channel is closing or closed); void counts as sent. */
	send(text: string): boolean | void;
	onMessage(h: (text: string) => void): void;
	onEnd(h: (end: ChannelEnd) => void): void;
	close(): void;
}

export class RpcCallError extends Error {
	readonly code: number;
	readonly data: unknown;
	readonly method: string;
	constructor(method: string, body: { code: number; message: string; data?: unknown }) {
		super(`${method}: ${body.message}`);
		this.name = 'RpcCallError';
		this.method = method;
		this.code = body.code;
		this.data = body.data;
	}
}
export class RpcTimeoutError extends Error {
	readonly method: string;
	constructor(method: string) {
		super(`${method}: no answer in time`);
		this.name = 'RpcTimeoutError';
		this.method = method;
	}
}
export class PeerClosedError extends Error {
	readonly method: string;
	readonly end: ChannelEnd;
	constructor(method: string, end: ChannelEnd) {
		super(`${method}: app-server connection ended (${end.reason})`);
		this.name = 'PeerClosedError';
		this.method = method;
		this.end = end;
	}
}

export interface ServerRequest {
	id: string | number;
	method: string;
	params: unknown;
}

/** Thrown from a server-request handler to answer with a JSON-RPC error. */
export class RpcReplyError extends Error {
	readonly code: number;
	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

export interface AppServer {
	request<R = unknown>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<R>;
	notify(method: string, params?: unknown): void;
	/** Subscribe to notifications of one method, or '*' for all. Returns unsubscribe. */
	on(method: string, h: (params: any, method: string) => void): () => void;
	/**
	 * Handles server requests. The handler returns the result (or a promise of it), throws
	 * RpcReplyError for an error reply, or returns undefined to leave it to the next handler.
	 * A request no handler answers gets -32601.
	 */
	onServerRequest(h: (req: ServerRequest) => unknown): () => void;
	onEnd(h: (end: ChannelEnd) => void): void;
	/** Answers a server request later (a request left unanswered, `unhandled: 'leave'`). False when it did not go out. */
	reply(id: string | number, result: unknown): boolean;
	replyError(id: string | number, code: number, message: string): void;
	readonly ended: boolean;
	close(): void;
}

export interface AppServerOptions {
	/**
	 * What a server request no handler answers gets: `error` (-32601, the default) or `leave`,
	 * which sends nothing; the owner answers with `reply` or never (design 05 B20).
	 */
	unhandled?: 'error' | 'leave';
}

export const DEFAULT_TIMEOUT_MS = 30_000;

export function createAppServer(channel: MessageChannel, clock: Clock, options: AppServerOptions = {}): AppServer {
	let nextId = 1;
	const pending = new Map<number, { method: string; resolve(v: unknown): void; reject(e: Error): void; cancel: () => void }>();
	const listeners = new Map<string, Set<(params: any, method: string) => void>>();
	const requestHandlers: Array<(req: ServerRequest) => unknown> = [];
	const endHandlers: Array<(end: ChannelEnd) => void> = [];
	let ended: ChannelEnd | null = null;

	const send = (obj: unknown): boolean => !ended && channel.send(JSON.stringify(obj)) !== false;

	async function answer(req: ServerRequest): Promise<void> {
		for (const h of requestHandlers) {
			try {
				const r = await h(req);
				if (r !== undefined) return void send({ id: req.id, result: r });
			} catch (e) {
				if (e instanceof RpcReplyError) return void send({ id: req.id, error: { code: e.code, message: e.message } });
				return void send({ id: req.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
			}
		}
		if (options.unhandled !== 'leave') send({ id: req.id, error: { code: -32601, message: `method not supported: ${req.method}` } });
	}

	channel.onMessage((text) => {
		if (ended) return;
		let msg: Record<string, unknown>;
		try {
			msg = JSON.parse(text) as Record<string, unknown>;
		} catch {
			return;
		}
		if (typeof msg !== 'object' || msg === null) return;
		const id = msg.id;
		if (typeof msg.method === 'string') {
			if (typeof id === 'string' || typeof id === 'number') {
				void answer({ id, method: msg.method, params: msg.params });
				return;
			}
			for (const key of [msg.method, '*']) {
				const set = listeners.get(key);
				if (set) for (const h of [...set]) h(msg.params, msg.method);
			}
			return;
		}
		if (typeof id === 'number') {
			const p = pending.get(id);
			if (!p) return;
			pending.delete(id);
			p.cancel();
			if (msg.error && typeof msg.error === 'object') {
				const e = msg.error as { code?: unknown; message?: unknown; data?: unknown };
				p.reject(new RpcCallError(p.method, { code: typeof e.code === 'number' ? e.code : 0, message: typeof e.message === 'string' ? e.message : 'error', data: e.data }));
			} else p.resolve(msg.result);
		}
	});

	function finish(end: ChannelEnd): void {
		if (ended) return;
		ended = end;
		for (const [, p] of pending) {
			p.cancel();
			p.reject(new PeerClosedError(p.method, end));
		}
		pending.clear();
		for (const h of endHandlers) h(end);
	}
	channel.onEnd(finish);

	return {
		get ended() {
			return ended !== null;
		},
		request<R>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<R> {
			if (ended) return Promise.reject(new PeerClosedError(method, ended));
			const id = nextId++;
			return new Promise<R>((resolve, reject) => {
				const cancel = clock.after(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
					if (pending.delete(id)) reject(new RpcTimeoutError(method));
				});
				pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, cancel });
				send(params === undefined ? { id, method } : { id, method, params });
			});
		},
		notify(method, params) {
			if (!ended) send(params === undefined ? { method } : { method, params });
		},
		on(method, h) {
			let set = listeners.get(method);
			if (!set) listeners.set(method, (set = new Set()));
			set.add(h);
			return () => set.delete(h);
		},
		onServerRequest(h) {
			requestHandlers.push(h);
			return () => {
				const i = requestHandlers.indexOf(h);
				if (i >= 0) requestHandlers.splice(i, 1);
			};
		},
		onEnd(h) {
			if (ended) h(ended);
			else endHandlers.push(h);
		},
		reply(id, result) {
			return send({ id, result });
		},
		replyError(id, code, message) {
			if (!ended) send({ id, error: { code, message } });
		},
		close() {
			channel.close();
			finish({ reason: 'closed' });
		},
	};
}

export interface ConnectOptions extends AppServerOptions {
	client: { name: string; title?: string; version: string };
	clock: Clock;
}

/** Opens a channel, performs `initialize` (experimentalApi on) + `initialized`. */
export async function connectAppServer(open: () => Promise<MessageChannel>, opts: ConnectOptions): Promise<AppServer> {
	const server = createAppServer(await open(), opts.clock, opts.unhandled ? { unhandled: opts.unhandled } : {});
	await server.request('initialize', {
		clientInfo: { name: opts.client.name, title: opts.client.title ?? opts.client.name, version: opts.client.version },
		capabilities: { experimentalApi: true },
	});
	server.notify('initialized', {});
	return server;
}
