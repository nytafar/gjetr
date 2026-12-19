// What a theme is, and what the derivation makes of it (ADR-0016).

export type Mode = 'light' | 'dark';

/** The few colours a theme's mode is made of. Hex, `#rrggbb`. */
export interface Seeds {
	/** The ground the pages sit on (surface). */
	ground: string;
	/** The text. */
	ink: string;
	/** The one action colour, and what is written on it. */
	accent: string;
	onAccent?: string;
	/** What OLED black tints its lines and washes with. Defaults to a mix of blue and ink. */
	tint?: string;
	red: string;
	amber: string;
	green: string;
	blue: string;
	magenta?: string;
	cyan?: string;
}

/** The colour roles the sheets, Compose and the terminal read. Today's token names, and a few new. */
export const COLOR_ROLES = [
	'canvas', 'surface', 'surface-raised', 'surface-high', 'surface-top', 'border', 'border-strong',
	'text', 'text-muted', 'text-faint', 'accent', 'on-accent', 'link', 'tint',
	'danger', 'warning', 'success', 'info', 'focus', 'selection',
	'blocked', 'done', 'working', 'idle', 'error', 'call', 'hangup', 'on-signal',
	'term-bg', 'term-fg', 'term-cursor', 'term-selection',
	'scrim', 'press',
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

/** The terminal's sixteen, in ANSI order: black … white, bright black … bright white. */
export type Ansi = readonly string[];

export interface ModeSource {
	seeds: Seeds;
	/** A role set by hand, where the computed one does not suit the theme. */
	roles?: Partial<Record<ColorRole, string>>;
	/** The terminal's sixteen, where the theme has its own; otherwise they come from the seeds. */
	ansi?: Ansi;
	/** How much ink a role mixes into the ground (percent). */
	mix?: Partial<Mix>;
}

export interface Mix {
	canvas: number;
	raised: number;
	high: number;
	top: number;
	border: number;
	borderStrong: number;
	muted: number;
	faint: number;
}

export interface ThemeSource {
	id: string;
	name: string;
	/** Where the palette comes from, when it is not ours. */
	credit?: string;
	light?: ModeSource;
	dark?: ModeSource;
	/** No shadow in any mode: surfaces are told apart by tone and line alone (an e-ink screen draws a blur
	 * as a smudge that ghosts). */
	flat?: boolean;
}

/** One colour the derivation moved to reach its contrast floor. */
export interface Moved {
	role: string;
	from: string;
	to: string;
	floor: number;
}

/** A theme's mode, computed: what every output is written from. */
export interface Derived {
	theme: string;
	mode: Mode;
	oled: boolean;
	colors: Record<ColorRole, string>;
	ansi: string[];
	/** The three elevations, as CSS box-shadows (`none` on OLED black). */
	elev: [string, string, string];
	moved: Moved[];
}
