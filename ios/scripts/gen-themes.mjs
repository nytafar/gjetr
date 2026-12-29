// The theme tables the native shell needs (ADR-0016: colours are computed once, in packages/theme): the themes
// and the modes each has, what `auto` means on a phone and a tablet, how round a shape's round ends are, the font choices, and per theme, mode and
// OLED black the colours the shell draws itself (chrome, terminal). Written into the app's bundled App/Web as
// themes.json by scripts/gen.sh; nothing it writes is checked in.
//   node ios/scripts/gen-themes.mjs <out.json>
import { writeFile } from 'node:fs/promises';
import { loadTheme } from '../../apps/ui/gen-kotlin.mjs';

const t = await loadTheme();
const CHROME = ['canvas', 'surface', 'surface-raised', 'border', 'text', 'text-muted', 'accent', 'on-accent', 'link', 'term-bg', 'term-fg', 'term-cursor', 'term-selection'];
const palettes = t.THEMES.flatMap((th) => t.deriveAll(th)).map((d) => ({
	theme: d.theme,
	mode: d.mode,
	oled: d.oled,
	colors: Object.fromEntries(CHROME.map((k) => [k, d.colors[k]])),
	ansi: d.ansi,
}));
const out = {
	default: t.DEFAULT_THEME,
	host: t.HOST_THEME,
	themes: t.THEMES.map((th) => ({ id: th.id, name: th.name, light: !!th.light, dark: !!th.dark })),
	axis: t.AXIS_DEFAULTS,
	roundEnds: t.ROUND_ENDS,
	fonts: { defaults: t.FONT_DEFAULTS, choices: Object.fromEntries(Object.entries(t.FONT_CHOICES).map(([k, v]) => [k, v.map((f) => f.id)])) },
	palettes,
};
await writeFile(process.argv[2], JSON.stringify(out, null, '\t') + '\n');
