// Dictation through the host (design 12): the page records and sends 16 kHz PCM; the host runs Claude Code
// in voice mode in a hidden hc terminal and answers with the text. Page requests (`req`/`rep`), outside the
// v1 vocabulary: a take is started, fed audio in order, finished or cancelled. What Claude has heard so far
// comes back in each audio piece's `rep`, so there is no event stream.
import { z } from 'zod';

/** A take's id, chosen by the page. */
const Take = z.string().min(1).max(64);

/** One piece of a take's audio: mono 16 kHz signed 16-bit little-endian PCM, base64, about 150 ms. */
export const MAX_VOICE_PIECE_CHARS = 64_000;

export const VoiceRequest = z.discriminatedUnion('t', [
	/** Whether dictation can run on this host, and if not why (Claude Code, PipeWire). */
	z.object({ t: z.literal('voice.state') }),
	/** The speech services set up on the host (providers, profiles) and their keys: one user's, kept there. */
	z.object({ t: z.literal('voice.config') }),
	/** An agent's last answer as Markdown, to read aloud on the phone (design 12). */
	z.object({ t: z.literal('voice.answer'), addr: z.string().min(1).max(200) }),
	/** Start a take: Claude starts listening (or a warm one is used). `language`: ISO 639-1, or empty. */
	z.object({ t: z.literal('voice.take.start'), take: Take, language: z.string().max(16).default('') }),
	/** The next piece of the take's audio; `seq` counts from 0 with no gaps. */
	z.object({ t: z.literal('voice.take.audio'), take: Take, seq: z.number().int().min(0), pcm: z.string().max(MAX_VOICE_PIECE_CHARS) }),
	/** Recording ended: the take's text. Can take some seconds (Claude finishes, and may hear it again). */
	z.object({ t: z.literal('voice.take.finish'), take: Take }),
	/** Drop the take. */
	z.object({ t: z.literal('voice.take.cancel'), take: Take }),
]);
export type VoiceRequest = z.infer<typeof VoiceRequest>;

/** What a take reports while it runs, in each audio piece's `rep`. */
export const VoiceProgress = z.object({
	/** The take's whole text so far (it replaces the last). */
	partial: z.string().max(20_000).optional(),
	readiness: z.enum(['warming', 'waiting', 'ready']).optional(),
	/** Nothing is listening and will not be in this take. */
	failed: z.string().max(400).optional(),
});
export type VoiceProgress = z.infer<typeof VoiceProgress>;

export const VoiceRepBodies = {
	'voice.state': z.object({ lacks: z.string().max(400).nullable() }),
	/** `speech`: the plugin's `SpeechStore` (providers, profiles), or null when none is set up; `secrets`: key by id. */
	'voice.answer': z.object({ markdown: z.string().nullable() }),
	'voice.config': z.object({ speech: z.unknown(), secrets: z.record(z.string(), z.string()) }),
	'voice.take.start': VoiceProgress,
	'voice.take.audio': VoiceProgress,
	'voice.take.finish': z.object({ text: z.string().max(20_000) }),
	'voice.take.cancel': z.object({}),
} as const;
