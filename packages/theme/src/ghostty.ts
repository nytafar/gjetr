// A Ghostty theme file → a theme of one mode: a starting point to tune by hand, not a finished theme. The
// file is `key = value` lines: `palette = N=#rrggbb` for the sixteen, and background, foreground,
// cursor-color, cursor-text, selection-background, selection-foreground. The terminal gets the file's
// colours as they are; the app's own roles are computed from them.
import { contrast, lightness } from './color.ts';
import type { Ansi, ModeSource, ThemeSource } from './types.ts';

export interface GhosttyTheme {
	palette: (string | undefined)[];
	keys: Record<string, string>;
}

const HEX = /^#?([0-9a-f]{6})$/i;
const hex = (v: string | undefined): string | undefined => {
	const m = v === undefined ? null : HEX.exec(v.trim());
	return m?.[1] !== undefined ? `#${m[1].toLowerCase()}` : undefined;
};

/** The lines of a Ghostty theme file. What is not a colour it knows is left out. */
export function parseGhostty(text: string): GhosttyTheme {
	const out: GhosttyTheme = { palette: [], keys: {} };
	for (const line of text.split('\n')) {
		const m = /^\s*([a-z-]+)\s*=\s*(.+?)\s*$/i.exec(line);
		if (m?.[1] === undefined || m[2] === undefined) continue;
		if (m[1] === 'palette') {
			const p = /^(\d+)\s*=\s*(\S+)$/.exec(m[2]);
			const n = Number(p?.[1]);
			const c = hex(p?.[2]);
			if (p && c && n >= 0 && n < 16) out.palette[n] = c;
		} else {
			const c = hex(m[2]);
			if (c) out.keys[m[1]] = c;
		}
	}
	return out;
}

/** Is this file a light theme? By its background. */
export const ghosttyMode = (g: GhosttyTheme): 'light' | 'dark' => (lightness(g.keys.background ?? '#000000') > 0.6 ? 'light' : 'dark');

/**
 * One mode from a Ghostty theme. Throws when the background, the foreground or one of the sixteen is
 * missing. The rules, each one a first guess: a signal is the normal or the bright colour of its hue,
 * whichever reads better on the background; the accent is that blue; the tint is bright black. A selection
 * colour too close to the text is left out (the file means it with its own text colour, which the app's
 * terminals do not take), and the theme's computed wash is used.
 */
export function ghosttySource(g: GhosttyTheme): ModeSource {
	const need = (v: string | undefined, what: string): string => {
		if (v === undefined) throw new Error(`ghostty theme: no usable ${what}`);
		return v;
	};
	const bg = need(g.keys.background, 'background');
	const fg = need(g.keys.foreground, 'foreground');
	const ansi = Array.from({ length: 16 }, (_, i) => need(g.palette[i], `palette ${i}`)) as Ansi;
	const pick = (i: number): string => {
		const a = ansi[i] as string;
		const b = ansi[i + 8] as string;
		return contrast(b, bg) > contrast(a, bg) ? b : a;
	};
	const sel = g.keys['selection-background'];
	return {
		seeds: { ground: bg, ink: fg, accent: pick(4), tint: ansi[8] as string, red: pick(1), amber: pick(3), green: pick(2), blue: pick(4), magenta: pick(5), cyan: pick(6) },
		roles: {
			'term-bg': bg,
			'term-fg': fg,
			...(g.keys['cursor-color'] ? { 'term-cursor': g.keys['cursor-color'] } : {}),
			...(sel && contrast(sel, fg) >= 3 ? { 'term-selection': sel } : {}),
		},
		ansi,
	};
}

/** A theme from one or two Ghostty files; each lands in the mode its background says. */
export function fromGhostty(id: string, name: string, files: string[], credit?: string): ThemeSource {
	const theme: ThemeSource = { id, name, ...(credit ? { credit } : {}) };
	for (const text of files) {
		const g = parseGhostty(text);
		const mode = ghosttyMode(g);
		if (theme[mode]) throw new Error(`ghostty theme: two ${mode} files`);
		theme[mode] = ghosttySource(g);
	}
	return theme;
}
