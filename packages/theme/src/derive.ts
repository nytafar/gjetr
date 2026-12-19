// Seeds → roles (ADR-0016). One pure function, used by the generator for the themes in the repo and by the
// host for a palette that arrives at runtime, so the pages, Compose and the terminal all get the same
// finished values and nothing else computes a colour.
import { atLightness, brighten, chromaHue, contrast, distance, lift, lightness, mix, turn, withAlpha } from './color.ts';
import type { ColorRole, Derived, Mix, Mode, ModeSource, Moved, ThemeSource } from './types.ts';

const MIX: Record<Mode, Mix> = {
	dark: { canvas: 28, raised: 4, high: 8, top: 13, border: 15, borderStrong: 30, muted: 66, faint: 54 },
	light: { canvas: 5, raised: 0, high: 5, top: 9, border: 14, borderStrong: 34, muted: 72, faint: 58 },
};

/** The contrast a role must have on the surfaces it is drawn on. */
export const FLOORS: Partial<Record<ColorRole, number>> = {
	text: 7,
	'text-muted': 4.5,
	'text-faint': 3,
	link: 4.5,
	accent: 3,
	danger: 3,
	warning: 3,
	success: 3,
	info: 3,
	focus: 3,
	blocked: 3,
	done: 3,
	working: 3,
	error: 3,
	call: 3,
	hangup: 3,
	'term-fg': 7,
	'term-cursor': 3,
};

/** Two signals closer than this (Oklab) read as one colour. */
const APART = 0.07;
/** The default theme's signal hues, for a theme whose own collapse into each other. */
const FALLBACK = { red: '#ff6b63', amber: '#f5a623', green: '#4ccb8c', blue: '#5ea9ff' };

const SHADOW: Record<Mode, [string, string, string]> = {
	dark: ['none', '0 8px 28px rgba(0, 0, 0, 0.5)', '0 -8px 32px rgba(0, 0, 0, 0.5)'],
	light: ['0 1px 2px rgba(60, 52, 30, 0.08), 0 2px 8px rgba(60, 52, 30, 0.06)', '0 2px 6px rgba(60, 52, 30, 0.08), 0 10px 28px rgba(60, 52, 30, 0.14)', '0 -8px 32px rgba(60, 52, 30, 0.16)'],
};

/** Where each signal's hue has to sit (Oklch degrees) to read as what it means, and how grey it may be. */
const HUE: Record<'red' | 'amber' | 'green' | 'blue', [number, number]> = { red: [350, 50], amber: [50, 115], green: [115, 200], blue: [200, 310] };
const GREY = 0.05;

function isHue(hex: string, name: keyof typeof HUE): boolean {
	const [c, h] = chromaHue(hex);
	const [from, to] = HUE[name];
	return c >= GREY && (from < to ? h >= from && h <= to : h >= from || h <= to);
}

/**
 * The four signal hues. Colour means state, so each has to read as itself: where a theme's `red` is a brown,
 * or its `blue` is its accent, or two of them read as one colour, that signal becomes the default theme's hue
 * at the theme's own lightness.
 */
function signals(seeds: ModeSource['seeds']): { red: string; amber: string; green: string; blue: string } {
	const out = { red: seeds.red, amber: seeds.amber, green: seeds.green, blue: seeds.blue };
	const order = ['red', 'amber', 'green', 'blue'] as const;
	const fallback = (name: (typeof order)[number]): string => atLightness(FALLBACK[name], lightness(seeds[name]));
	for (const name of order) if (!isHue(out[name], name)) out[name] = fallback(name);
	order.forEach((name, i) => {
		if (order.slice(0, i).some((earlier) => distance(out[name], out[earlier]) < APART)) out[name] = fallback(name);
	});
	return out;
}

/** A theme's mode, computed. `oled` is read by a dark mode only. */
export function derive(theme: ThemeSource, mode: Mode, oledSwitch = false): Derived {
	const src = theme[mode];
	if (!src) throw new Error(`theme ${theme.id} has no ${mode} mode`);
	const oled = oledSwitch && mode === 'dark';
	const s = src.seeds;
	const m = { ...MIX[mode], ...src.mix, ...(oled ? { canvas: 0, muted: 68, faint: 64 } : {}) };
	const ground = oled ? '#000000' : s.ground;
	const hue = signals(s);
	const tint = s.tint ?? mix(hue.blue, 35, s.ink);
	const ink = (share: number): string => mix(s.ink, share, ground);

	const colors = {
		canvas: mix('#000000', m.canvas, ground),
		surface: ground,
		'surface-raised': ink(m.raised),
		'surface-high': ink(m.high),
		'surface-top': ink(m.top),
		border: ink(m.border),
		'border-strong': ink(m.borderStrong),
		text: s.ink,
		'text-muted': ink(m.muted),
		'text-faint': ink(m.faint),
		accent: s.accent,
		'on-accent': s.onAccent ?? (contrast(s.ground, s.accent) >= contrast(s.ink, s.accent) ? s.ground : s.ink),
		link: hue.blue,
		tint,
		danger: hue.red,
		warning: hue.amber,
		success: hue.green,
		info: hue.blue,
		focus: hue.blue,
		selection: withAlpha(hue.blue, mode === 'dark' ? 0.3 : 0.22),
		blocked: hue.amber,
		done: hue.green,
		working: hue.blue,
		idle: '',
		error: hue.red,
		call: hue.green,
		hangup: hue.red,
		'on-signal': '#ffffff',
		'term-bg': '',
		'term-fg': ink(88),
		'term-cursor': s.accent,
		'term-selection': '',
		scrim: mode === 'dark' ? withAlpha('#000000', 0.55) : withAlpha(s.ink, 0.32),
		press: mode === 'dark' ? withAlpha('#ffffff', 0.07) : withAlpha(s.ink, 0.06),
	} as Record<ColorRole, string>;

	// What the theme set by hand.
	Object.assign(colors, src.roles);

	// OLED black is its own expression: grounds are black, the lines carry the tint, what is chosen is a wash
	// of it, and nothing draws a shadow. It overrides what a theme set by hand for those roles.
	if (oled) {
		Object.assign(colors, {
			canvas: '#000000',
			surface: '#000000',
			'surface-raised': '#000000',
			'surface-high': mix(tint, 22, '#000000'),
			'surface-top': mix(tint, 30, '#000000'),
			// The lines do all the telling apart on black, so they have a floor of their own.
			border: lift(mix(tint, 40, '#000000'), ['#000000'], 1.4),
			'border-strong': lift(mix(tint, 60, '#000000'), ['#000000'], 2.2),
			'text-muted': ink(m.muted),
			'text-faint': ink(m.faint),
			scrim: withAlpha('#000000', 0.72),
		});
	}

	const by = (role: ColorRole, fallback: string): void => {
		if (!src.roles?.[role] || (oled && role === 'term-bg')) colors[role] = fallback;
	};
	by('idle', colors['text-faint']);
	by('term-bg', mode === 'dark' ? colors.canvas : colors.surface);
	by('term-selection', colors.selection);

	// The floors. A role is lifted by lightness alone, on the surfaces it is drawn on; the terminal's own
	// colours on the terminal's ground, unless the theme set them by hand.
	const moved: Moved[] = [];
	const page = [colors.surface, colors['surface-raised']];
	for (const [role, floor] of Object.entries(FLOORS) as [ColorRole, number][]) {
		// A terminal colour the theme set itself is the theme's: a known scheme draws as its author made it.
		if (role.startsWith('term-') && src.roles?.[role]) continue;
		const on = role.startsWith('term-') ? [colors['term-bg']] : page;
		const to = lift(colors[role], on, floor);
		if (to !== colors[role].toLowerCase()) moved.push({ role, from: colors[role], to, floor });
		colors[role] = to;
	}
	if (contrast(colors['on-accent'], colors.accent) < 4.5) {
		const to = lift(colors['on-accent'], [colors.accent], 4.5);
		moved.push({ role: 'on-accent', from: colors['on-accent'], to, floor: 4.5 });
		colors['on-accent'] = to;
	}
	if (!src.roles?.idle) colors.idle = colors['text-faint'];

	// The terminal's sixteen: the theme's own, passed through as they are; otherwise from the seeds, after
	// base16's mapping, with the bright ones derived as the plugin's terminal derives them.
	const dark = mode === 'dark';
	const base = src.ansi
		? [...src.ansi]
		: [colors['surface-top'], s.red, s.green, s.amber, s.blue, s.magenta ?? turn(s.blue, 62), s.cyan ?? turn(s.blue, -52), colors['term-fg']];
	const ansi = base.length >= 16 ? base.slice(0, 16) : [...base.slice(0, 8), colors['text-faint'], ...base.slice(1, 7).map((c) => brighten(c, dark)), s.ink];
	if (oled) ansi[0] = src.ansi ? '#000000' : colors['surface-top'];

	return { theme: theme.id, mode, oled, colors, ansi, elev: oled || theme.flat ? ['none', 'none', 'none'] : SHADOW[mode], moved };
}

/** Every combination a theme has: each of its modes, and OLED black over its dark mode. */
export function deriveAll(theme: ThemeSource): Derived[] {
	const out: Derived[] = [];
	if (theme.dark) out.push(derive(theme, 'dark'), derive(theme, 'dark', true));
	if (theme.light) out.push(derive(theme, 'light'));
	return out;
}
