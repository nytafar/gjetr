// SeenTracker: shares "a person looked at this agent" as `herdr.seen=<turn>` (herdr-app
// docs/labels.md), for one terminal. Rules learned from Gjetr Obsidian's tracker, written anew:
// - only while someone is really looking (the caller decides and says so with setLooking);
// - once per turn while it stays on screen, so a "mark unread" elsewhere is not overruled by a
//   screen nobody watches; looking away forgets, looking again raises it again;
// - only to raise it, and also when it is missing; never for a terminal that is not live or has
//   no status (not an agent);
// - a turn ends with `status`, then `turn`: evaluating on every change decides on the turn event.
// No I/O: the write is injected.
import { seenTurn, type HerdrTerminal } from './state.ts';

export type SeenTerminal = Pick<HerdrTerminal, 'state' | 'status' | 'turn' | 'labels'>;

export class SeenTracker {
	#looking = false;
	/** The turn the last decision was taken at while looking; null when not looking. */
	#looked: number | null = null;
	#terminal: SeenTerminal | null = null;
	readonly #write: (turn: number) => Promise<unknown>;

	constructor(write: (turn: number) => Promise<unknown>) {
		this.#write = write;
	}

	get looking(): boolean {
		return this.#looking;
	}

	setLooking(looking: boolean): void {
		this.#looking = looking;
		this.#evaluate();
	}

	/** The terminal's record changed, or is gone (null). */
	update(terminal: SeenTerminal | null): void {
		this.#terminal = terminal;
		this.#evaluate();
	}

	#evaluate(): void {
		if (!this.#looking) {
			this.#looked = null;
			return;
		}
		const t = this.#terminal;
		if (!t || t.state !== 'live' || t.status === null) return;
		const turn = t.turn;
		if (this.#looked === turn) return;
		this.#looked = turn;
		const seen = seenTurn(t);
		if (seen !== null && seen >= turn) return;
		this.#write(turn).catch(() => {
			// Not written: the next change while still looking tries again.
			if (this.#looked === turn) this.#looked = null;
		});
	}
}
