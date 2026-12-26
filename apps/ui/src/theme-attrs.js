// The theme on <html> (ADR-0016): what every sheet selects on. The two times a page sets it are both here, so
// they cannot name an axis differently: the script in the page's head, before the first paint, and
// `applyThemeAttrs`, for the page's own start and for each `prefs` message.
//   data-theme   a theme's id (`default`, `melange`, …); an unknown one stays, and is drawn as the default's dark mode
//   data-mode    `light` or `dark`: the mode of that theme that is shown
//   data-oled    present for OLED black (read by a dark mode only)
//   data-dens, data-shape, data-read, data-fx, data-display, data-zen, data-font-ui, data-font-read, data-font-mono
//                the axes, with their values and defaults: packages/theme/src/axes.ts. The default, a missing value
//                and an unknown one have no attribute.
// The values are resolved before they get here: `auto` is the app's to resolve, since it knows the phone's dark
// mode, whether it is a tablet, and whether its screen is e-ink.
//
// The two differ in this, and a page shows the second's answer once it draws:
//   - an empty value in the address (`?dens=`) is what is remembered to the script, and the default to the page
//   - `oled=true` is OLED black to the page only; the apps send 1 or 0
//   - `mode` without a theme's id beside it (`?theme=natt&mode=light`) is read by the script only: the gallery's
//     day and night are its `theme`, and its `theme=system` is a mode only the page asks the phone for

import { AXES } from '../../../packages/theme/src/axes.ts';
import { DEFAULT_THEME } from '../../../packages/theme/src/themes.ts';

/** The theme attribute's two old values: the default theme's two modes. */
const OLD_THEMES = { dark: 'natt', light: 'dag' };

/**
 * Set the attributes from resolved choices. A missing choice leaves its attribute as it is, so a page can
 * be given only what changed.
 * @param {HTMLElement} root
 * @param {{ theme?: string, mode?: string, oled?: boolean | string } & { [axis in keyof typeof AXES]?: string }} c
 */
export function applyThemeAttrs(root, c) {
	let { theme, mode } = c;
	for (const [m, name] of Object.entries(OLD_THEMES)) if (theme === name) [theme, mode] = [DEFAULT_THEME, mode ?? m];
	if (theme) root.dataset.theme = theme;
	if (mode === 'light' || mode === 'dark') root.dataset.mode = mode;
	if (c.oled !== undefined) {
		if (c.oled === true || c.oled === '1' || c.oled === 'true') root.dataset.oled = '1';
		else delete root.dataset.oled;
	}
	for (const [name, axis] of Object.entries(AXES)) {
		if (c[name] === undefined) continue;
		if (c[name] !== axis.default && axis.values.includes(c[name])) root.dataset[name] = c[name];
		else delete root.dataset[name];
	}
}

/**
 * The script in a page's head: the same attributes before the first paint, from the address, else from what the
 * gallery remembers (`gj.<name>`). It stands alone, since nothing is loaded yet. `?embed=1` is the page inside the
 * phone app: no gallery chrome, and the app draws the frame around it (ui.css, html[data-embed]).
 * `lab`: with the design lab's alternatives, which are not in the app.
 */
export function firstPaintScript({ lab }) {
	const attrs = Object.fromEntries(Object.entries(AXES).map(([name, axis]) => [name, axis.values.filter((v) => v !== axis.default)]));
	const { dark, light } = OLD_THEMES;
	return (
		"try{var d=document.documentElement,q=new URLSearchParams(location.search),g=function(k){return q.get(k)||localStorage.getItem('gj.'+k)};if(q.get('embed'))d.dataset.embed='1';" +
		// The gallery keeps the old values as its day and night switch, and names the theme in `skin`.
		`var t=g('theme'),m=q.get('mode'),s=g('skin');if(t==='${dark}'||t==='${light}'){m=m||(t==='${light}'?'light':'dark');t=s||'${DEFAULT_THEME}'}d.dataset.theme=t||s||'${DEFAULT_THEME}';d.dataset.mode=m==='light'?'light':'dark';` +
		`if(g('oled')==='1')d.dataset.oled='1';var x=${JSON.stringify(attrs)};for(var k in x){var v=g(k);if(x[k].indexOf(v)>=0)d.dataset[k]=v}` +
		(lab ? "var a=g('alt');if(a&&a!=='none')d.dataset.alt=a;var l=g('dial');if(a==='d'&&l&&l!=='default')d.dataset.dial=l;" : '') +
		'}catch(e){}'
	);
}
