// Dictation on the phone page (design 12, step 1): the plugin's voice input (mic in the prompt box, the take's
// partial text, its fallbacks) with Claude Code as the backend, run by the host. The page records; each ~150 ms
// of 16 kHz PCM goes to the host as a `voice.take.audio` request, whose reply carries what Claude has heard so far.
import { voiceBackends } from '@plugin/voice/backends';
import type { DictationHost } from '@plugin/voice/claudeVoice';
import { floatToInt16, int16Base64, joinInt16, PCM_RATE, Resampler } from '@plugin/voice/pcm';
import type { VoiceHttp } from '@plugin/voice/openai';
import { VoiceService, type DeviceStore } from '@plugin/voice/service';
import { VoiceError, type BackendTake, type TakeContext, type VoiceBackend, type VoiceResult } from '@plugin/voice/types';
import { BridgeError, type Reply, type RequestBody } from './bridge';

/** Sends one protocol 3 request through the app; `timeoutMs` for one that may take long. */
export type VoiceRequester = (body: RequestBody, timeoutMs?: number) => Promise<Reply>;

/** About 150 ms of audio per request. */
const PIECE = PCM_RATE * 0.15;
/** A finish waits for Claude to write the take out, and may run it once more. */
const FINISH_MS = 60_000;

interface Progress {
	partial?: string;
	readiness?: 'warming' | 'waiting' | 'ready';
	failed?: string;
}

const req = (body: Record<string, unknown> & { t: string }): RequestBody => ({ t: 'req', body }) as RequestBody;
const bodyOf = (reply: Reply): Record<string, unknown> => ((reply as { body?: unknown }).body ?? {}) as Record<string, unknown>;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One take on the host: started at once, fed in order, finished when the recording ends. */
class HostTake implements BackendTake {
	private readonly id = `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
	private seq = 0;
	private resampler: Resampler | null = null;
	private held: Int16Array[] = [];
	private heldLength = 0;
	private sent: Array<Promise<unknown>> = [];
	private failure: string | null = null;
	private ended = false;
	private reported: Progress = {};
	private readonly started: Promise<unknown>;

	constructor(
		private readonly context: TakeContext,
		private readonly request: VoiceRequester,
	) {
		this.started = this.request(req({ t: 'voice.take.start', take: this.id, language: context.profile.language ?? '' })).then(
			(reply) => this.progress(bodyOf(reply)),
			(error: unknown) => this.fail(messageOf(error)),
		);
	}

	pcm(samples: Float32Array, sampleRate: number): void {
		if (this.ended || this.failure) return;
		if (this.resampler?.fromRate !== sampleRate) this.resampler = new Resampler(sampleRate, PCM_RATE);
		const piece = floatToInt16(this.resampler.process(samples));
		this.held.push(piece);
		this.heldLength += piece.length;
		if (this.heldLength >= PIECE) this.flush();
	}

	/** Sends what is held, after the start: the host buffers a piece that comes before the one ahead of it. */
	private flush(): void {
		if (this.heldLength === 0) return;
		const pcm = int16Base64(joinInt16(this.held));
		this.held = [];
		this.heldLength = 0;
		const seq = this.seq++;
		const sending = this.started.then(() =>
			this.failure
				? undefined
				: this.request(req({ t: 'voice.take.audio', take: this.id, seq, pcm })).then(
						(reply) => this.progress(bodyOf(reply)),
						(error: unknown) => this.fail(messageOf(error)),
					),
		);
		this.sent.push(sending);
	}

	private progress(p: Progress): void {
		if (this.ended) return;
		if (p.readiness && p.readiness !== this.reported.readiness) this.context.report.readiness(p.readiness);
		if (typeof p.partial === 'string' && p.partial !== this.reported.partial) this.context.report.partial(p.partial);
		if (p.failed) this.fail(p.failed);
		this.reported = { ...this.reported, ...p };
	}

	private fail(message: string): void {
		if (this.failure) return;
		this.failure = message;
		this.context.report.failed?.(message);
	}

	async finish(): Promise<VoiceResult> {
		if (this.failure) throw new VoiceError(this.failure, true);
		this.flush();
		this.ended = true;
		await Promise.all(this.sent);
		if (this.failure) throw new VoiceError(this.failure, true);
		try {
			const reply = await this.request(req({ t: 'voice.take.finish', take: this.id }), FINISH_MS);
			const text = bodyOf(reply).text;
			return { kind: 'text', text: typeof text === 'string' ? text : '' };
		} catch (error) {
			const retry = !(error instanceof BridgeError) || error.code !== 'no-take';
			throw new VoiceError(messageOf(error), retry);
		}
	}

	suspend(): void {
		this.flush();
	}

	cancel(): void {
		this.ended = true;
		void this.started.then(() => this.request(req({ t: 'voice.take.cancel', take: this.id })).catch(() => undefined));
	}
}

/** Claude Code's dictation as the host runs it: the `claude-voice` backend on the page. */
export function hostVoiceBackend(request: VoiceRequester): VoiceBackend {
	return {
		id: 'claude-voice',
		label: 'Claude voice (on the host)',
		audio: 'pcm-stream',
		delivers: 'composer',
		livePcm: true,
		unavailable: () => null,
		start: (context) => new HostTake(context, request),
	};
}

const toBase64 = (buffer: ArrayBuffer): string => {
	const bytes = new Uint8Array(buffer);
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
};
const fromBase64 = (b64: string): ArrayBuffer => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;

/** A long reading's audio, or a slow transcription. */
const HTTP_MS = 180_000;

/** The speech services' requests, made by the app from the phone: straight to the service, with no CORS in the way. */
export function pageHttp(request: VoiceRequester): VoiceHttp {
	return async (r) => {
		const reply = await request(
			{
				t: 'http',
				body: {
					url: r.url,
					method: r.method,
					headers: r.headers,
					...(r.body ? { body: toBase64(r.body) } : {}),
					...(r.contentType ? { contentType: r.contentType } : {}),
					...(r.binary ? { binary: true } : {}),
				},
			} as RequestBody,
			HTTP_MS,
		);
		const b = bodyOf(reply) as { status?: unknown; text?: unknown; bytes?: unknown };
		return {
			status: typeof b.status === 'number' ? b.status : 0,
			text: typeof b.text === 'string' ? b.text : '',
			...(typeof b.bytes === 'string' ? { arrayBuffer: fromBase64(b.bytes) } : {}),
		};
	};
}

/** The speech services set up on the host and their keys (`voice.config`); null until asked. */
export interface HostSpeech {
	speech: unknown;
	secrets: Record<string, string>;
}

/** Why the host cannot dictate; null when it can. Rejects when it did not answer, so the service asks again. */
export async function hostClaudeLacks(request: VoiceRequester): Promise<string | null> {
	try {
		const lacks = bodyOf(await request(req({ t: 'voice.state' }))).lacks;
		return typeof lacks === 'string' ? lacks : null;
	} catch (error) {
		if (error instanceof BridgeError && (error.code === 'feature-off' || error.code === 'bad-message')) return 'This host does not dictate yet: update Gjetr Live on it.';
		throw error;
	}
}

/**
 * The page's voice input: Claude through the host, nothing else set up yet (other services come with the host's
 * voice settings). `connected` says whether the host is there now, which is when Claude is looked for.
 */
export function hostVoiceService(o: { store: DeviceStore; request: VoiceRequester; connected: () => boolean; speech: () => HostSpeech | null }): VoiceService {
	const host: DictationHost = {
		id: 'gjetr-live-host',
		cwd: '',
		request: () => Promise.reject(new Error('The host runs Claude; the page does not reach hc.')),
	};
	return new VoiceService({
		store: o.store,
		secrets: { getSecret: (id) => o.speech()?.secrets[id] ?? null },
		shared: () => o.speech()?.speech ?? undefined,
		http: pageHttp(o.request),
		stopWhenHidden: true,
		dictationHost: () => (o.connected() ? host : null),
		claudeLacks: () => hostClaudeLacks(o.request),
		backends: { ...voiceBackends({ http: pageHttp(o.request) }), 'claude-voice': hostVoiceBackend(o.request) },
	});
}

/** Asks the host for its speech services (`voice.config`); null when it has none or does not know the request. */
export async function loadHostSpeech(request: VoiceRequester): Promise<HostSpeech | null> {
	try {
		const b = bodyOf(await request(req({ t: 'voice.config' }))) as { speech?: unknown; secrets?: unknown };
		const secrets = b.secrets && typeof b.secrets === 'object' ? (b.secrets as Record<string, string>) : {};
		return b.speech ? { speech: b.speech, secrets } : null;
	} catch (error) {
		if (error instanceof BridgeError && (error.code === 'feature-off' || error.code === 'bad-message')) return null;
		throw error;
	}
}

/** An agent's last answer as Markdown, from the host (`voice.answer`); null when it has none. */
export async function hostAnswer(request: VoiceRequester, addr: string): Promise<string | null> {
	const md = bodyOf(await request(req({ t: 'voice.answer', addr }))).markdown;
	return typeof md === 'string' && md ? md : null;
}
