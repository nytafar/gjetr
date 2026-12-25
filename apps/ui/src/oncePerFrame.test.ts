import { describe, expect, it } from 'vitest';
import { oncePerFrame } from './oncePerFrame.ts';
import { atOnce, handFrames } from './testing/frames.ts';

describe('oncePerFrame', () => {
	function counted() {
		const frames = handFrames();
		let runs = 0;
		const ask = oncePerFrame(() => runs++, frames.clock);
		return { frames, ask, runs: () => runs };
	}

	it('runs once per frame however often it is asked, and not without being asked', () => {
		const { frames, ask, runs } = counted();
		for (let i = 0; i < 1000; i++) ask();
		expect(runs()).toBe(0);
		frames.run();
		expect(runs()).toBe(1);
		frames.run();
		expect(runs()).toBe(1);
		ask();
		frames.run();
		expect(runs()).toBe(2);
		expect(frames.waiting()).toBe(0);
	});

	it('runs once when no frame comes', () => {
		const { frames, ask, runs } = counted();
		ask();
		frames.timeOut();
		frames.run();
		expect(runs()).toBe(1);
	});

	it('flushes what waits, and nothing when nothing does', () => {
		const { frames, ask, runs } = counted();
		ask.flush();
		expect(runs()).toBe(0);
		ask();
		ask.flush();
		frames.run();
		expect(runs()).toBe(1);
	});

	it('asks again for what comes while it runs', () => {
		const frames = handFrames();
		let runs = 0;
		const ask = oncePerFrame(() => {
			if (++runs === 1) ask();
		}, frames.clock);
		ask();
		frames.run();
		frames.run();
		expect(runs).toBe(2);
	});

	it('runs each time when every ask is a frame', () => {
		let runs = 0;
		const ask = oncePerFrame(() => runs++, atOnce);
		ask();
		ask();
		expect(runs).toBe(2);
	});
});
