import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { callPlace, dragWidth, type FramePrefs, frameLayout, type Size } from './layout.js';

interface Case {
	name: string;
	window: Size;
	prefs: FramePrefs;
	expect: ReturnType<typeof frameLayout>;
	call?: { chief: string; agent: string };
}
const { cases } = JSON.parse(readFileSync(new URL('../../../../fixtures/frame/layout.json', import.meta.url), 'utf8')) as { cases: Case[] };

describe('frameLayout (fixtures/frame/layout.json)', () => {
	for (const c of cases) {
		it(c.name, () => {
			const got = frameLayout(c.window, c.prefs);
			expect(got).toEqual(c.expect);
			if (c.call) expect({ chief: callPlace(got, 'chief'), agent: callPlace(got, 'agent') }).toEqual(c.call);
		});
	}
});

describe('dragWidth', () => {
	it('snaps within reach and clamps', () => {
		expect(dragWidth(330)).toEqual({ width: 340, snapped: true });
		expect(dragWidth(310)).toEqual({ width: 310, snapped: false });
		expect(dragWidth(100)).toEqual({ width: 240, snapped: false });
		expect(dragWidth(900)).toEqual({ width: 480, snapped: false });
	});
});
