// TranscriptConversation (design 05, 5.3): a Claude Code transcript read through hc `file.read`
// (line based, offset from 1; answers {text, first, last, lines}). The first read goes in pages to
// the end; later reads start at the last line already held, because hc refuses an offset past the end
// ("offset N: the file has N-1 lines") and that is where a file that has not grown would be. A partial
// last line is read again next time. A file that shrinks, or whose held last line is no longer what it
// was, was replaced: the state starts over (U9).
import type { Clock } from '@gjetr-live/protocol';
import { claudeReducer, type ClaudeState } from '@gjetr-live/conversation';
import type { Changed } from './thread.ts';

export const PAGE_LINES = 20_000;
export const RETRY_MS = [1000, 2000, 5000, 15_000];
/** Polls while the agent works: with viewers, without. Idle agents are read on pokes only. */
export const POLL_LIVE_MS = 1000;
export const POLL_WORKING_MS = 5000;
const POKE_DEBOUNCE_MS = 50;

interface FileLines {
	text: string;
	first: number;
	last: number;
	lines: number;
}

export interface TranscriptOptions {
	request: <T>(method: string, params: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
	path: string;
	/** null: the host's own machine. */
	machine: string | null;
	clock: Clock;
	changed: Changed;
	/** Whether the agent is working now (hc status). */
	working: () => boolean;
}

export class TranscriptConversation {
	state: ClaudeState = claudeReducer.empty();
	#o: TranscriptOptions;
	#next = 1;
	/** The last complete line held (line `#next - 1`), read again with each later read to see the file is the same. */
	#held: string | null = null;
	#loaded = false;
	#problem: string | null = null;
	#reading: Promise<void> | null = null;
	#again = false;
	#timer: (() => void) | null = null;
	#poke: (() => void) | null = null;
	#closed = false;
	#attempt = 0;
	#viewers = 0;

	constructor(o: TranscriptOptions) {
		this.#o = o;
		this.read();
	}

	get loaded(): boolean {
		return this.#loaded;
	}
	get problem(): string | null {
		return this.#problem;
	}

	/** Someone is looking: read more often while the agent works. */
	setLive(live: boolean): void {
		this.#viewers = live ? 1 : 0;
		this.#schedule();
	}

	/** hc said something changed for the terminal (status, turn): read soon. */
	poke(): void {
		if (this.#closed || this.#poke) return;
		this.#poke = this.#o.clock.after(POKE_DEBOUNCE_MS, () => {
			this.#poke = null;
			this.read();
		});
	}

	read(): void {
		if (this.#closed) return;
		if (this.#reading) {
			this.#again = true;
			return;
		}
		this.#reading = this.#readAll().finally(() => {
			this.#reading = null;
			if (this.#again) {
				this.#again = false;
				this.read();
			} else this.#schedule();
		});
	}

	async #page(offset: number, limit: number): Promise<FileLines> {
		return this.#o.request<FileLines>('file.read', { path: this.#o.path, offset, limit, ...(this.#o.machine ? { on: this.#o.machine } : {}) }, { timeoutMs: 30_000 });
	}

	async #readAll(): Promise<void> {
		try {
			for (;;) {
				const overlap = this.#next > 1 && this.#held !== null;
				const p = await this.#page(overlap ? this.#next - 1 : this.#next, PAGE_LINES);
				if (this.#closed) return;
				const total = typeof p.lines === 'number' ? p.lines : 0;
				const text = typeof p.text === 'string' ? p.text : '';
				const complete = text.endsWith('\n') ? text : text.slice(0, text.lastIndexOf('\n') + 1);
				const lines = complete ? complete.slice(0, -1).split('\n') : [];
				// Shrunk below what we hold, or the held line changed: another file under the same path.
				if (total < this.#next - 1 || (overlap && lines.shift() !== this.#held)) {
					this.#reset();
					continue;
				}
				const wasLoaded = this.#loaded;
				if (lines.length) {
					const r = claudeReducer.reduce(this.state, lines);
					this.#next += lines.length;
					this.#held = lines.at(-1)!;
					if (wasLoaded && (r.changed.length || r.removed.length)) this.#o.changed({ type: 'turns', ...r });
				}
				const done = lines.length === 0 || this.#next > total;
				if (done) {
					const first = !this.#loaded || this.#problem !== null;
					this.#loaded = true;
					this.#attempt = 0;
					this.#problem = null;
					if (first) this.#o.changed({ type: 'replaced' });
					return;
				}
			}
		} catch (e) {
			if (this.#closed) return;
			const msg = e instanceof Error ? e.message : String(e);
			const missing = /not[_ ]found|no such file|ENOENT/i.test(msg) || (e as { kind?: string }).kind === 'not_found';
			if (missing && !this.#loaded) {
				// Before the first prompt Claude has no file yet (U6): empty, no problem.
				this.#loaded = true;
				this.#o.changed({ type: 'replaced' });
				return;
			}
			this.#problem = `Cannot read the transcript: ${msg}`;
			this.#o.changed({ type: 'facts' });
			const wait = RETRY_MS[Math.min(this.#attempt++, RETRY_MS.length - 1)]!;
			this.#timer?.();
			this.#timer = this.#o.clock.after(wait, () => {
				this.#timer = null;
				this.read();
			});
		}
	}

	#reset(): void {
		this.state = claudeReducer.empty();
		this.#next = 1;
		this.#held = null;
		this.#loaded = false;
	}

	#schedule(): void {
		if (this.#closed || this.#reading || this.#problem) return;
		this.#timer?.();
		this.#timer = null;
		if (!this.#o.working()) return;
		this.#timer = this.#o.clock.after(this.#viewers ? POLL_LIVE_MS : POLL_WORKING_MS, () => {
			this.#timer = null;
			this.read();
		});
	}

	close(): void {
		this.#closed = true;
		this.#timer?.();
		this.#poke?.();
	}
}
