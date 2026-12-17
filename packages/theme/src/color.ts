// Colour arithmetic for the theme derivation: sRGB hex in and out, mixing and turning in Oklab, WCAG
// contrast, and lifting a colour to a contrast floor by lightness alone. No dependencies, and nothing here
// knows what a theme is.

export type Rgb = [number, number, number];
type Lab = [number, number, number];

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** `#rgb`, `#rrggbb` or `#rrggbbaa` (alpha ignored) → sRGB in 0…1. */
export function parseHex(hex: string): Rgb {
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
	if (!m) throw new Error(`not a hex colour: ${hex}`);
	const digits = m[1] ?? '';
	const h = digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits;
	const at = (i: number): number => parseInt(h.slice(i, i + 2), 16) / 255;
	return [at(0), at(2), at(4)];
}

export function toHex(rgb: Rgb): string {
	return '#' + rgb.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')).join('');
}

/** `#rrggbb` with an alpha (0…1) → `#rrggbbaa`, which CSS and the Kotlin generator both read. */
export function withAlpha(hex: string, alpha: number): string {
	return toHex(parseHex(hex)) + Math.round(clamp01(alpha) * 255).toString(16).padStart(2, '0');
}

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function toLab(rgb: Rgb): Lab {
	const r = toLinear(rgb[0]);
	const g = toLinear(rgb[1]);
	const b = toLinear(rgb[2]);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromLab([L, a, b]: Lab): Rgb {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const out = (v: number): number => clamp01(fromLinear(v));
	return [out(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), out(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), out(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

/** CSS `color-mix(in oklab, a share%, b)`: `share` (0…100) of `a`, the rest of `b`. */
export function mix(a: string, share: number, b: string): string {
	const p = share / 100;
	const x = toLab(parseHex(a));
	const y = toLab(parseHex(b));
	return toHex(fromLab([x[0] * p + y[0] * (1 - p), x[1] * p + y[1] * (1 - p), x[2] * p + y[2] * (1 - p)]));
}

/** The colour with its hue turned by `degrees`, lightness and chroma kept (Oklch). */
export function turn(hex: string, degrees: number): string {
	const [L, a, b] = toLab(parseHex(hex));
	const c = Math.hypot(a, b);
	const h = Math.atan2(b, a) + (degrees * Math.PI) / 180;
	return toHex(fromLab([L, c * Math.cos(h), c * Math.sin(h)]));
}

/** The colour at another Oklab lightness (0…1), hue and chroma kept as far as sRGB can show them. */
export function atLightness(hex: string, lightness: number): string {
	const [, a, b] = toLab(parseHex(hex));
	return toHex(fromLab([lightness, a, b]));
}

export const lightness = (hex: string): number => toLab(parseHex(hex))[0];

/** Oklch chroma (0 is grey, about 0.3 the most sRGB shows) and hue in degrees (0…360). */
export function chromaHue(hex: string): [number, number] {
	const [, a, b] = toLab(parseHex(hex));
	return [Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

/** How far apart two colours are in Oklab: about 0.02 is just seen, 0.1 is plainly another colour. */
export function distance(a: string, b: string): number {
	const x = toLab(parseHex(a));
	const y = toLab(parseHex(b));
	return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

export function luminance(hex: string): number {
	const rgb = parseHex(hex);
	return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

/** WCAG 2 contrast, 1…21. */
export function contrast(a: string, b: string): number {
	const x = luminance(a);
	const y = luminance(b);
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * `fg` moved in lightness, as little as it takes, until it has `floor` contrast on every ground in `on`.
 * Hue and chroma are kept. It moves away from the grounds: lighter on a dark ground, darker on a light one.
 * A colour that already holds is returned unchanged.
 */
export function lift(fg: string, on: string[], floor: number): string {
	const worst = (c: string): number => Math.min(...on.map((g) => contrast(c, g)));
	if (worst(fg) >= floor) return toHex(parseHex(fg));
	const up = on.reduce((sum, g) => sum + luminance(g), 0) / on.length < 0.18;
	let lo = lightness(fg);
	let hi = up ? 1 : 0;
	if (worst(atLightness(fg, hi)) < floor) return atLightness(fg, hi);
	for (let i = 0; i < 24; i++) {
		const mid = (lo + hi) / 2;
		if (worst(atLightness(fg, mid)) >= floor) hi = mid;
		else lo = mid;
	}
	return atLightness(fg, hi);
}

/**
 * The bright counterpart of a terminal colour, as the plugin's terminal derives it (`BRIGHT_MIX` in its
 * themes.ts): 30 % toward white on a dark ground, toward black on a light one, in sRGB.
 */
export function brighten(hex: string, dark: boolean): string {
	const target = dark ? 1 : 0;
	const rgb = parseHex(hex);
	const step = (v: number): number => v + (target - v) * 0.3;
	return toHex([step(rgb[0]), step(rgb[1]), step(rgb[2])]);
}
