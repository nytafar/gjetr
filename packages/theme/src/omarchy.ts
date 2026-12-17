// Omarchy's `colors.toml` → a theme of one mode. The file is flat `key = "#rrggbb"` lines (and `mode`), so
// it is read here without a TOML parser. The terminal's sixteen follow Omarchy's own terminal templates:
// black is the background, white the foreground, bright black `muted`.
import type { ModeSource, ThemeSource } from './types.ts';

/** The `key = "value"` pairs of a colors.toml. */
export function parseColorsToml(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const m = /^\s*([a-z_0-9]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/i.exec(line);
		if (m?.[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2];
	}
	return out;
}

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * A theme from an Omarchy palette. Throws when a colour it cannot do without (background, foreground) is
 * missing or is not a hex colour: a palette from outside is checked, never trusted.
 */
export function fromOmarchy(id: string, name: string, colors: Record<string, string>, credit?: string): ThemeSource {
	const get = (key: string, ...fallbacks: string[]): string => {
		for (const k of [key, ...fallbacks]) {
			const v = colors[k];
			if (v !== undefined && HEX.test(v)) return v.toLowerCase();
		}
		throw new Error(`colors.toml: no usable ${key}`);
	};
	const opt = (key: string): string | undefined => {
		const v = colors[key];
		return v !== undefined && HEX.test(v) ? v.toLowerCase() : undefined;
	};
	const light = colors.mode === 'light';
	const bg = get('background');
	const fg = get('foreground');
	const src: ModeSource = {
		seeds: {
			ground: bg,
			ink: fg,
			accent: get('accent', 'blue', 'foreground'),
			tint: opt('muted'),
			red: get('red', 'foreground'),
			amber: get('yellow', 'orange', 'foreground'),
			green: get('green', 'foreground'),
			blue: get('blue', 'cyan', 'foreground'),
			magenta: opt('magenta'),
			cyan: opt('cyan'),
		},
		roles: {
			...(opt('dark_background') && !light ? { canvas: opt('dark_background') } : {}),
			...(opt('lighter_background') && !light ? { 'surface-high': opt('lighter_background') } : {}),
			...(opt('light_foreground') ? { 'text-muted': opt('light_foreground') } : {}),
			...(opt('muted') ? { 'text-faint': opt('muted') } : {}),
			...(opt('selection') ? { 'term-selection': opt('selection') } : {}),
			'term-bg': bg,
			'term-fg': fg,
		},
		ansi: [
			bg, get('red', 'foreground'), get('green', 'foreground'), get('yellow', 'foreground'), get('blue', 'foreground'), get('magenta', 'foreground'), get('cyan', 'foreground'), fg,
			get('muted', 'dark_foreground', 'foreground'), get('bright_red', 'red', 'foreground'), get('bright_green', 'green', 'foreground'), get('bright_yellow', 'yellow', 'foreground'),
			get('bright_blue', 'blue', 'foreground'), get('bright_magenta', 'magenta', 'foreground'), get('bright_cyan', 'cyan', 'foreground'), get('bright_foreground', 'foreground'),
		],
	};
	return { id, name, credit, [light ? 'light' : 'dark']: src };
}
