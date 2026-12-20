import { describe, expect, it } from 'vitest';
import { contrast, distance } from '../src/color.ts';
import { derive, deriveAll, FLOORS } from '../src/derive.ts';
import { emitScalesCss, emitThemesCss } from '../src/emit.ts';
import { fromOmarchy, parseColorsToml } from '../src/omarchy.ts';
import { resolveAxes, resolveDisplay } from '../src/scales.ts';
import { DEFAULT_THEME, THEMES } from '../src/themes.ts';
import type { ColorRole } from '../src/types.ts';

const all = THEMES.flatMap(deriveAll);
const standard = THEMES.find((t) => t.id === DEFAULT_THEME)!;
const label = (d: { theme: string; mode: string; oled: boolean }) => `${d.theme} ${d.mode}${d.oled ? ' oled' : ''}`;

describe('the themes in the repo', () => {
	it('expose the expected modes and OLED variants in picker order', () => {
		expect(all.map(label)).toEqual([
			'default dark', 'default dark oled', 'default light',
			'melange dark', 'melange dark oled', 'melange light',
			'miasma dark', 'miasma dark oled',
			'claude dark', 'claude dark oled', 'claude light',
			'cupertino dark', 'cupertino dark oled', 'cupertino light',
			'gruvbox-material dark', 'gruvbox-material dark oled', 'gruvbox-material light',
			'everforest dark', 'everforest dark oled', 'everforest light',
			'srcery dark', 'srcery dark oled',
			'kanagawa-dragon dark', 'kanagawa-dragon dark oled',
			'kanagawa-wave dark', 'kanagawa-wave dark oled',
			'kanagawa-lotus light',
			'zenburn dark', 'zenburn dark oled',
			'mellow dark', 'mellow dark oled',
			'zenbones dark', 'zenbones dark oled', 'zenbones light',
			'forestbones dark', 'forestbones dark oled', 'forestbones light',
			'kanagawabones dark', 'kanagawabones dark oled', 'kanagawabones light',
			'flexoki dark', 'flexoki dark oled', 'flexoki light',
			'ristretto dark', 'ristretto dark oled',
			'ink-bare light',
			'ink-line light',
		]);
	});

	it("the default theme's roles are today's values", () => {
		const night = derive(standard, 'dark').colors;
		expect(night).toMatchObject({ canvas: '#111113', surface: '#18191c', 'surface-raised': '#202125', 'surface-high': '#2a2c31', border: '#2e3036', 'border-strong': '#474a53', text: '#e7e7ea', 'text-muted': '#a2a4ad', 'text-faint': '#6c6f79', accent: '#ecebe5', 'on-accent': '#17181a', link: '#8fb8ff', blocked: '#f5a623', done: '#4ccb8c', working: '#5ea9ff', idle: '#6c6f79', error: '#ff6b63', call: '#3ddc84', hangup: '#ff5a52', 'term-bg': '#0d0d0f', 'term-fg': '#d3d4d8' });
		const day = derive(standard, 'light').colors;
		expect(day).toMatchObject({ canvas: '#eceae3', surface: '#f8f7f3', 'surface-raised': '#ffffff', 'surface-high': '#eae8e1', border: '#dddbd2', text: '#1c1c1f', 'text-muted': '#595b63', 'text-faint': '#8d8f98', accent: '#1c1c1f', link: '#1d5fd3', blocked: '#b76a00', done: '#117a45', working: '#1564d1', error: '#c42f28', 'term-bg': '#fbfaf7' });
		expect(derive(standard, 'dark').moved).toEqual([]);
		expect(derive(standard, 'light').moved).toEqual([]);
	});

	for (const d of all) {
		describe(label(d), () => {
			it('holds the contrast floors and preserves explicit terminal colours', () => {
				const roles = THEMES.find((t) => t.id === d.theme)![d.mode]?.roles;
				for (const [role, floor] of Object.entries(FLOORS) as [ColorRole, number][]) {
					if (role.startsWith('term-') && roles?.[role]) {
						expect(d.colors[role]).toBe(roles[role]);
						continue;
					}
					const on = role.startsWith('term-') ? [d.colors['term-bg']] : [d.colors.surface, d.colors['surface-raised']];
					for (const ground of on) expect(contrast(d.colors[role], ground), `${role} on ${ground}`).toBeGreaterThanOrEqual(floor - 0.02);
				}
				expect(contrast(d.colors['on-accent'], d.colors.accent), 'on-accent').toBeGreaterThanOrEqual(4.48);
			});
			// The states are told apart by glyph in every theme (ADR-0020), colour on top: so the four signals are
			// either apart, or one ink on purpose (a monochrome theme). Two of them run together by accident is not.
			it('keeps the four signals apart, or makes them one ink', () => {
				const s = [d.colors.blocked, d.colors.done, d.colors.working, d.colors.error];
				if (new Set(s).size === 1) return;
				s.forEach((a, i) => s.slice(0, i).forEach((b) => expect(distance(a, b), `${a} ${b}`).toBeGreaterThan(0.05)));
			});
			it('has sixteen terminal colours', () => {
				expect(d.ansi).toHaveLength(16);
				for (const c of d.ansi) expect(c).toMatch(/^#[0-9a-f]{6}$/);
			});
			if (d.oled)
				it('is black, without a shadow', () => {
					expect([d.colors.canvas, d.colors.surface, d.colors['surface-raised'], d.colors['term-bg']]).toEqual(['#000000', '#000000', '#000000', '#000000']);
					expect(d.elev).toEqual(['none', 'none', 'none']);
					expect(contrast(d.colors.border, '#000000')).toBeGreaterThan(1.3);
				});
		});
	}
});

describe('a palette from a host', () => {
	const toml = 'mode = "dark"\naccent = "#f38d70"\nmuted = "#72696a"\nbackground = "#2c2525"\nforeground = "#e6d9db"\nred = "#fd6883"\nyellow = "#f9cc6c"\ngreen = "#adda78"\ncyan = "#85dacc"\nblue = "#f38d70"\nmagenta = "#a8a9eb"\n';
	it('becomes a theme of the one mode it has', () => {
		const t = fromOmarchy('omarchy', 'Ristretto', parseColorsToml(toml));
		expect(t.light).toBeUndefined();
		const d = derive(t, 'dark');
		expect(d.colors.surface).toBe('#2c2525');
		expect(d.ansi[0]).toBe('#2c2525');
		expect(d.ansi[1]).toBe('#fd6883');
	});
	it('is refused when it has no usable background', () => {
		expect(() => fromOmarchy('omarchy', 'x', parseColorsToml('foreground = "#ffffff"\nbackground = "url(evil)"\n'))).toThrow();
	});
});

describe('the outputs', () => {
	it('writes literal CSS, with natt and dag kept as the default theme', () => {
		const css = emitThemesCss(all, DEFAULT_THEME);
		expect(css).toContain(":root[data-theme='natt']");
		expect(css).toContain(":root[data-theme='melange'][data-mode='dark'][data-oled]");
		expect(css).not.toContain('color-mix');
		expect(css).not.toContain('var(');
	});
	it('writes the density, shape and reading tables', () => {
		const css = emitScalesCss();
		expect(css).toContain(":root[data-dens='compact']");
		expect(css).toContain('--gj-space-3: 6px;');
		expect(css).toContain(":root[data-shape='round']");
		expect(css.indexOf("[data-read='l']")).toBeGreaterThan(css.indexOf("[data-dens='airy']"));
	});
	it('resolves the axes from the device', () => {
		expect(resolveAxes('phone', 'auto', 'auto')).toEqual({ density: 'standard', shape: 'soft' });
		expect(resolveAxes('tablet', 'auto', 'auto')).toEqual({ density: 'airy', shape: 'round' });
		expect(resolveAxes('tablet', 'compact', 'auto')).toEqual({ density: 'compact', shape: 'round' });
	});
	it('an ink display lays its own auto over the device class, and a screen moves nothing', () => {
		expect(resolveAxes('phone', 'auto', 'auto', 'screen')).toEqual(resolveAxes('phone', 'auto', 'auto'));
		expect(resolveAxes('tablet', 'auto', 'auto', 'screen')).toEqual(resolveAxes('tablet', 'auto', 'auto'));
		expect(resolveAxes('tablet', 'auto', 'auto', 'ink')).toEqual({ density: 'standard', shape: 'square' });
		expect(resolveAxes('phone', 'airy', 'auto', 'ink')).toEqual({ density: 'airy', shape: 'square' });
		expect(resolveDisplay('auto', true)).toBe('ink');
		expect(resolveDisplay('auto', false)).toBe('screen');
		expect(resolveDisplay('screen', true)).toBe('screen');
	});
});
