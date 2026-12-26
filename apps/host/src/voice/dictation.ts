// Dictation through the host (design 12): a page records and sends 16 kHz PCM; this module runs Claude Code in
// voice mode in a hidden hc terminal (the plugin's `claudeVoiceBackend`) and answers with the text. A take
// belongs to the link that started it, and ends with it.
import { claudeVoiceBackend, claudeVoiceLacks, VoiceError, type BackendTake, type DictationHost, type VoiceBackend } from '@gjetr/plugin/voice';
import { agentOf, type HerdrTerminal } from '@gjetr/herdr';
import type { VoiceProgress, VoiceRequest } from '@gjetr/protocol/v3';
import { existsSync, readFileSync } from 'node:fs';
import { trustOf, trustedFolders } from '../session/folders.ts';
import type { SpeechConfig } from './speech.ts';

/** What a voice request comes to: a `rep`'s code (none when it went well) and body. */
export interface VoiceAnswer {
	code?: string;
	body: unknown;
}

export interface Dictations {
	answer(owner: object, req: VoiceRequest): Promise<VoiceAnswer>;
	/** The owner's link ended: its takes are cancelled. */
	drop(owner: object): void;
}

export interface DictationDeps {
	/** hc on this machine, and the folder Claude dictates in; null while hc is not connected. */
	host: () => DictationHost | null;
	now?: () => number;
	/** Claude Code's dictation unless a test gives another. */
	backend?: VoiceBackend;
	/** An agent's last answer as Markdown (`voice.answer`); none when left out. */
	answer?: (addr: string) => Promise<string | null>;
	/** The speech services and keys set up here (`voice.config`); none when left out. */
	speech?: () => SpeechConfig;
	/** Why this host cannot dictate (Claude Code's check unless a test gives another). */
	lacks?: (host: DictationHost) => Promise<string | null>;
	log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

const RATE = 16_000;
/** A take longer than this is ended: the samples are kept for a retry, 32 KB a second. */
const MAX_TAKE_SAMPLES = RATE * 60 * 10;
/** Pieces held while one before them is missing. */
const MAX_AHEAD = 40;
/** Takes a link may have at once. */
const MAX_TAKES = 2;
/** How long the answer to "can this host dictate" is kept. */
const LACKS_MS = 60_000;
/**
 * A take nothing has come for in this long is ended: its page closed or lost it without a word. A page that
 * holds a take longer (the screen off) runs it again from its own copy when it finishes.
 */
export const IDLE_TAKE_MS = 90_000;

interface Run {
	take: BackendTake;
	progress: VoiceProgress;
	next: number;
	ahead: Map<number, Float32Array>;
	samples: number;
	done: boolean;
	/** When the page last sent something for it. */
	at: number;
	finishing?: boolean;
}

/**
 * Where Claude dictates: a folder Claude Code trusts already, or it stops at the trust question nobody sees.
 * The folder of a live Claude agent here, the one that changed status last. An agent can run where the question comes
 * every time (Claude never records it for the home folder), so only one that `trusted` has counts; with none, any
 * folder it has. Empty for hc's default when there is no such folder.
 */
export function dictationFolder(
	terminals: readonly Pick<HerdrTerminal, 'address' | 'state' | 'cwd' | 'status' | 'argv' | 'statusMs'>[],
	trusted: { has(folder: string): boolean; any(): string | undefined },
): string {
	let best: { cwd: string; at: number } | null = null;
	for (const t of terminals) {
		const agent = agentOf(t);
		if (t.state !== 'live' || !t.cwd || t.address.includes('/') || (agent !== 'claude' && agent !== 'claude-code') || !trusted.has(t.cwd)) continue;
		const at = t.statusMs ?? 0;
		if (!best || at > best.at) best = { cwd: t.cwd, at };
	}
	return best?.cwd ?? trusted.any() ?? '';
}

/** What Claude Code on this machine has recorded as trusted, read anew each time: a folder may just have been accepted. */
export function claudeTrust(file: string): { has(folder: string): boolean; any(): string | undefined } {
	let text = '';
	try {
		text = readFileSync(file, 'utf8');
	} catch {
		// No Claude here, or no record yet: nothing is trusted.
	}
	return { has: (folder) => trustOf(text, [folder]) === 'trusted', any: () => trustedFolders(text).find((p) => existsSync(p)) };
}

/** s16le at 16 kHz, base64, as the samples the backend takes (exact back to the same integers). */
export function pcmSamples(b64: string): Float32Array {
	const bytes = Buffer.from(b64, 'base64');
	const n = bytes.length >> 1;
	const out = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const v = bytes.readInt16LE(i * 2);
		out[i] = v < 0 ? v / 0x8000 : v / 0x7fff;
	}
	return out;
}

function failed(error: unknown): VoiceAnswer {
	if (error instanceof VoiceError) return { code: 'voice-failed', body: { message: error.message, retryable: error.retryable } };
	return { code: 'voice-failed', body: { message: error instanceof Error ? error.message : String(error), retryable: true } };
}

export function hostDictation(deps: DictationDeps): Dictations {
	const now = deps.now ?? Date.now;
	const backend = deps.backend ?? claudeVoiceBackend({ host: deps.host });
	const check = deps.lacks ?? claudeVoiceLacks;
	const owners = new Map<object, Map<string, Run>>();
	let lacks: { at: number; host: string; value: Promise<string | null> } | null = null;

	const state = async (): Promise<string | null> => {
		const host = deps.host();
		if (!host) return 'hc is not running on the host.';
		if (!lacks || lacks.host !== host.id || now() - lacks.at > LACKS_MS) {
			const value = check(host);
			lacks = { at: now(), host: host.id, value };
			value.catch(() => (lacks = null));
		}
		return lacks.value;
	};

	// Takes left behind are ended: when a request comes, and once a minute.
	const sweep = () => {
		const t = now();
		for (const [owner, runs] of owners) {
			for (const [id, run] of runs) {
				// A take being finished is done and stays until its finish ends (it may run long).
				if (t - run.at < IDLE_TAKE_MS || run.finishing) continue;
				if (!run.done) {
					run.done = true;
					run.take.cancel?.();
					deps.log?.('info', `dictation: take ${id} ended, nothing came for it`);
				}
				runs.delete(id);
			}
			if (runs.size === 0) owners.delete(owner);
		}
	};
	if (!deps.now) setInterval(sweep, 60_000).unref?.();

	const feed = (run: Run, seq: number, samples: Float32Array): string | null => {
		if (seq < run.next) return null;
		if (seq > run.next) {
			if (run.ahead.size >= MAX_AHEAD) return 'Audio pieces went missing.';
			run.ahead.set(seq, samples);
			return null;
		}
		let piece: Float32Array | undefined = samples;
		while (piece) {
			run.samples += piece.length;
			if (run.samples > MAX_TAKE_SAMPLES) return 'The take is longer than ten minutes.';
			run.take.pcm?.(piece, RATE);
			run.ahead.delete(run.next);
			run.next++;
			piece = run.ahead.get(run.next);
		}
		return null;
	};

	return {
		async answer(owner, req) {
			if (req.t === 'voice.answer') {
				try {
					return { body: { markdown: ((await deps.answer?.(req.addr)) ?? null)?.slice(0, 60_000) ?? null } };
				} catch (e) {
					return { code: 'voice-failed', body: { message: e instanceof Error ? e.message : String(e), retryable: true } };
				}
			}
			if (req.t === 'voice.config') {
				try {
					return { body: deps.speech?.() ?? { speech: null, secrets: {} } };
				} catch (e) {
					return { code: 'voice-failed', body: { message: e instanceof Error ? e.message : String(e), retryable: false } };
				}
			}
			if (req.t === 'voice.state') {
				try {
					return { body: { lacks: await state() } };
				} catch (e) {
					// Not a lack: the page asks again.
					return { code: 'voice-failed', body: { message: `The host could not check: ${e instanceof Error ? e.message : String(e)}`, retryable: true } };
				}
			}
			sweep();
			const runs = owners.get(owner) ?? new Map<string, Run>();
			owners.set(owner, runs);
			const run = runs.get(req.take);
			if (run) run.at = now();
			switch (req.t) {
				case 'voice.take.start': {
					if (run) return { code: 'bad-message', body: { message: 'That take has started already.' } };
					const profile = { language: req.language } as Parameters<typeof backend.start>[0]['profile'];
					const why = backend.unavailable(profile);
					if (why) return { code: 'voice-failed', body: { message: why, retryable: true } };
					for (const [id, r] of runs) if (r.done) runs.delete(id);
					if (runs.size >= MAX_TAKES) return { code: 'busy', body: { message: 'Another take is still running.' } };
					const progress: VoiceProgress = {};
					const take = backend.start({
						takeId: now(),
						profile,
						secret: null,
						report: {
							readiness: (r) => (progress.readiness = r),
							partial: (text) => (progress.partial = text),
							failed: (message) => (progress.failed = message),
						},
					});
					runs.set(req.take, { take, progress, next: 0, ahead: new Map(), samples: 0, done: false, at: now() });
					return { body: { ...progress } };
				}
				case 'voice.take.audio': {
					if (!run || run.done) return { code: 'no-take', body: { message: 'No such take.' } };
					const wrong = feed(run, req.seq, pcmSamples(req.pcm));
					if (wrong) {
						run.done = true;
						run.take.cancel?.();
						return { code: 'voice-failed', body: { message: wrong, retryable: false } };
					}
					return { body: { ...run.progress } };
				}
				case 'voice.take.finish': {
					if (!run || run.done) return { code: 'no-take', body: { message: 'No such take.' } };
					run.done = true;
					run.finishing = true;
					try {
						const result = await run.take.finish(null, 'wait');
						return { body: { text: result.kind === 'text' ? result.text : '' } };
					} catch (e) {
						return failed(e);
					} finally {
						runs.delete(req.take);
					}
				}
				case 'voice.take.cancel': {
					if (run) {
						run.done = true;
						run.take.cancel?.();
						runs.delete(req.take);
					}
					return { body: {} };
				}
			}
		},
		drop(owner) {
			const runs = owners.get(owner);
			owners.delete(owner);
			for (const run of runs?.values() ?? []) {
				run.done = true;
				run.take.cancel?.();
			}
		},
	};
}
