import type { Clock } from '@gjetr-live/protocol';

export const systemClock: Clock = {
	now: () => Date.now(),
	after(ms, fn) {
		const t = setTimeout(fn, ms);
		return () => clearTimeout(t);
	},
};
