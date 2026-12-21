// Reading answers aloud by themselves (design 12): off by default; `open`, the agent on screen; `all`, every agent.
// The settings page sets the choice and the voice in the app's local storage, which the session page shares.

/** `off`, `open` (the agent on screen) or `all` (every agent). */
export const AUTO_READ_KEY = 'gj-auto-read';
/** The read-aloud voices the host has, `[{ id, label }]`, written by the session page for the settings page. */
export const TTS_PROFILES_KEY = 'gj-tts-profiles';
/** The host's transcription profiles but hidden ones, `[{ id, label }]`, for the settings page. */
export const STT_PROFILES_KEY = 'gj-stt-profiles';
/** The plugin's key for this device's read-aloud profile (`ACTIVE_KEYS.tts`). */
export const ACTIVE_TTS_KEY = 'gjetr-speech-active-tts';

export type AutoRead = 'off' | 'open' | 'all';

export function autoRead(store: Pick<Storage, 'getItem'>): AutoRead {
	const v = store.getItem(AUTO_READ_KEY);
	return v === 'open' || v === 'all' ? v : 'off';
}

interface Profile {
	id?: unknown;
	label?: unknown;
	kind?: unknown;
	hidden?: unknown;
}

/**
 * The host's read-aloud voices, kept for the settings page; and when none is chosen on this device yet, the first,
 * so a play button shows. Returns the voices.
 */
export function rememberSpeakers(store: Pick<Storage, 'getItem' | 'setItem'>, speech: unknown): Array<{ id: string; label: string }> {
	const profiles = ((speech as { profiles?: unknown } | null)?.profiles ?? []) as Profile[];
	const tts = Array.isArray(profiles)
		? profiles.filter((p) => p.kind === 'tts' && typeof p.id === 'string').map((p) => ({ id: p.id as string, label: typeof p.label === 'string' && p.label ? p.label : (p.id as string) }))
		: [];
	store.setItem(TTS_PROFILES_KEY, JSON.stringify(tts));
	const stt = Array.isArray(profiles)
		? profiles.filter((p) => p.kind === 'stt' && p.hidden !== true && typeof p.id === 'string').map((p) => ({ id: p.id as string, label: typeof p.label === 'string' && p.label ? p.label : (p.id as string) }))
		: [];
	store.setItem(STT_PROFILES_KEY, JSON.stringify(stt));
	const chosen = store.getItem(ACTIVE_TTS_KEY);
	if (tts[0] && (!chosen || !tts.some((p) => p.id === chosen))) store.setItem(ACTIVE_TTS_KEY, tts[0].id);
	return tts;
}

/**
 * Reads an answer aloud when its turn ends while the page is open: the agent stopped working, and the last turn's
 * play button is pressed for the reader. Not an answer already there when the page opened.
 */
export function watchAutoRead(o: {
	status: () => string;
	on: (listener: () => void) => () => void;
	root: HTMLElement;
	mode: () => AutoRead;
	/** Draws what still waits for its frame: the last answer's button is found on the page. */
	draw?: () => void;
	/** Where the reading goes: after what is read now (`readingQueue`); at once when left out. */
	queue?: (start: () => void) => void;
	later?: (fn: () => void, ms: number) => void;
}): () => void {
	const later = o.later ?? ((fn, ms) => void setTimeout(fn, ms));
	const queue = o.queue ?? ((start) => start());
	const last = () => {
		const buttons = o.root.querySelectorAll<HTMLElement>('[aria-label="Read aloud"]');
		return buttons[buttons.length - 1] ?? null;
	};
	let was = o.status();
	// The last answer's button when the turn began: a turn that ends without one of its own reads nothing.
	let before: HTMLElement | null = was === 'working' ? last() : null;
	return o.on(() => {
		const now = o.status();
		if (now === 'working' && was !== 'working') {
			if (o.mode() !== 'off') o.draw?.();
			before = last();
		}
		const ended = was === 'working' && now !== 'working' && now !== 'blocked' && now !== 'unknown';
		was = now;
		if (!ended || o.mode() === 'off') return;
		const old = before;
		// After the turn is drawn with its buttons.
		later(() => {
			const button = last();
			if (button && button !== old) queue(() => button.click());
		}, 400);
	});
}

/**
 * Readings one after another: each starts when nothing is being read, so one does not stop another. `start` begins
 * a reading at once (the reader says `reading` as soon as it has).
 */
export function readingQueue(reader: Pick<OthersReader, 'reading' | 'onChange'>): (start: () => void) => void {
	const waiting: Array<() => void> = [];
	const next = () => {
		if (!reader.reading) waiting.shift()?.();
	};
	reader.onChange(next);
	return (start) => {
		waiting.push(start);
		next();
	};
}

/** What reads another agent's answer: the plugin's `ReadAloud`, as much as is used here. */
export interface OthersReader {
	toggle(source: { key: string; markdown(): string; elements(): HTMLElement[] }): void;
	readonly reading: boolean;
	onChange(listener: () => void): () => void;
}

/** When another agent's answer is asked for again while the host has none: Claude may write it just after it says done. */
export const ANSWER_RETRY_MS = [500, 1500] as const;

/**
 * Other agents' answers read aloud when every agent is (`all`): each fetched from the host as its turn ends, and
 * read one after another, after what is being read now, with the agent's name first. An agent can say it is done
 * a moment before its answer is written, so one the host has none for yet is asked for again a short while
 * (`ANSWER_RETRY_MS`); a newer end of the same agent's turn takes the place of those asks.
 */
export function readOthers(o: {
	mode: () => AutoRead;
	answer: (addr: string) => Promise<string | null>;
	reader: OthersReader;
	queue?: (start: () => void) => void;
	later?: (fn: () => void, ms: number) => void;
}): (addr: string, name: string) => void {
	const queue = o.queue ?? readingQueue(o.reader);
	const later = o.later ?? ((fn, ms) => void setTimeout(fn, ms));
	let n = 0;
	/** The newest end asked for, by agent: an older one's asks stop. */
	const newest = new Map<string, number>();
	return (addr, name) => {
		if (o.mode() !== 'all') return;
		const seq = ++n;
		newest.set(addr, seq);
		const key = `answer:${addr}:${seq}`;
		const ask = (tries: number): void => {
			if (newest.get(addr) !== seq || o.mode() !== 'all') return;
			o.answer(addr).then(
				(md) => {
					if (newest.get(addr) !== seq || o.mode() !== 'all') return;
					if (!md) {
						const wait = ANSWER_RETRY_MS[tries];
						if (wait !== undefined) later(() => ask(tries + 1), wait);
						return;
					}
					const text = `${name}:\n\n${md}`;
					queue(() => o.reader.toggle({ key, markdown: () => text, elements: () => [] }));
				},
				() => undefined,
			);
		};
		ask(0);
	};
}
