// The theme's choices on <html> (ADR-0016): what every sheet selects on. One function, used by the pages'
// own start, the shell's `prefs` message and the gallery, so they cannot set them differently.
//   data-theme   a theme's id (`default`, `melange`, …)
//   data-mode    `light` or `dark`: the mode of that theme that is shown
//   data-oled    present for OLED black (read by a dark mode only)
//   data-dens    `compact` or `airy`; absent is standard
//   data-shape   `square` or `round`; absent is soft
//   data-read    `s`, `m` or `l`: the native view's own type; absent follows the density
//   data-display `ink` for an e-ink screen (ADR-0020); absent is a screen
//   data-zen     `on` for zen: secondary detail is put away (axes.css); absent is off
//   data-font-ui, data-font-read, data-font-mono
//                the three font settings (packages/theme/src/fonts.ts), not part of a theme; absent is each
//                one's default (Geist, the UI font, Adwaita Mono)
// The values are resolved before they get here: `auto` (appearance, density, shape) is the app's to resolve,
// since it knows the phone's dark mode, whether it is a tablet, and whether its screen is e-ink.

import { FONT_ATTRS, FONT_CHOICES, FONT_DEFAULTS } from '../../../packages/theme/src/fonts.ts';

/** `natt` and `dag` were the theme attribute's two values: they are the default theme's two modes. */
const LEGACY = { natt: ['default', 'dark'], dag: ['default', 'light'] };

/**
 * Set the attributes from resolved choices. A missing choice leaves its attribute as it is, so a page can
 * be given only what changed.
 * @param {HTMLElement} root
 * @param {{ theme?: string, mode?: string, oled?: boolean | string, dens?: string, shape?: string, read?: string, display?: string, zen?: string, fontUi?: string, fontRead?: string, fontMono?: string }} c
 */
export function applyThemeAttrs(root, c) {
	let { theme, mode } = c;
	if (theme && LEGACY[theme]) [theme, mode] = [LEGACY[theme][0], mode ?? LEGACY[theme][1]];
	if (theme) root.dataset.theme = theme;
	if (mode === 'light' || mode === 'dark') root.dataset.mode = mode;
	if (c.oled !== undefined) {
		if (c.oled === true || c.oled === '1' || c.oled === 'true') root.dataset.oled = '1';
		else delete root.dataset.oled;
	}
	const axis = (name, value, standard, allowed) => {
		if (value === undefined) return;
		if (allowed.includes(value) && value !== standard) root.dataset[name] = value;
		else delete root.dataset[name];
	};
	axis('dens', c.dens, 'standard', ['compact', 'airy']);
	axis('shape', c.shape, 'soft', ['square', 'round']);
	axis('read', c.read, 'follow', ['s', 'm', 'l']);
	axis('display', c.display, 'screen', ['ink']);
	axis('zen', c.zen, 'off', ['on']);
	for (const [role, a] of Object.entries(FONT_ATTRS)) axis(a.attr, c[a.attr], FONT_DEFAULTS[role], FONT_CHOICES[role].map((x) => x.id));
}

/** The names the choices have in a page's address, as in the app's `prefs`. */
export const THEME_QUERY = ['theme', 'mode', 'oled', 'dens', 'shape', 'read', 'display', 'zen', ...Object.values(FONT_ATTRS).map((a) => a.attr)];

/** The same choices from a page's address (`?theme=&mode=&oled=&dens=&shape=&read=&display=&zen=&fontUi=&fontRead=&fontMono=`); absent ones are left out. */
export function themeChoicesFromQuery(search) {
	const q = new URLSearchParams(search);
	const out = {};
	for (const k of THEME_QUERY) if (q.get(k) !== null) out[k] = q.get(k);
	return out;
}
