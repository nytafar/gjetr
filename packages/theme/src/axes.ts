// The axes beside the theme (ADR-0016, ADR-0020): each one's values, its default, the setting that decides it,
// and what `auto` means. The pages set and read them through apps/ui/src/theme-attrs.js, whose script before the
// first paint is generated from here, and emit.ts, gen-kotlin.mjs and gen-themes.mjs write the sheets' and the
// shells' tables. A new axis or value starts here; the rules that select on it (axes.css) and the shells'
// settings (UiPrefs.kt, ShellPrefs.swift; the test here holds them to this) name it themselves. No axis implies
// another, or a theme.
import { FONT_CHOICES, FONT_DEFAULTS, type FontRole } from './fonts.ts';

/** What `auto` tells apart: the device class, and an ink display, which wins over it (ADR-0020). */
export type AutoOn = 'phone' | 'tablet' | 'ink';

export interface Axis {
	/** In the order the choices are listed. */
	values: readonly string[];
	/** What the bare `:root` is, so it has no attribute. A missing or an unknown value is this too. */
	default: string;
	/** The setting that decides it, by its name in the app's prefs; none: the gallery's own, which no app sends. */
	setting?: string;
	/** What the setting's `auto` means; none: the setting has no `auto`. */
	auto?: Readonly<Record<AutoOn, string>>;
}

const font = (role: FontRole, setting: string): Axis => ({ values: FONT_CHOICES[role].map((c) => c.id), default: FONT_DEFAULTS[role], setting });

/** By the axis's name: the attribute (`data-dens`, `data-font-ui` …), and the name in a page's address and in prefs. */
export const AXES = {
	/** Space, type, rows and the controls' sizes (scales.ts `DENSITY`). */
	dens: { values: ['compact', 'standard', 'airy'], default: 'standard', setting: 'densityAxis', auto: { phone: 'standard', tablet: 'airy', ink: 'standard' } },
	/** The corners (scales.ts `RADIUS`). */
	shape: { values: ['square', 'crisp', 'soft', 'round'], default: 'soft', setting: 'shapeAxis', auto: { phone: 'soft', tablet: 'round', ink: 'crisp' } },
	/** The native view's own type (scales.ts `READING`); `follow` is the density's. */
	read: { values: ['follow', 's', 'm', 'l'], default: 'follow', setting: 'readingSize' },
	/** Motion: `0` is none. In the app motion follows the system. */
	fx: { values: ['1', '0'], default: '1' },
	/** What kind of screen the app is drawn for: beside the device class, not a third one. */
	display: { values: ['screen', 'ink'], default: 'screen', setting: 'displayAxis', auto: { phone: 'screen', tablet: 'screen', ink: 'ink' } },
	/** Zen: the same pages with their secondary detail put away (counts, ages, rings, second lines). */
	zen: { values: ['off', 'on'], default: 'off', setting: 'zen' },
	/** The three fonts (fonts.ts), apart from the theme. */
	fontUi: font('ui', 'fontUi'),
	fontRead: font('read', 'fontRead'),
	fontMono: font('mono', 'fontMono'),
} as const satisfies Record<string, Axis>;

export type Density = (typeof AXES.dens.values)[number];
export type Shape = (typeof AXES.shape.values)[number];
export type Reading = (typeof AXES.read.values)[number];
export type Display = (typeof AXES.display.values)[number];
export type Zen = (typeof AXES.zen.values)[number];

const bySetting = new Map(Object.entries<Axis>(AXES).flatMap(([name, axis]) => (axis.setting ? [[axis.setting, { name, ...axis }] as const] : [])));

/** The axis a setting decides; undefined for a setting that is not an axis's. */
export const axisOfSetting = (setting: string): (Axis & { name: string }) | undefined => bySetting.get(setting);

/** What an axis's setting takes. */
export const settingValues = (axis: Axis): string[] => (axis.auto ? ['auto', ...axis.values] : [...axis.values]);

/** The axes' names in the app's prefs: what applies, and the setting behind it. */
export const AXIS_PREFS: ReadonlySet<string> = new Set([...bySetting].flatMap(([setting, { name }]) => [name, setting]));

// What `auto` means, by the device, as Kotlin's and Swift's tables have it.
const autoOn = (on: AutoOn): { density: Density; shape: Shape } => ({ density: AXES.dens.auto[on], shape: AXES.shape.auto[on] });
export const AXIS_DEFAULTS = { phone: autoOn('phone'), tablet: autoOn('tablet') };
export const INK_AXIS_DEFAULTS = autoOn('ink');
