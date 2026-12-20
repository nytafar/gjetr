import { describe, expect, it } from 'vitest';
import { derive } from '../src/derive.ts';
import { THEMES } from '../src/themes.ts';
import { emitScalesCss } from '../src/emit.ts';
import { AGENT_STATES, STATE_GLYPHS } from '../src/states.ts';

describe('the agent states’ glyphs (ADR-0020)', () => {
	it('give every state a glyph of its own', () => {
		const glyphs = AGENT_STATES.map((s) => STATE_GLYPHS[s]);
		expect(glyphs.every((g) => typeof g === 'string' && g.length > 0)).toBe(true);
		expect(new Set(glyphs).size).toBe(AGENT_STATES.length);
	});
	it('reach the sheets', () => {
		const css = emitScalesCss();
		for (const s of AGENT_STATES) expect(css).toContain(`--gj-glyph-${s}: '${STATE_GLYPHS[s]}';`);
	});
});

describe('the Ink themes (ADR-0020)', () => {
	const grey = (c: string) => {
		const h = c.replace('#', '').slice(0, 6);
		const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
		return r === g && g === b;
	};
	for (const id of ['ink-bare', 'ink-line']) {
		it(`${id} is light only, and every role of the app's own surfaces is a grey`, () => {
			const t = THEMES.find((x) => x.id === id)!;
			expect(t.dark).toBeUndefined();
			const d = derive(t, 'light');
			expect(d.moved).toEqual([]);
			for (const [role, c] of Object.entries(d.colors)) if (!role.startsWith('term-') || role === 'term-bg' || role === 'term-fg') expect(grey(c), `${role} ${c}`).toBe(true);
		});
	}
	it('Bare has no lines, Line draws them in ink', () => {
		expect(derive(THEMES.find((x) => x.id === 'ink-bare')!, 'light').colors.border).toBe('#ffffff');
		expect(derive(THEMES.find((x) => x.id === 'ink-line')!, 'light').colors.border).toBe('#000000');
	});
});
