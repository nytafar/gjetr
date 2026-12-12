// CallClient: the client side of wire protocol v1 (design 02, 4.8). Core: no host APIs.
// The Kotlin CallClient in android/core implements the same behaviour; both are checked
// against fixtures/client-scenarios.
import {
	clientMessage,
	PROTOCOL,
	type Clock,
	type Device,
	type ClientBody,
	type ClientLink,
	type HostMessage,
	type LineInfo,
	type MediaAnswer,
	type MediaOffer,
	type MediaPlan,
	type MediaState,
} from '@gjetr-live/protocol';

export interface MediaPeer {
	/** Mic (muted), peer, the plan's data channels before the offer, full ICE gathering. */
	offer(plan: MediaPlan): Promise<MediaOffer>;
	/** Sets the answer; the mic opens when the state becomes 'connected'. */
	accept(answer: MediaAnswer): Promise<void>;
	setMuted(muted: boolean): void;
	/** On hold: mic and playback shut, independent of setMuted. Optional: peers without it only get the mic muted. */
	setHeld?(held: boolean): void;
	onState(h: (s: MediaState) => void): void;
	close(): void;
}

export type ClientConnect = (endpoint: string, device: Pick<Device, 'kind' | 'name'>) => Promise<ClientLink>;

export type CallPhase = 'starting' | 'connecting' | 'active';

export interface ClientState {
	link: 'down' | 'connecting' | 'up';
	host: { id: string; name: string; version: string } | null;
	lines: LineInfo[];
	call: { callId: string; lineId: string; phase: CallPhase; muted: boolean; held: boolean } | null;
	captions: Array<{ lineId: string; role: 'user' | 'assistant'; text: string; final: boolean }>;
	attention: Array<{ lineId: string; text: string; delegationId?: string }>;
	lastError: { code: string; message: string } | null;
}

export interface CallClient {
	readonly state: ClientState;
	subscribe(h: (s: ClientState) => void): () => void;
	dial(lineId: string): Promise<void>;
	hangUp(): Promise<void>;
	setMuted(muted: boolean): void;
	/** Puts the call on hold (mic and playback shut; the host keeps results unheard) or takes it off. */
	setHeld(held: boolean): void;
	sendText(lineId: string, text: string): Promise<void>;
	/** Tells the host these results on the line were read, so the voice won't read them out. */
	markHeard(lineId: string, delegationIds: string[]): Promise<void>;
	dispose(): void;
}

export interface CallClientDeps {
	endpoint: string;
	device: Pick<Device, 'kind' | 'name'>;
	connect: ClientConnect;
	media: () => MediaPeer;
	clock: Clock;
	app: { name: string; version: string };
	newId?: () => string;
}

export const RECONNECT_DELAYS_MS = [1000, 2000, 5000];
export const MAX_CAPTIONS = 20;

const randomId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function createCallClient(deps: CallClientDeps): CallClient {
	const newId = deps.newId ?? randomId;
	let state: ClientState = { link: 'down', host: null, lines: [], call: null, captions: [], attention: [], lastError: null };
	const subs = new Set<(s: ClientState) => void>();
	let link: ClientLink | null = null;
	let ready = false;
	let plan: MediaPlan | null = null;
	let graceMs = 30_000;
	let media: MediaPeer | null = null;
	let attempt = 0;
	let cancelRetry: (() => void) | null = null;
	let cancelGrace: (() => void) | null = null;
	let disposed = false;
	let mediaGen = 0;

	function set(patch: Partial<ClientState>): void {
		state = { ...state, ...patch };
		for (const s of subs) s(state);
	}
	function send(body: ClientBody): void {
		if (link && ready) link.send(clientMessage(body));
	}

	// ---------- link ----------

	function open(): void {
		if (disposed) return;
		set({ link: 'connecting' });
		deps.connect(deps.endpoint, deps.device).then(
			(l) => {
				if (disposed) return l.close('disposed');
				link = l;
				ready = false;
				l.onMessage(onMessage);
				l.onClose(() => {
					if (link !== l) return;
					link = null;
					ready = false;
					set({ link: 'down' });
					if (state.call) startGrace();
					scheduleRetry();
				});
				l.send(clientMessage({ t: 'hello', protocols: [PROTOCOL], app: deps.app }));
			},
			() => {
				set({ link: 'down' });
				scheduleRetry();
			},
		);
	}

	function scheduleRetry(): void {
		if (disposed) return;
		cancelRetry?.();
		const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
		attempt++;
		cancelRetry = deps.clock.after(delay, () => {
			cancelRetry = null;
			open();
		});
	}

	function startGrace(): void {
		cancelGrace?.();
		cancelGrace = deps.clock.after(graceMs, () => {
			cancelGrace = null;
			if (!ready && state.call) endLocally({ code: 'link-lost', message: 'lost the host' });
		});
	}

	// ---------- calls ----------

	function endLocally(error: ClientState['lastError']): void {
		mediaGen++;
		media?.close();
		media = null;
		set({ call: null, ...(error ? { lastError: error } : {}) });
	}

	function onMessage(m: HostMessage): void {
		switch (m.t) {
			case 'welcome': {
				ready = true;
				attempt = 0;
				plan = m.mediaPlan;
				graceMs = m.limits.linkGraceMs;
				cancelGrace?.();
				cancelGrace = null;
				const mine = state.call;
				set({ link: 'up', host: m.host, lines: m.snapshot.lines });
				if (mine && mine.phase !== 'starting' && !m.snapshot.calls.some((c) => c.callId === mine.callId)) {
					endLocally({ code: 'call-gone', message: 'the call ended while the link was down' });
				}
				return;
			}
			case 'snapshot':
				set({ lines: m.snapshot.lines });
				return;
			case 'lines':
				set({ lines: m.lines });
				return;
			case 'call.accepted': {
				const call = state.call;
				if (!call || call.callId !== m.callId || call.phase !== 'starting' || !media) return; // duplicate or stale
				set({ call: { ...call, phase: 'connecting' } });
				media.accept(m.media).catch((e: unknown) => {
					send({ t: 'call.state', callId: call.callId, media: 'failed' });
					endLocally({ code: 'bad-media', message: e instanceof Error ? e.message : String(e) });
				});
				return;
			}
			case 'call.rejected':
				if (state.call?.callId === m.callId) endLocally({ code: m.code, message: m.message });
				return;
			case 'call.ended':
				if (state.call?.callId === m.callId) endLocally(m.reason === 'hangup' ? null : { code: m.reason, message: m.message ?? m.reason });
				return;
			case 'event': {
				const ev = m.event;
				if (ev.type === 'transcript') {
					const caps = [...state.captions];
					// A partial is replaced in place by the next caption of the same role and line, even
					// when the other role spoke in between (the voice often answers before the user's final).
					const caption = { lineId: m.lineId, role: ev.role, text: ev.text, final: ev.final };
					const i = caps.findLastIndex((c) => !c.final && c.role === ev.role && c.lineId === m.lineId);
					if (i >= 0) caps[i] = caption;
					else caps.push(caption);
					set({ captions: caps.slice(-MAX_CAPTIONS) });
				} else if (ev.type === 'attention') {
					set({ attention: [...state.attention, { lineId: m.lineId, text: ev.text, ...(ev.delegationId ? { delegationId: ev.delegationId } : {}) }] });
				}
				return;
			}
			case 'error':
				if (m.reqId) return; // answers a request; this client makes none
				set({ lastError: { code: m.code, message: m.message } });
				return;
			case 'line.screen':
			case 'line.history':
				return; // answers to requests this client doesn't make
		}
	}

	async function dial(lineId: string): Promise<void> {
		if (!ready || !plan) throw new Error('not connected to the host');
		if (state.call) await hangUp();
		const callId = newId();
		const gen = ++mediaGen;
		const peer = deps.media();
		media = peer;
		set({ call: { callId, lineId, phase: 'starting', muted: false, held: false }, lastError: null });
		peer.onState((s) => {
			if (gen !== mediaGen) return;
			const call = state.call;
			if (!call || call.callId !== callId) return;
			send({ t: 'call.state', callId, media: s });
			if (s === 'connected' && call.phase !== 'active') set({ call: { ...call, phase: 'active' } });
			else if (s === 'failed') endLocally({ code: 'media-failed', message: 'media connection failed' });
		});
		let offer: MediaOffer;
		try {
			offer = await peer.offer(plan);
		} catch (e) {
			if (gen === mediaGen) endLocally({ code: 'bad-media', message: e instanceof Error ? e.message : String(e) });
			return;
		}
		if (gen !== mediaGen) return;
		send({ t: 'call.start', callId, lineId, media: offer });
	}

	async function hangUp(): Promise<void> {
		const call = state.call;
		if (!call) return;
		send({ t: 'call.end', callId: call.callId });
		endLocally(null);
	}

	function setMuted(muted: boolean): void {
		const call = state.call;
		if (!call) return;
		media?.setMuted(muted || call.held);
		set({ call: { ...call, muted } });
		send({ t: 'call.state', callId: call.callId, muted });
	}

	function setHeld(held: boolean): void {
		const call = state.call;
		if (!call) return;
		if (media?.setHeld) media.setHeld(held);
		else media?.setMuted(held || call.muted);
		set({ call: { ...call, held } });
		send({ t: 'call.state', callId: call.callId, held });
	}

	async function markHeard(lineId: string, delegationIds: string[]): Promise<void> {
		if (!ready) throw new Error('not connected to the host');
		send({ t: 'line.heard', lineId, delegationIds });
	}

	async function sendText(lineId: string, text: string): Promise<void> {
		if (!ready) throw new Error('not connected to the host');
		send({ t: 'line.send', lineId, delegationId: newId(), text });
	}

	open();

	return {
		get state() {
			return state;
		},
		subscribe(h) {
			subs.add(h);
			h(state);
			return () => subs.delete(h);
		},
		dial,
		hangUp,
		setMuted,
		setHeld,
		sendText,
		markHeard,
		dispose() {
			disposed = true;
			cancelRetry?.();
			cancelGrace?.();
			mediaGen++;
			media?.close();
			media = null;
			link?.close('disposed');
			link = null;
		},
	};
}
