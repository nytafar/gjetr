// The Kotlin generator (gen-kotlin.mjs): what the Compose chrome and the terminals read must be what packages/theme
// derives and what the sheet says.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain ES module without types
import { ICONS, argb, camel, elementPath, iconsKotlin, loadTheme, parseTokens, tokensKotlin } from '../gen-kotlin.mjs';
import { icons } from 'lucide';
import { AGENT_STATES, DENSITY, STATE_GLYPHS, THEMES, deriveAll } from '../../../packages/theme/src/index.ts';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const theme = await loadTheme();
/** The sheet as it will be once its palettes and the density's values live in generated sheets. */
const bare = css
	.replace(/:root,\s*:root\[data-theme='natt'\]\s*\{[^}]*\}/, '')
	.replace(/:root\[data-theme='dag'\]\s*\{[^}]*\}/, '')
	.replace(/\s--gj-(space-\d|radius-(xs|s|m|l|xl)|bar|strip|row-roomy|row-tight|text-[a-z0-9]+):[^;]*;/g, '');

describe('gen-kotlin', () => {
	it('finds no palette in the sheet: the colours of a theme come from packages/theme', () => {
		const { palettes } = parseTokens(css);
		expect(palettes.natt.size).toBe(0);
		expect(palettes.dag.size).toBe(0);
		// The colours and their soft grounds are in what is written: rgba keeps its alpha, and a color-mix with
		// transparent is the colour at that share.
		const kt = tokensKotlin(css, theme);
		for (const value of ['0xFF111113', '0xFFECEAE3', '0x8C000000', '0x24F5A623', '0x24B76A00', '0x293DDC84']) expect(kt, value).toContain(`Color(${value})`);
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

	it('writes the fonts the settings offer, their assets, and the defaults', () => {
		const kt = tokensKotlin(css, theme);
		expect(kt).toContain('const val DEFAULT_UI: String = "geist"');
		expect(kt).toContain('const val DEFAULT_READ: String = "ui"');
		expect(kt).toContain('const val DEFAULT_MONO: String = "adwaita"');
		expect(kt).toContain('val READ: List<String> = listOf("ui", "literata", "newsreader")');
		expect(kt).toContain('GjFontInfo("space", "ui", "Space Grotesk", listOf(GjFontFace("ui/typefaces/SpaceGrotesk-Variable.ttf", weightMin = 300, weightMax = 700, italic = false))),');
		expect(kt).toContain('GjFontFace("ui/typefaces/IosevkaTerm-Bold.ttf", weightMin = 700, weightMax = 700, italic = false)');
		expect(kt).toContain('sizeFactor = 1.2f');
		expect(kt).toContain('val COMPOSE_WEIGHTS: List<Int> = listOf(400, 500, 600, 650, 700)');
	});

	it('writes every theme, mode and OLED switch as a palette, with every field the sheet had', () => {
		const kt = tokensKotlin(css, theme);
		const { palettes } = parseTokens(css);
		for (const name of palettes.natt.keys()) if (name !== 'shadow') expect(kt).toContain(`val ${camel(name)}: Color,`);
		for (const name of ['surfaceTop', 'tint', 'danger', 'warning', 'success', 'info', 'focus', 'selection', 'termCursor', 'termSelection']) expect(kt).toContain(`val ${name}: Color,`);
		expect(kt).toContain('val ansi: List<Color>,');
		const all = THEMES.flatMap((t) => deriveAll(t));
		for (const d of all) expect(kt).toContain(`"${d.theme}/${d.mode}${d.oled ? '/oled' : ''}" to `);
		// Each palette: its roles and softs as fields, and its sixteen.
		const fields = theme.COLOR_ROLES.length + parseTokens(css).softs.length;
		expect(kt.match(/^ {4}[a-zA-Z0-9]+ = Color\(0x/gm)?.length).toBe(all.length * fields);
		expect(kt.match(/ansi = listOf\(Color/g)?.length).toBe(all.length);
		expect(kt).toContain('val bar: Dp = 52.dp');
		expect(kt).toContain('const val durMs: Int = 200');
	});

	it("keeps the default theme's two palettes where the sheet had them, softs included", () => {
		const kt = tokensKotlin(css, theme);
		const fn = (name: string) => kt.slice(kt.indexOf(`private fun ${name}()`), kt.indexOf('\n)\n', kt.indexOf(`private fun ${name}()`)));
		const night = fn('pDefaultDark');
		const day = fn('pDefaultLight');
		const { palettes } = parseTokens(css);
		for (const [name, value] of palettes.natt) if (name !== 'shadow') expect(night).toContain(`    ${camel(name)} = Color(${value}),`);
		for (const [name, value] of palettes.dag) if (name !== 'shadow') expect(day).toContain(`    ${camel(name)} = Color(${value}),`);
		expect(night).toContain('scrim = Color(0x8C000000)');
		expect(night).toContain('blockedSoft = Color(0x24F5A623)');
		expect(day).toContain('blockedSoft = Color(0x24B76A00)');
		expect(fn('pDefaultDarkOled')).toContain('oled = true');
		expect(fn('pDefaultDarkOled')).toContain('canvas = Color(0xFF000000)');
	});

	it('lists the themes with the modes each has, and the lookup by theme, mode and OLED', () => {
		const kt = tokensKotlin(css, theme);
		for (const t of THEMES) expect(kt).toContain(`GjThemeInfo("${t.id}", "${t.name}", light = ${!!t.light}, dark = ${!!t.dark}`);
		expect(kt).toContain('const val DEFAULT: String = "default"');
		expect(kt).toContain('const val HOST: String = "omarchy"');
		expect(kt).toContain('fun palette(id: String, dark: Boolean, oled: Boolean = false): GjPalette?');
		// A palette that arrives at runtime is made with the same fields and softs.
		expect(kt).toContain('fun of(isDark: Boolean, oled: Boolean, color: (String) -> Color?, ansi: List<Color>): GjPalette?');
		expect(kt).toContain('blockedSoft = soft("blocked", 0.14f),');
	});

	it('writes the density, shape and reading tables, and what auto means, from packages/theme', () => {
		const kt = tokensKotlin(css, theme);
		for (const id of Object.keys(DENSITY)) expect(kt).toContain(`GjDensity("${id}", space1 = `);
		expect(kt).toContain(`bar = ${DENSITY.airy.bar}.dp`);
		expect(kt).toContain('GjShape("round", radius = 12.dp, radiusXs = 6.dp, radiusS = 12.dp, radiusM = 18.dp, radiusL = 24.dp, radiusXl = 36.dp, radiusPill = 999.dp)');
		expect(kt).toContain('GjShape("square", radius = 0.dp, radiusXs = 0.dp, radiusS = 0.dp, radiusM = 0.dp, radiusL = 0.dp, radiusXl = 0.dp, radiusPill = 0.dp)');
		expect(kt).toContain('GjReading("m", prose = 16.sp, proseLeading = 1.55f, measure = 56)');
		expect(kt).toContain(`const val PHONE_DENSITY: String = "standard"`);
		expect(kt).toContain(`const val TABLET_SHAPE: String = "round"`);
		expect(kt).toContain(`const val INK_SHAPE: String = "crisp"`);
	});

	it('writes the state glyphs and a palette without washes for the ink display (ADR-0020)', () => {
		const kt = tokensKotlin(css, theme);
		for (const st of AGENT_STATES) expect(kt).toContain(`const val ${st.toUpperCase()}: String = "${STATE_GLYPHS[st]}"`);
		expect(kt).toContain('fun forInk(): GjPalette = copy(blockedSoft = Color.Transparent');
	});

	it('works from a sheet without its palette blocks and without the values the density owns', () => {
		expect(bare).not.toContain("data-theme='natt'");
		expect(bare).not.toContain('--gj-space-4');
		const parsed = parseTokens(bare);
		expect(parsed.palettes.natt.size).toBe(0);
		expect(parsed.softs.map((s: { name: string }) => s.name)).toContain('blocked-soft');
		const kt = tokensKotlin(bare, theme);
		expect(kt).toContain('val space4: Dp = 12.dp');
		expect(kt).toContain('val radiusS: Dp = 8.dp');
		expect(kt).toContain('val textBase: TextUnit = 15.sp');
		expect(kt).toContain('val bar: Dp = 52.dp');
		expect(kt).toContain('blockedSoft = Color(0x24F5A623)');
	});

	it('draws every Lucide element type as path data', () => {
		expect(elementPath(['line', { x1: '2', y1: '2', x2: '22', y2: '22' }])).toBe('M2 2L22 22');
		expect(elementPath(['circle', { cx: '12', cy: '12', r: '3' }])).toBe('M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0');
		expect(elementPath(['rect', { x: '3', y: '3', width: '18', height: '18' }])).toBe('M3 3h18v18h-18Z');
		expect(elementPath(['polyline', { points: '1 2 3 4' }])).toBe('M1 2L3 4');
		expect(argb('#3ddc84')).toBe('0xFF3DDC84');
		// packages/theme writes a colour with alpha as #rrggbbaa.
		expect(argb('#5ea9ff4d')).toBe('0x4D5EA9FF');
		expect(argb('#0000008c')).toBe('0x8C000000');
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
