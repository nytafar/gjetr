// The tokens.css → Kotlin generator (gen-kotlin.mjs): what the Compose chrome reads must be what the sheet says.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain ES module without types
import { ICONS, argb, camel, elementPath, iconsKotlin, parseTokens, tokensKotlin } from '../gen-kotlin.mjs';
import { icons } from 'lucide';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

describe('gen-kotlin', () => {
	it('reads both palettes with the same names, and the derived colours per theme', () => {
		const { palettes } = parseTokens(css);
		expect([...palettes.natt.keys()]).toEqual([...palettes.dag.keys()]);
		expect(palettes.natt.get('canvas')).toBe('0xFF111113');
		expect(palettes.dag.get('canvas')).toBe('0xFFECEAE3');
		// rgba keeps its alpha; color-mix with transparent is the colour at that share.
		expect(palettes.natt.get('scrim')).toBe('0x8C000000');
		expect(palettes.natt.get('blocked-soft')).toBe('0x24F5A623');
		expect(palettes.dag.get('blocked-soft')).toBe('0x24B76A00');
		expect(palettes.natt.get('call-soft')).toBe('0x293DDC84');
	});

	it('turns sizes, durations and the easing into Compose values, and skips what Compose cannot take', () => {
		const { values, skipped } = parseTokens(css);
		expect(values.get('bar')).toMatchObject({ kind: 'dp', kotlin: '52.dp' });
		expect(values.get('text-base')).toMatchObject({ kind: 'sp', kotlin: '15.sp' });
		expect(values.get('dur')).toMatchObject({ kind: 'ms', kotlin: '200' });
		expect(values.get('pulse')).toMatchObject({ kind: 'ms', kotlin: '1800' });
		expect(values.get('ease')?.kotlin).toBe('CubicBezierEasing(0.2f, 0f, 0f, 1f)');
		expect(values.get('weight-bold')).toMatchObject({ kind: 'int', kotlin: '650' });
		// The reduced-motion block is the system's to apply, not a third set of durations.
		expect(values.get('dur-fast')?.kotlin).toBe('120');
		expect(skipped.some((s: string) => s.startsWith('font-ui'))).toBe(true);
	});

	it('writes a Kotlin file with every palette entry in both themes', () => {
		const kt = tokensKotlin(css);
		const { palettes } = parseTokens(css);
		for (const name of palettes.natt.keys()) expect(kt).toContain(`val ${camel(name)}: Color,`);
		expect(kt.match(/= Color\(0x/g)?.length).toBe(palettes.natt.size * 2);
		expect(kt).toContain('val bar: Dp = 52.dp');
		expect(kt).toContain('const val durMs: Int = 200');
	});

	it('draws every Lucide element type as path data', () => {
		expect(elementPath(['line', { x1: '2', y1: '2', x2: '22', y2: '22' }])).toBe('M2 2L22 22');
		expect(elementPath(['circle', { cx: '12', cy: '12', r: '3' }])).toBe('M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0');
		expect(elementPath(['rect', { x: '3', y: '3', width: '18', height: '18' }])).toBe('M3 3h18v18h-18Z');
		expect(elementPath(['polyline', { points: '1 2 3 4' }])).toBe('M1 2L3 4');
		expect(argb('#3ddc84')).toBe('0xFF3DDC84');
	});

	it('has every icon the chrome uses', () => {
		const kt = iconsKotlin(icons, { 'claude-code': '<path d="M0 0L1 1"/>' }, '1.75');
		for (const id of ICONS) expect(kt).toContain(`line("${id}"`);
		expect(kt).toContain('val ClaudeCode: ImageVector');
		expect(kt).toContain('strokeLineWidth = 1.75f');
		// The raw path data too, for a notification's large icon.
		expect(kt).toContain('val ClaudeCode: List<String> = listOf("M0 0L1 1")');
		expect(kt).toContain('val Bot: List<String> = listOf(');
	});
});
