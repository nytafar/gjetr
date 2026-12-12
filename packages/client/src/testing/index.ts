// Fakes for the client's seams (core).
import { LinkCore, type ClientLink, type ClientMessage, type HostMessage, type MediaAnswer, type MediaPlan, type MediaState } from '@gjetr-live/protocol';
import type { ClientConnect, MediaPeer } from '../callClient.ts';

/** The fake peer's offer SDP. The Kotlin FakeMediaPeer uses the same string (fixtures rely on it). */
export const FAKE_OFFER_SDP = 'v=0 fake-offer';

export interface FakeMediaPeer extends MediaPeer {
	readonly plan: MediaPlan | null;
	readonly answer: MediaAnswer | null;
	readonly muted: boolean;
	readonly closed: boolean;
	emit(s: MediaState): void;
}

export function fakeMediaPeer(): FakeMediaPeer {
	const handlers: Array<(s: MediaState) => void> = [];
	const p = {
		plan: null as MediaPlan | null,
		answer: null as MediaAnswer | null,
		muted: true,
		closed: false,
		async offer(plan: MediaPlan) {
			p.plan = plan;
			return { kind: 'webrtc' as const, sdp: FAKE_OFFER_SDP };
		},
		async accept(answer: MediaAnswer) {
			p.answer = answer;
		},
		setMuted(m: boolean) {
			p.muted = m;
		},
		onState(h: (s: MediaState) => void) {
			handlers.push(h);
		},
		close() {
			p.closed = true;
		},
		emit(s: MediaState) {
			for (const h of handlers) h(s);
		},
	};
	return p;
}

export interface FakeConnector {
	connect: ClientConnect;
	/** Whether connect() succeeds. */
	up: boolean;
	/** Messages the client sent, oldest first, across links. */
	readonly sent: ClientMessage[];
	/** Number of connect() attempts. */
	readonly attempts: number;
	deliver(m: HostMessage): void;
	/** Closes the current link from the host side and keeps connect() failing until up = true. */
	drop(): void;
	readonly connected: boolean;
}

export function fakeConnector(): FakeConnector {
	let current: LinkCore<HostMessage, ClientMessage> | null = null;
	const c = {
		up: true,
		sent: [] as ClientMessage[],
		attempts: 0,
		get connected() {
			return current !== null && !current.closed;
		},
		connect: async (): Promise<ClientLink> => {
			c.attempts++;
			if (!c.up) throw new Error('host unreachable');
			const link = new LinkCore<HostMessage, ClientMessage>(
				(m) => c.sent.push(JSON.parse(JSON.stringify(m)) as ClientMessage),
				() => {
					if (current === link) current = null;
				},
			);
			current = link;
			return link;
		},
		deliver(m: HostMessage) {
			if (!current) throw new Error('no link to deliver on');
			current.deliver(m);
		},
		drop() {
			c.up = false;
			const l = current;
			current = null;
			l?.ended({ reason: 'dropped' });
		},
	};
	return c;
}
