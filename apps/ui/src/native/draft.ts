// The prompt box's draft outlives its page. The app builds a new page for each agent it opens and destroys
// it on the way out (WebSessionPane.kt), with no event the page can count on; what was typed and not sent
// would be gone. So the box's text is written to the page's storage per agent as it changes, and put back
// in the box when that agent's page opens again. Text only: the phone sends no pictures yet.

/** What the page's surface offers: its draft, and a way to put one back without focusing. */
export interface DraftSurface {
	draft(): { text: string } | null;
	restoreDraft(draft: { text: string; images: readonly never[] }): void;
}

/** The bit of `Storage` this needs. */
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Where events come from and timers run (the window, or a test's). */
export interface DraftHost {
	addEventListener(type: string, listener: () => void, options?: boolean | AddEventListenerOptions): void;
	setTimeout(fn: () => void, ms: number): unknown;
	setInterval(fn: () => void, ms: number): unknown;
}

const PREFIX = 'gj-draft:';
/** A draft nobody came back to in this long is dropped when its page opens. */
export const DRAFT_KEPT_MS = 14 * 24 * 3600_000;
/** The backstop: a change no event saw (a send that cleared the box, a queued prompt) is saved within this. */
export const DRAFT_SAVE_MS = 1000;

interface Stored {
	text: string;
	at: number;
}

export class DraftKeeper {
	private saved = '';

	constructor(
		private readonly storage: DraftStorage,
		private readonly key: string,
		private readonly surface: DraftSurface,
		private readonly now: () => number = Date.now,
	) {}

	/** The stored draft for this agent, put in the box; an old one is dropped instead. */
	restore(): void {
		const stored = this.read();
		if (stored === null) return;
		if (this.now() - stored.at > DRAFT_KEPT_MS || stored.text.trim() === '') {
			this.storage.removeItem(PREFIX + this.key);
			return;
		}
		this.saved = stored.text;
		this.surface.restoreDraft({ text: stored.text, images: [] });
	}

	/** Writes the box's text when it differs from what was written last; an empty box removes it. */
	save(): void {
		const text = this.surface.draft()?.text ?? '';
		if (text === this.saved) return;
		try {
			if (text.trim() === '') this.storage.removeItem(PREFIX + this.key);
			else this.storage.setItem(PREFIX + this.key, JSON.stringify({ text, at: this.now() } satisfies Stored));
			this.saved = text;
		} catch {
			// Full or refused storage: the draft stays in the box, as before.
		}
	}

	/**
	 * Saves on every change the page can see (typing, a tap on Send or a queue row, going to the
	 * background), a moment after it so the box has done its part, and every second besides.
	 */
	watch(host: DraftHost): void {
		const soon = () => host.setTimeout(() => this.save(), 0);
		for (const type of ['input', 'keyup', 'click', 'paste', 'cut']) host.addEventListener(type, soon, true);
		host.addEventListener('visibilitychange', () => this.save());
		host.addEventListener('pagehide', () => this.save());
		host.setInterval(() => this.save(), DRAFT_SAVE_MS);
	}

	private read(): Stored | null {
		try {
			const raw = this.storage.getItem(PREFIX + this.key);
			if (raw === null) return null;
			const v = JSON.parse(raw) as Partial<Stored>;
			return typeof v.text === 'string' && typeof v.at === 'number' ? { text: v.text, at: v.at } : null;
		} catch {
			return null;
		}
	}
}
