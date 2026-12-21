// Drawing at most once per frame. Android stops a hidden WebView's page: what the app posts meanwhile waits, and
// comes one message after another when the page wakes. Every message is still applied as it comes; the drawing
// waits for the frame, so a page that was away goes from old to current in one step.

/** How long the work waits for a frame that does not come: a hidden page gets none, and still reports what changed. */
export const FRAME_WAIT_MS = 100;

/** What calls the work back, for tests. */
export interface FrameClock {
	/** Calls back at the next frame; the answer takes it back. */
	frame(run: () => void): () => void;
	/** Calls back after a time; the answer takes it back. */
	after(ms: number, run: () => void): () => void;
}

const browser: FrameClock = {
	frame: (run) => {
		const id = requestAnimationFrame(run);
		return () => cancelAnimationFrame(id);
	},
	after: (ms, run) => {
		const id = setTimeout(run, ms);
		return () => clearTimeout(id);
	},
};

export interface OncePerFrame {
	/** The work runs at the next frame, once however often it is asked for. */
	(): void;
	/** Runs the work now if it was asked for: before something that reads what it leaves behind. */
	flush(): void;
}

export function oncePerFrame(work: () => void, clock: FrameClock = browser): OncePerFrame {
	let asked = false;
	let stops: Array<() => void> = [];
	const flush = () => {
		if (!asked) return;
		asked = false;
		for (const stop of stops) stop();
		stops = [];
		work();
	};
	const ask = () => {
		if (asked) return;
		asked = true;
		const timer = clock.after(FRAME_WAIT_MS, flush);
		const frame = clock.frame(flush);
		if (asked) stops = [timer, frame];
	};
	return Object.assign(ask, { flush });
}
