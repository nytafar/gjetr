// The theme's choices on <html> (ADR-0016): what every sheet selects on. One function, used by the pages'
// own start, the shell's `prefs` message and the gallery, so they cannot set them differently.
//   data-theme   a theme's id (`default`, `melange`, …)
//   data-mode    `light` or `dark`: the mode of that theme that is shown
//   data-oled    present for OLED black (read by a dark mode only)
//   data-dens    `compact` or `airy`; absent is standard
//   data-shape   `square` or `round`; absent is soft
//   data-read    `s`, `m` or `l`: the native view's own type; absent follows the density
// The values are resolved before they get here: `auto` (appearance, density, shape) is the app's to resolve,
// since it knows the phone's dark mode and whether it is a tablet.

/** `natt` and `dag` were the theme attribute's two values: they are the default theme's two modes. */
const LEGACY = { natt: ['default', 'dark'], dag: ['default', 'light'] };

/**
 * Set the attributes from resolved choices. A missing choice leaves its attribute as it is, so a page can
 * be given only what changed.
 * @param {HTMLElement} root
 * @param {{ theme?: string, mode?: string, oled?: boolean | string, dens?: string, shape?: string, read?: string }} c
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
}

/** The same choices from a page's address (`?theme=&mode=&oled=&dens=&shape=&read=`); absent ones are left out. */
export function themeChoicesFromQuery(search) {
	const q = new URLSearchParams(search);
	const out = {};
	for (const k of ['theme', 'mode', 'oled', 'dens', 'shape', 'read']) if (q.get(k) !== null) out[k] = q.get(k);
	return out;
}
