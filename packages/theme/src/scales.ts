// The scales a density and a shape pick (ADR-0016). A density is a written table, no arithmetic: space,
// type, rows and the controls' sizes. A shape is one radius and five multiples of it. Which densities and shapes
// there are, and the default of each, is axes.ts.

import type { Density, Reading, Shape } from './axes.ts';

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
	compact: { space: [2, 4, 6, 8, 12, 16, 20, 24], text: [11, 12, 13, 14, 16, 18], leading: 1.45, rowRoomy: 52, rowTight: 36, bar: 46, strip: 40, avatar: 30, avatarS: 22, icon: 18, gutter: 12, control: 30, chip: 28, turnGap: 16, blockGap: 10, prose: 14, proseLeading: 1.5, measure: 60 },
	standard: { space: [2, 4, 8, 12, 16, 20, 24, 32], text: [11, 12, 13, 15, 17, 20], leading: 1.5, rowRoomy: 60, rowTight: 44, bar: 52, strip: 44, avatar: 34, avatarS: 24, icon: 20, gutter: 16, control: 36, chip: 32, turnGap: 24, blockGap: 12, prose: 15, proseLeading: 1.5, measure: 58 },
	airy: { space: [2, 4, 8, 12, 20, 24, 28, 40], text: [12, 13, 14, 16, 18, 22], leading: 1.5, rowRoomy: 68, rowTight: 48, bar: 56, strip: 44, avatar: 38, avatarS: 24, icon: 20, gutter: 20, control: 40, chip: 36, turnGap: 36, blockGap: 14, prose: 17, proseLeading: 1.6, measure: 54 },
};

/** The radius a shape is made of, px. The steps are 0.5 · 1 · 1.5 · 2 · 3 of it. */
export const RADIUS: Record<Shape, number> = { square: 0, crisp: 2, soft: 8, round: 12 };
export const RADIUS_STEPS = [0.5, 1, 1.5, 2, 3] as const;
/**
 * What has round ends in the round shape, px: `pill`, whatever is pressed (a button, a chip, a switch), and `box`,
 * the prompt box around such buttons. A capsule or a circle only there; what is smaller than twice the radius ends
 * up as one anyway. A state's dot and an agent's ring are signs, not corners: circles in every shape.
 */
export const ROUND_ENDS: Record<Shape, { pill: number; box: number }> = { square: { pill: 0, box: 0 }, crisp: { pill: 4, box: 6 }, soft: { pill: 10, box: 18 }, round: { pill: 999, box: 999 } };

/**
 * The native view's own type, where it is set apart from the density: size (px), leading, measure (characters of
 * the reading font: `ch` where the text is, so the line holds the same words whatever the font, size or scale).
 */
export const READING: Record<Exclude<Reading, 'follow'>, [number, number, number]> = { s: [14, 1.5, 60], m: [16, 1.55, 56], l: [18, 1.6, 52] };
