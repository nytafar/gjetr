// Reading answers aloud by themselves (design 12): off by default; `open`, the agent on screen; `all`, every agent.
// The settings page sets the choice and the voice in the app's local storage, which the session page shares.

/** `off`, `open` (the agent on screen) or `all` (every agent). */
export const AUTO_READ_KEY = 'gj-auto-read';
/** The read-aloud voices the host has, `[{ id, label }]`, written by the session page for the settings page. */
export const TTS_PROFILES_KEY = 'gj-tts-profiles';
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
	later?: (fn: () => void, ms: number) => void;
}): () => void {
	const later = o.later ?? ((fn, ms) => void setTimeout(fn, ms));
	let was = o.status();
	return o.on(() => {
		const now = o.status();
		const ended = was === 'working' && now !== 'working' && now !== 'blocked' && now !== 'unknown';
		was = now;
		if (!ended || o.mode() === 'off') return;
		// After the turn is drawn with its buttons.
		later(() => {
			const buttons = o.root.querySelectorAll<HTMLElement>('[aria-label="Read aloud"]');
			buttons[buttons.length - 1]?.click();
		}, 400);
	});
}
