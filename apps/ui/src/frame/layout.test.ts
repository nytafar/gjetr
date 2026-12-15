import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { callPlace, dragWidth, type FramePrefs, frameLayout, LIMITS, pin, pinOffer, type Side, type Size } from './layout.js';

interface Case {
	name: string;
	window: Size;
	prefs: FramePrefs;
	expect: ReturnType<typeof frameLayout>;
	call?: { chief: string; agent: string };
}
interface PinCase {
	name: string;
	window: Size;
	prefs: FramePrefs;
	side: Side;
	offer: ReturnType<typeof pinOffer>;
	then: FramePrefs;
}
const { cases, pins } = JSON.parse(readFileSync(new URL('../../../../fixtures/frame/layout.json', import.meta.url), 'utf8')) as { cases: Case[]; pins: PinCase[] };

describe('frameLayout (fixtures/frame/layout.json)', () => {
	for (const c of cases) {
		it(c.name, () => {
			const got = frameLayout(c.window, c.prefs);
			expect(got).toEqual(c.expect);
			if (c.call) expect({ chief: callPlace(got, 'chief'), agent: callPlace(got, 'agent') }).toEqual(c.call);
		});
	}
});

describe('pin (fixtures/frame/layout.json)', () => {
	for (const c of pins) {
		it(c.name, () => {
			const layout = frameLayout(c.window, c.prefs);
			expect(pinOffer(layout, c.side)).toBe(c.offer);
			expect(pin(c.prefs, layout, c.side)).toEqual(c.then);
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

describe('the settings page', () => {
	it('turns two-pane at the width the policy docks from', () => {
		// The page decides by its own width in CSS (a container query); the number has to be the policy's.
		const css = readFileSync(new URL('../styles/ui.css', import.meta.url), 'utf8');
		const m = /@container gj-settings \(min-width: (\d+)px\)/.exec(css);
		expect(Number(m?.[1])).toBe(LIMITS.dockFrom);
	});
});
