import type { ClientMessage, HostMessage } from './messages.ts';

export interface LinkEnd {
	reason: string;
	error?: Error;
}

/**
 * One duplex connection carrying protocol messages in order.
 * - `send` after close is a no-op.
 * - `onClose` fires exactly once, also when the local side closes.
 * Messages are delivered asynchronously, never re-entrantly inside `send`.
 */
export interface Link<In, Out> {
	send(msg: Out): void;
	onMessage(h: (msg: In) => void): void;
	onClose(h: (end: LinkEnd) => void): void;
	close(reason?: string): void;
}

export type ServerLink = Link<ClientMessage, HostMessage>;
export type ClientLink = Link<HostMessage, ClientMessage>;

/**
 * Building block for Link adapters: buffers messages until a handler is attached,
 * guarantees one close, and drops sends after close.
 */
export class LinkCore<In, Out> implements Link<In, Out> {
	#handlers: Array<(msg: In) => void> = [];
	#closeHandlers: Array<(end: LinkEnd) => void> = [];
	#buffer: In[] = [];
	#closed: LinkEnd | null = null;
	readonly #out: (msg: Out) => void;
	readonly #onLocalClose: (reason: string) => void;

	constructor(out: (msg: Out) => void, onLocalClose: (reason: string) => void) {
		this.#out = out;
		this.#onLocalClose = onLocalClose;
	}

	get closed(): boolean {
		return this.#closed !== null;
	}

	send(msg: Out): void {
		if (this.#closed) return;
		this.#out(msg);
	}

	onMessage(h: (msg: In) => void): void {
		this.#handlers.push(h);
		if (this.#buffer.length > 0) {
			const buffered = this.#buffer;
			this.#buffer = [];
			for (const m of buffered) this.#dispatch(m);
		}
	}

	onClose(h: (end: LinkEnd) => void): void {
		if (this.#closed) {
			const end = this.#closed;
			defer(() => h(end));
			return;
		}
		this.#closeHandlers.push(h);
	}

	close(reason = 'closed'): void {
		if (this.#closed) return;
		this.#onLocalClose(reason);
		this.ended({ reason });
	}

	/** Called by the adapter when a message arrives. */
	deliver(msg: In): void {
		if (this.#closed) return;
		if (this.#handlers.length === 0) this.#buffer.push(msg);
		else this.#dispatch(msg);
	}

	/** Called by the adapter when the connection is gone. */
	ended(end: LinkEnd): void {
		if (this.#closed) return;
		this.#closed = end;
		const hs = this.#closeHandlers;
		this.#closeHandlers = [];
		for (const h of hs) h(end);
	}

	#dispatch(msg: In): void {
		for (const h of this.#handlers) h(msg);
	}
}

/** Runs fn on the microtask queue (no host globals needed). */
export function defer(fn: () => void): void {
	void Promise.resolve().then(fn);
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** In-process link pair without serialization. Delivery is asynchronous (microtask). */
export function linkPair(): { server: ServerLink; client: ClientLink } {
	let server!: LinkCore<ClientMessage, HostMessage>;
	let client!: LinkCore<HostMessage, ClientMessage>;
	server = new LinkCore<ClientMessage, HostMessage>(
		(msg) => { const copy = clone(msg); defer(() => client.deliver(copy)); },
		(reason) => defer(() => client.ended({ reason })),
	);
	client = new LinkCore<HostMessage, ClientMessage>(
		(msg) => { const copy = clone(msg); defer(() => server.deliver(copy)); },
		(reason) => defer(() => server.ended({ reason })),
	);
	return { server, client };
}
