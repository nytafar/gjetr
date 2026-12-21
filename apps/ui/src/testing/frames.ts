// Frames for the tests of what draws once per frame (oncePerFrame.ts).
import type { FrameClock } from '../oncePerFrame.ts';

/** Every message is its own frame: the work runs as it is asked for. */
export const atOnce: FrameClock = {
	frame: (run) => {
		run();
		return () => {};
	},
	after: () => () => {},
};

/** Frames that come when the test says so. */
export function handFrames() {
	const frames = new Set<() => void>();
	const timers = new Set<() => void>();
	const add = (to: Set<() => void>, run: () => void) => {
		const entry = () => run();
		to.add(entry);
		return () => void to.delete(entry);
	};
	const fire = (from: Set<() => void>) => {
		for (const run of [...from]) {
			from.delete(run);
			run();
		}
	};
	return {
		clock: { frame: (run) => add(frames, run), after: (_ms, run) => add(timers, run) } satisfies FrameClock,
		/** The next frame. */
		run: () => fire(frames),
		/** The wait is over with no frame: a hidden page. */
		timeOut: () => fire(timers),
		waiting: () => frames.size + timers.size,
	};
}
