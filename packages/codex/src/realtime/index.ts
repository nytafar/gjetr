// codexRealtimeProvider: GPT-Live through `codex app-server` (design 02, 4.3), topology `mediated`
// (A1 probe, research/a1-probe.md): an ephemeral locked voice thread per call, client-managed
// handoffs, every Codex turn on the voice thread interrupted, answers spoken with appendSpeech.
// Ported rules: lockdown and ticketed open from LiveBridge RealtimeSession.swift:84-211, 266-327
// (MIT); refusal kinds from seira server/drivers/codex-live.ts (Apache-2.0).
import type { Clock, MediaPlan } from '@gjetr-live/protocol';
import { MAX_SDP_BYTES } from '@gjetr-live/protocol';
import {
	VoiceOpenError,
	type OpenErrorCode,
	type VoiceCapabilities,
	type VoiceEvent,
	type VoiceOpenRequest,
	type VoiceProvider,
	type VoiceSession,
} from '@gjetr-live/engine';
import { RpcCallError, type AppServer } from '../appserver/index.ts';
import { decodeRealtime, encodeStart, type RealtimeDecoder } from './dialect.ts';

export { decodeRealtime, encodeStart, createDecoder } from './dialect.ts';

export const CODEX_MEDIA_PLAN: MediaPlan = { kind: 'webrtc', dataChannels: ['oai-events'] };

export interface CodexRealtimeOptions {
	/** The current app-server connection. */
	appServer: () => AppServer;
	/** Working directory for voice threads (empty scratch dir). */
	scratchDir: string;
	clock: Clock;
	/** How long to wait for the SDP answer. */
	answerTimeoutMs?: number;
	log?: (level: 'info' | 'warn', msg: string) => void;
	/** Log every voice-thread notification but transcript deltas (debugging). */
	trace?: boolean;
}

export function classifyError(message: string): OpenErrorCode {
	const m = message.toLowerCase();
	if (/log ?in|logged|sign.?in|auth|chatgpt/.test(m)) return 'not-logged-in';
	if (/quota|rate.?limit|usage limit|too many/.test(m)) return 'quota';
	if (/sdp|offer|ice|media/.test(m)) return 'bad-media';
	return 'provider-unavailable';
}

export function codexRealtimeProvider(opts: CodexRealtimeOptions): VoiceProvider {
	// Codex takes 128 initial items; the voice instructions use the first (encodeStart).
	const caps: VoiceCapabilities = { mediaPlan: CODEX_MEDIA_PLAN, seed: { maxItems: 127, maxTokens: 8192 }, maxSayChars: 3200 };
	let opening = false;
	let mcpNames: string[] | null = null;
	const log = opts.log ?? (() => {});

	// Only servers configured in config.toml can be switched off with a config override; built-in
	// ones (codex_apps, node_repl, ...) are not in the table and an entry for them is invalid.
	// The voice thread is read-only and every turn on it is interrupted, so they never run.
	async function lockdownConfig(as: AppServer): Promise<Record<string, unknown>> {
		if (!mcpNames) {
			try {
				const r = await as.request<{ config?: { mcp_servers?: Record<string, unknown> } }>('config/read', { cwd: opts.scratchDir }, { timeoutMs: 5000 });
				mcpNames = Object.keys(r.config?.mcp_servers ?? {});
			} catch (e) {
				log('warn', `config/read failed, MCP servers left as configured: ${String(e)}`);
				mcpNames = [];
			}
		}
		return mcpNames.length ? { mcp_servers: Object.fromEntries(mcpNames.map((n) => [n, { enabled: false }])) } : {};
	}

	async function open(req: VoiceOpenRequest, signal: AbortSignal): Promise<VoiceSession> {
		if (opening) throw new VoiceOpenError('busy', 'another voice session is opening');
		if (req.media.sdp.length > MAX_SDP_BYTES) throw new VoiceOpenError('bad-media', 'offer SDP too large');
		opening = true;
		const as = opts.appServer();
		const unsubs: Array<() => void> = [];
		let threadId: string | null = null;
		try {
			const th = await as.request<{ thread: { id: string } }>('thread/start', {
				cwd: opts.scratchDir,
				ephemeral: true,
				sandbox: 'read-only',
				approvalPolicy: 'never',
				config: await lockdownConfig(as),
			}).catch((e: unknown) => {
				throw new VoiceOpenError(classifyError(String(e)), `could not start a voice thread: ${String(e)}`);
			});
			threadId = th.thread.id;
			const tid = threadId;

			// Everything for this thread goes through one decoder, buffered until the session exists.
			const decoder: RealtimeDecoder = decodeRealtime(tid);
			const events: VoiceEvent[] = [];
			let deliver: ((e: VoiceEvent) => void) | null = null;
			const emit = (e: VoiceEvent) => (deliver ? deliver(e) : events.push(e));
			let answer: ((sdp: string) => void) | null = null;
			let failOpen: ((e: VoiceOpenError) => void) | null = null;
			let lastError: string | null = null;
			let closedSeen = false;
			const closedWaiters: Array<() => void> = [];

			unsubs.push(as.on('*', (params, method) => {
				if (!params || params.threadId !== tid) return;
				if (opts.trace && !method.endsWith('/delta')) log('info', `voice ${method} ${JSON.stringify(params).slice(0, 400)}`);
				if (method === 'turn/started') {
					const turnId = params.turn?.id;
					if (turnId) as.request('turn/interrupt', { threadId: tid, turnId }, { timeoutMs: 10_000 }).catch((e: unknown) => log('warn', `interrupt failed: ${String(e)}`));
					return;
				}
				if (method === 'thread/realtime/sdp') return answer?.(String(params.sdp ?? ''));
				if (method === 'thread/realtime/error') {
					lastError = String(params.message ?? 'realtime error');
					failOpen?.(new VoiceOpenError(classifyError(lastError), lastError));
					return;
				}
				if (method === 'thread/realtime/closed') {
					closedSeen = true;
					for (const w of closedWaiters.splice(0)) w();
					failOpen?.(new VoiceOpenError(classifyError(lastError ?? String(params.reason ?? '')), lastError ?? `closed: ${String(params.reason)}`));
				}
				for (const e of decoder(method, params, lastError)) emit(e);
			}));
			as.onEnd((end) => emit({ type: 'closed', reason: 'error', message: `app-server ended: ${end.reason}` }));

			const sdp = await new Promise<string>((resolve, reject) => {
				answer = resolve;
				failOpen = reject;
				const cancel = opts.clock.after(opts.answerTimeoutMs ?? 20_000, () => reject(new VoiceOpenError('no-answer', 'no SDP answer in time')));
				const onAbort = () => reject(new VoiceOpenError('no-answer', 'aborted'));
				signal.addEventListener('abort', onAbort, { once: true });
				as.request('thread/realtime/start', encodeStart(tid, req), { timeoutMs: 30_000 }).catch((e: unknown) => {
					const msg = e instanceof RpcCallError ? e.message : String(e);
					reject(new VoiceOpenError(classifyError(msg), msg));
				});
				const done = () => {
					cancel();
					signal.removeEventListener('abort', onAbort);
				};
				answer = (s) => { done(); resolve(s); };
				failOpen = (e) => { done(); reject(e); };
			});
			answer = null;
			failOpen = null;
			if (signal.aborted) throw new VoiceOpenError('no-answer', 'aborted');

			let closing: Promise<void> | null = null;
			const session: VoiceSession = {
				media: { kind: 'webrtc', sdp },
				providerSessionId: tid,
				onEvent(h) {
					deliver = h;
					for (const e of events.splice(0)) h(e);
				},
				async say(text) {
					await as.request('thread/realtime/appendSpeech', { threadId: tid, text }, { timeoutMs: 10_000 });
				},
				close() {
					if (closing) return closing;
					closing = (async () => {
						if (!closedSeen && !as.ended) {
							await as.request('thread/realtime/stop', { threadId: tid }, { timeoutMs: 5000 }).catch(() => {});
							if (!closedSeen) await new Promise<void>((r) => { closedWaiters.push(r); opts.clock.after(5000, r); });
						}
						for (const u of unsubs) u();
					})();
					return closing;
				},
			};
			return session;
		} catch (e) {
			for (const u of unsubs) u();
			if (threadId) as.request('thread/realtime/stop', { threadId }, { timeoutMs: 5000 }).catch(() => {});
			throw e instanceof VoiceOpenError ? e : new VoiceOpenError('provider-unavailable', e instanceof Error ? e.message : String(e));
		} finally {
			opening = false;
		}
	}

	return { id: 'codex-realtime', capabilities: () => caps, open };
}
