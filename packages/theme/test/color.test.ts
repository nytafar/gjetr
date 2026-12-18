import { describe, expect, it } from 'vitest';
import { contrast, distance, lift, mix, turn, withAlpha } from '../src/color.ts';

describe('colour arithmetic', () => {
	it('mixes in Oklab as CSS color-mix does', () => {
		// Chromium: color-mix(in oklab, #e7e7ea 8%, #17181b) computes to #252629.
		expect(mix('#e7e7ea', 8, '#17181b')).toBe('#252629');
		expect(mix('#ffffff', 0, '#123456')).toBe('#123456');
		expect(mix('#ffffff', 100, '#123456')).toBe('#ffffff');
	});
	it('measures WCAG contrast', () => {
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
		expect(contrast('#685742', '#222222')).toBeCloseTo(2.25, 1);
	});
	it('lifts a colour to a floor by lightness, and leaves one that holds', () => {
		const lifted = lift('#685742', ['#222222'], 3);
		expect(contrast(lifted, '#222222')).toBeGreaterThanOrEqual(3);
		expect(contrast(lifted, '#222222')).toBeLessThan(3.1);
		expect(lift('#ffffff', ['#000000'], 4.5)).toBe('#ffffff');
		expect(contrast(lift('#c0c0c0', ['#ffffff', '#eeeeee'], 4.5), '#eeeeee')).toBeGreaterThanOrEqual(4.5);
	});
	it('turns a hue and keeps the lightness', () => {
		const t = turn('#7fb2ff', 62);
		expect(distance(t, '#7fb2ff')).toBeGreaterThan(0.08);
		expect(Math.abs(contrast(t, '#000000') - contrast('#7fb2ff', '#000000'))).toBeLessThan(2);
	});
	it('writes alpha as eight digits', () => {
		expect(withAlpha('#000000', 0.5)).toBe('#00000080');
	});
});
