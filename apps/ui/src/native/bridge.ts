// The bridge between the phone app and the native view (design 07, F2), version 1.
//
// The app holds the one link to the host (`:core`), so the page has no socket of its own: the app passes on
// the session's protocol 3 subscription (`sub`: `sub.snap`, `sub.patch`, `sub.end`, as the host sent them)
// and a few small facts the subscription does not carry (the session's phase, the terminal's attention, the
// link); the page sends back what the reader did, as protocol 3 requests in a `req` (live.ts,
// `SessionRequests`) and a few messages of the bridge's own (`ready`, `resync`, `terminal`, `markdown`).
// Every request carries an `id` and gets one `reply`.
//
// On Android the transport is `WebViewCompat.addWebMessageListener`: the app injects `window.gjetrBridge`
// for its own origin only, the page talks first (`ready`), and the app answers on that channel. The app's
// side is `android/app-phone/.../hybrid/SessionBridge.kt` and `SessionBridge3.kt`; both sides are checked against
// `fixtures/bridge` (apps/ui/src/native/live.test.ts and hostSession3.test.ts; SessionBridgeTest.kt and
// SessionBridge3Test.kt).
import type { HostMessage } from '@gjetr-live/protocol';
import type { WaitingAnswer } from '@gjetr-live/conversation';
import type { SubMessage } from './hostSession3';

export type SessionAnswered = Extract<HostMessage, { t: 'session.answered' }>;

export const BRIDGE_VERSION = 1;

/** Where the app's handle on the session is (`:core` `SessionPhase`). */
export type SessionPhase = 'opening' | 'live' | 'waiting' | 'closed' | 'failed';
export type Attention = 'blocked' | 'done' | 'working' | 'idle';

/** App → page. */
export type AppMessage =
	| { v: 1; t: 'state'; phase: SessionPhase; code?: string; message?: string; loadingEarlier?: boolean }
	/** The terminal as the workspace has it: attention null while it is not in the workspace. link: the host link is up. */
	| { v: 1; t: 'term'; attention: Attention | null; link: boolean; name?: string }
	| { v: 1; t: 'markdown.closed' }
	/** The system's Back while the page said an overlay is open (the image viewer): close it. */
	| { v: 1; t: 'back' }
	/** Another agent's turn just ended: read aloud when every agent is (design 12). */
	| { v: 1; t: 'finished'; addr: string; name: string }
	/** Protocol 3: the session subscription's messages, as the host sent them (hostSession3.ts reads them). */
	| { v: 1; t: 'sub'; m: SubMessage }
	/** `body`: protocol 3's answer to a `req`, as the host sent it. */
	| { v: 1; t: 'reply'; id: string; ok: true; answered?: SessionAnswered; body?: unknown }
	| { v: 1; t: 'reply'; id: string; ok: false; code: string; message: string };

/** What `session.queue` takes (protocol v1). */
export type QueueAction = 'edit' | 'discard' | 'send-now' | 'retry' | 'send-anyway';

/**
 * Page → app. `prompt`, `answer`, `interrupt`, `queue`, `setting` and `earlier` are what the senders ask for;
 * `SessionRequests` (live.ts) sends each as protocol 3's request in a `req`.
 */
export type PageMessage =
	| { v: 1; t: 'ready' }
	/** The page lost the rev chain: send the session as the app holds it now. */
	| { v: 1; t: 'resync' }
	/** `queue`: held in the host's queue, sent when the agent is at rest (ADR-0010). */
	| { v: 1; t: 'prompt'; id: string; promptId: string; text: string; when: 'now' | 'steer' | 'queue' }
	| { v: 1; t: 'answer'; id: string; requestId: string; answer: WaitingAnswer }
	| { v: 1; t: 'interrupt'; id: string }
	/** An action on a row of the host's queue, or on a prompt of this page's that was not confirmed. */
	| { v: 1; t: 'queue'; id: string; promptId: string; action: QueueAction }
	| { v: 1; t: 'setting'; id: string; setting: 'model' | 'effort' | 'mode'; value: string }
	| { v: 1; t: 'earlier'; id: string }
	/** "Open in terminal": the app switches this agent to its terminal. */
	| { v: 1; t: 'terminal' }
	| { v: 1; t: 'markdown'; sessionKey: string; reference: string }
	/** An overlay over the session opened or closed (the image viewer): the app's Back closes it while open. */
	| { v: 1; t: 'overlay'; open: boolean }
	/** Protocol 3: a page's request (design 11, section 5: v1's request without `v` and `reqId`), sent as it is. */
	| { v: 1; t: 'req'; id: string; body: { t: string } & Record<string, unknown> }
	/** A speech service's HTTP request, made by the app from the phone (design 12: no CORS in the way). */
	| { v: 1; t: 'http'; id: string; body: { url: string; method: string; headers: Record<string, string>; body?: string; contentType?: string; binary?: boolean } };

type Request = Extract<PageMessage, { id: string }>;
export type RequestBody = Request extends infer R ? (R extends Request ? Omit<R, 'v' | 'id'> : never) : never;

export type Reply = AppMessage & { t: 'reply'; ok: true };

/** What sends the page's requests: the bridge itself, or `SessionRequests` over it. */
export interface Requester {
	request(body: RequestBody): Promise<Reply>;
}

/** What a page sees of the injected object (the app's `addWebMessageListener`, or a test's fake). */
export interface BridgePort {
	postMessage(message: string): void;
	onmessage: ((event: { data: unknown }) => void) | null;
}

/** A failed request: the host's error code (`busy`, `request-gone`, ...) or the app's (`not-open`, `timeout`). */
export class BridgeError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message || code);
		this.name = 'BridgeError';
	}
}

const TIMEOUT_MS = 20_000;
const KNOWN_APP = new Set(['state', 'term', 'reply', 'markdown.closed', 'back', 'sub', 'finished']);

/** Reads one message from the app; null for anything that is not a v1 message this page knows. */
export function parseAppMessage(data: unknown): AppMessage | null {
	let value: unknown = data;
	if (typeof data === 'string') {
		try {
			value = JSON.parse(data);
		} catch {
			return null;
		}
	}
	if (typeof value !== 'object' || value === null) return null;
	const m = value as { v?: unknown; t?: unknown };
	if (m.v !== BRIDGE_VERSION || typeof m.t !== 'string' || !KNOWN_APP.has(m.t)) return null;
	return value as AppMessage;
}

/** The page's end: sends what the reader did, matches replies to requests, and hands the rest on. */
export class BridgeClient {
	private next = 0;
	/** This document's own: a reply meant for the page before a reload (a theme change) cannot answer this one's. */
	private readonly page = Math.random().toString(36).slice(2, 8);
	private readonly pending = new Map<string, { resolve: (m: AppMessage & { t: 'reply' }) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

	constructor(
		private readonly port: BridgePort,
		private readonly onMessage: (m: Exclude<AppMessage, { t: 'reply' }>) => void,
		private readonly timeoutMs = TIMEOUT_MS,
	) {
		port.onmessage = (event) => this.receive(event.data);
	}

	/** Says the page is up; the app answers with the session as it holds it. */
	ready(): void {
		this.post({ v: 1, t: 'ready' });
	}

	post(message: PageMessage): void {
		this.port.postMessage(JSON.stringify(message));
	}

	/** Sends a request and waits for its reply (`timeoutMs`, for one that takes long); rejects with a {@link BridgeError}. */
	request(body: RequestBody, timeoutMs = this.timeoutMs): Promise<Reply> {
		const id = `w${this.page}-${++this.next}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new BridgeError('timeout', 'The app did not answer.'));
			}, timeoutMs);
			this.pending.set(id, {
				resolve: (reply) => (reply.ok ? resolve(reply) : reject(new BridgeError(reply.code, reply.message))),
				reject,
				timer,
			});
			this.post({ v: 1, ...body, id } as PageMessage);
		});
	}

	private receive(data: unknown): void {
		const m = parseAppMessage(data);
		if (!m) return;
		if (m.t !== 'reply') {
			this.onMessage(m);
			return;
		}
		const waiting = this.pending.get(m.id);
		if (!waiting) return;
		this.pending.delete(m.id);
		clearTimeout(waiting.timer);
		waiting.resolve(m);
	}
}
