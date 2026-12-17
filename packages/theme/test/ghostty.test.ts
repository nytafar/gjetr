// The fixtures are Gruvbox (Pavel Pertsev, MIT) as Ghostty theme files, from mbadolato/iTerm2-Color-Schemes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { derive } from '../src/derive.ts';
import { fromGhostty, ghosttyMode, parseGhostty } from '../src/ghostty.ts';

const file = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const dark = file('gruvbox-dark.conf');
const light = file('gruvbox-light.conf');

describe('a Ghostty theme file', () => {
	it('is read: the sixteen and the named colours', () => {
		const g = parseGhostty(dark);
		expect(g.palette).toHaveLength(16);
		expect(g.palette[1]).toBe('#cc241d');
		expect(g.keys).toMatchObject({ background: '#282828', foreground: '#ebdbb2', 'cursor-color': '#ebdbb2', 'selection-background': '#665c54' });
		expect(ghosttyMode(g)).toBe('dark');
		expect(ghosttyMode(parseGhostty(light))).toBe('light');
	});

	it('takes hex without a hash, and leaves out what is not a colour', () => {
		const g = parseGhostty('background = 101010\nforeground = #EEEEEE\npalette = 3=#zzzzzz\npalette = 99=#ffffff\nfont-size = 12\n');
		expect(g.keys).toEqual({ background: '#101010', foreground: '#eeeeee' });
		expect(g.palette).toEqual([]);
	});

	it('becomes a theme with both modes, each file in the mode its background says', () => {
		const t = fromGhostty('gruvbox', 'Gruvbox', [light, dark], 'Gruvbox by Pavel Pertsev, MIT');
		expect(t.dark?.seeds).toMatchObject({ ground: '#282828', ink: '#ebdbb2', red: '#fb4934', blue: '#83a598' });
		// On the light ground the darker of each pair reads better: there that is the bright colour.
		expect(t.light?.seeds).toMatchObject({ ground: '#fbf1c7', red: '#9d0006', green: '#79740e' });
		expect(() => fromGhostty('x', 'X', [dark, dark])).toThrow(/two dark/);
	});

	it('draws in the terminal as the file has it: nothing is lifted', () => {
		const t = fromGhostty('gruvbox', 'Gruvbox', [dark, light]);
		const d = derive(t, 'dark');
		expect(d.ansi).toEqual(parseGhostty(dark).palette);
		expect(d.colors).toMatchObject({ 'term-bg': '#282828', 'term-fg': '#ebdbb2', 'term-cursor': '#ebdbb2', 'term-selection': '#665c54' });
		expect(d.moved.filter((m) => m.role.startsWith('term-'))).toEqual([]);
		// The light file's selection is its text colour (meant with inverted text): the computed wash stands in.
		expect(t.light?.roles?.['term-selection']).toBeUndefined();
	});

	it('refuses a file without a background or a full palette', () => {
		expect(() => fromGhostty('x', 'X', ['foreground = #ffffff'])).toThrow(/background/);
		expect(() => fromGhostty('x', 'X', ['background = #000000\nforeground = #ffffff\npalette = 0=#000000'])).toThrow(/palette 1/);
	});

	it('keeps a dim terminal text a theme set by hand', () => {
		const t = fromGhostty('dim', 'Dim', ['background = #202020\nforeground = #808080\n' + Array.from({ length: 16 }, (_, i) => `palette = ${i}=#808080`).join('\n')]);
		expect(derive(t, 'dark').colors['term-fg']).toBe('#808080');
	});
});
