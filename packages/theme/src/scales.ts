// The scales a density and a shape pick (ADR-0016). A density is a written table, no arithmetic: space,
// type, rows and the controls' sizes. A shape is one radius and five multiples of it. `standard` and `soft`
// are today's values.

export const DENSITIES = ['compact', 'standard', 'airy'] as const;
export type Density = (typeof DENSITIES)[number];
export const SHAPES = ['square', 'soft', 'round'] as const;
export type Shape = (typeof SHAPES)[number];
export const READINGS = ['follow', 's', 'm', 'l'] as const;
export type Reading = (typeof READINGS)[number];
export type DeviceClass = 'phone' | 'tablet';
/** What kind of screen the app is drawn for (ADR-0020): an axis beside the device class, not a third device class. */
export const DISPLAYS = ['screen', 'ink'] as const;
export type Display = (typeof DISPLAYS)[number];
/** Zen: the same pages with their secondary detail put away (counts, ages, rings, second lines). An axis of its own: it implies no theme and no display. */
export const ZENS = ['off', 'on'] as const;
export type Zen = (typeof ZENS)[number];

/** What "auto" means for each axis on each kind of device. One place, read by the pages and by Compose. */
export const AXIS_DEFAULTS: Record<DeviceClass, { density: Density; shape: Shape }> = {
	phone: { density: 'standard', shape: 'soft' },
	tablet: { density: 'airy', shape: 'round' },
};

/** What "auto" means on an ink display, whatever the device class: it lays over AXIS_DEFAULTS (ADR-0020). */
export const INK_AXIS_DEFAULTS: { density: Density; shape: Shape } = { density: 'standard', shape: 'square' };

/** The display `auto` resolves to: ink on a known e-ink device, else screen. */
export function resolveDisplay(pick: Display | 'auto', einkDevice: boolean): Display {
	return pick === 'auto' ? (einkDevice ? 'ink' : 'screen') : pick;
}

export function resolveAxes(device: DeviceClass, density: Density | 'auto', shape: Shape | 'auto', display: Display = 'screen'): { density: Density; shape: Shape } {
	const auto = display === 'ink' ? INK_AXIS_DEFAULTS : AXIS_DEFAULTS[device];
	return { density: density === 'auto' ? auto.density : density, shape: shape === 'auto' ? auto.shape : shape };
}

export interface DensityTable {
	/** space-1 … space-8, px. */
	space: number[];
	/** text 2xs, xs, sm, base, lg, xl, px. */
	text: number[];
	leading: number;
	rowRoomy: number;
	rowTight: number;
	bar: number;
	strip: number;
	avatar: number;
	avatarS: number;
	icon: number;
	gutter: number;
	control: number;
	chip: number;
	turnGap: number;
	blockGap: number;
	prose: number;
	proseLeading: number;
	/** The reading measure, in characters of the reading font (emitted as `ch`). */
	measure: number;
}

export const DENSITY: Record<Density, DensityTable> = {
	compact: { space: [2, 4, 6, 8, 12, 16, 20, 24], text: [11, 12, 13, 14, 16, 18], leading: 1.45, rowRoomy: 52, rowTight: 36, bar: 46, strip: 40, avatar: 30, avatarS: 22, icon: 18, gutter: 12, control: 30, chip: 28, turnGap: 16, blockGap: 10, prose: 14, proseLeading: 1.5, measure: 72 },
	standard: { space: [2, 4, 8, 12, 16, 20, 24, 32], text: [11, 12, 13, 15, 17, 20], leading: 1.5, rowRoomy: 60, rowTight: 44, bar: 52, strip: 44, avatar: 34, avatarS: 24, icon: 20, gutter: 16, control: 36, chip: 32, turnGap: 24, blockGap: 12, prose: 15, proseLeading: 1.5, measure: 70 },
	airy: { space: [2, 4, 8, 12, 20, 24, 28, 40], text: [12, 13, 14, 16, 18, 22], leading: 1.5, rowRoomy: 68, rowTight: 48, bar: 56, strip: 44, avatar: 38, avatarS: 24, icon: 20, gutter: 20, control: 40, chip: 36, turnGap: 36, blockGap: 14, prose: 17, proseLeading: 1.6, measure: 66 },
};

/** The radius a shape is made of, px. The steps are 0.5 · 1 · 1.5 · 2 · 3 of it. */
export const RADIUS: Record<Shape, number> = { square: 2, soft: 8, round: 12 };
export const RADIUS_STEPS = [0.5, 1, 1.5, 2, 3] as const;

/**
 * The native view's own type, where it is set apart from the density: size (px), leading, measure (characters of
 * the reading font: `ch` where the text is, so the line holds the same words whatever the font, size or scale).
 */
export const READING: Record<Exclude<Reading, 'follow'>, [number, number, number]> = { s: [14, 1.5, 72], m: [16, 1.55, 68], l: [18, 1.6, 64] };
