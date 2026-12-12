/** Time source for core packages, which may not use host timer globals. */
export interface Clock {
	now(): number;
	/** Runs fn after ms; returns a cancel function. */
	after(ms: number, fn: () => void): () => void;
}

/** Manual clock for tests: time only moves on advance(). */
export interface FakeClock extends Clock {
	advance(ms: number): void;
	/** Number of pending timers. */
	pending(): number;
}

export function fakeClock(start = 0): FakeClock {
	let now = start;
	let seq = 0;
	const timers = new Map<number, { at: number; fn: () => void }>();
	return {
		now: () => now,
		after(ms, fn) {
			const id = ++seq;
			timers.set(id, { at: now + Math.max(0, ms), fn });
			return () => void timers.delete(id);
		},
		advance(ms) {
			const end = now + ms;
			for (;;) {
				let next: [number, { at: number; fn: () => void }] | undefined;
				for (const e of timers) if (e[1].at <= end && (!next || e[1].at < next[1].at || (e[1].at === next[1].at && e[0] < next[0]))) next = e;
				if (!next) break;
				timers.delete(next[0]);
				now = next[1].at;
				next[1].fn();
			}
			now = end;
		},
		pending: () => timers.size,
	};
}
