// The theme Omarchy shows now, as one of ours: our own version where we have one, else its palette through the
// same derivation as every other theme. The host sends it to the phones, and the Linux app reads it itself.
import { fromOmarchy, parseColorsToml } from './omarchy.ts';
import { HOST_THEME, THEMES } from './themes.ts';
import type { Mode, ThemeSource } from './types.ts';

/**
 * Omarchy's themes that Gjetr draws in its own way: the name there, the ground it has there, and ours. A palette
 * with another ground is one the person has changed (Omarchy lets a theme be laid over by name), and then theirs
 * is what they want to see.
 */
export const OMARCHY_TWINS: Readonly<Record<string, { ground: string; mode: Mode; theme: string }>> = {
	everforest: { ground: '#2d353b', mode: 'dark', theme: 'everforest' },
	'flexoki-light': { ground: '#fffcf0', mode: 'light', theme: 'flexoki' },
	gruvbox: { ground: '#282828', mode: 'dark', theme: 'gruvbox-material' },
	kanagawa: { ground: '#1f1f28', mode: 'dark', theme: 'kanagawa-wave' },
	miasma: { ground: '#222222', mode: 'dark', theme: 'miasma' },
	ristretto: { ground: '#2c2525', mode: 'dark', theme: 'ristretto' },
};

/** `ristretto` → `Ristretto`, `tokyo-night` → `Tokyo Night`: the name as the picker shows it. */
export function themeName(raw: string): string {
	const clean = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
	return clean
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((w) => w[0]!.toUpperCase() + w.slice(1))
		.join(' ');
}

/**
 * The theme from what Omarchy keeps as current: `theme.name` and `theme/colors.toml`. Its id is always
 * [HOST_THEME], and it has the one mode Omarchy's has. Throws when the palette is not a usable one.
 */
export function currentOmarchy(themeNameFile: string, colorsToml: string): ThemeSource {
	const slug = themeNameFile.trim().toLowerCase().replace(/[\s_]+/g, '-');
	const theirs = fromOmarchy(HOST_THEME, themeName(themeNameFile) || 'Omarchy', parseColorsToml(colorsToml));
	const twin = Object.hasOwn(OMARCHY_TWINS, slug) ? OMARCHY_TWINS[slug] : undefined;
	const ours = twin && theirs[twin.mode]?.seeds.ground === twin.ground ? THEMES.find((t) => t.id === twin.theme) : undefined;
	if (!twin || !ours?.[twin.mode]) return theirs;
	return { id: HOST_THEME, name: theirs.name, ...(ours.credit ? { credit: ours.credit } : {}), [twin.mode]: ours[twin.mode] };
}
