// The app's fonts: three settings, separate from the theme (a font is not a theme property). One table feeds
// the pages' @font-face rules and attribute rules (emitFontsCss), the settings' options, the pre-paint script and
// the Kotlin tables (apps/ui/gen-kotlin.mjs). The files are committed in packages/theme/fonts, one ttf per face,
// so a release build needs no network: the pages load them from the app's assets and Android's Typeface and
// Compose read the same copies (neither reads woff2). Each file's source and sha256 are pinned here and checked
// by packages/theme/test/fonts.test.ts.

/** What a font is for: the UI text (pages and Compose), the native view's answer prose, and code and the terminals. */
export const FONT_ROLES = ['ui', 'read', 'mono'] as const;
export type FontRole = (typeof FONT_ROLES)[number];

export interface FontFace {
	/** The file in packages/theme/fonts (and `typefaces/` in the pages' build). */
	file: string;
	/** A single weight (a static face), or the range of a variable face's `wght` axis. */
	weight: number | [number, number];
	italic?: boolean;
	/** Where the file came from: a URL, or `<archive URL>!<path inside it>`. */
	from: string;
	/** The sha256 of the file at [from], when the committed file is a subset of it (scripts/subset-fonts.ts). */
	original?: string;
	/** The sha256 of the committed file. */
	sha256: string;
}

export interface FontFamilyDef {
	/** The setting's value. */
	id: string;
	/** `symbols` is not a setting: the icon glyphs behind every mono font. */
	role: FontRole | 'symbols';
	/** The CSS family name, and what Android is told it is. */
	family: string;
	/** What the pages fall back to while the file loads or for a glyph it lacks. */
	fallback: string;
	version: string;
	home: string;
	licence: { file: string; from: string; sha256: string };
	faces: FontFace[];
	/**
	 * A reading font's size against the default UI font's, so they read at about the same size: the ratio of the
	 * default UI font's x-height to this one's, rendered at 15–17 px (Chromium, optical sizing on), rounded to 0.05.
	 */
	sizeFactor?: number;
}

/**
 * What a committed font keeps of its original (scripts/subset-fonts.ts cuts the rest): Latin with its
 * extensions, Greek and Cyrillic, punctuation, currency, arrows and mathematics for every font; a mono font
 * also keeps what terminal programs draw (technical symbols, box drawing, blocks, shapes, dingbats, braille,
 * powerline, legacy computing). Text fonts keep every layout feature; a mono font keeps the default ones, which
 * drops its hundreds of character variants. Hinting is dropped: Android does not use it.
 */
export const SUBSET_TEXT = 'U+0000-024F,U+0300-036F,U+0370-03FF,U+0400-052F,U+1E00-1EFF,U+1F00-1FFF,U+2000-206F,U+2070-209F,U+20A0-20CF,U+2100-218F,U+2190-21FF,U+2200-22FF,U+25A0-25FF,U+FB00-FB06,U+FEFF,U+FFFD';
export const SUBSET_TERMINAL = 'U+2300-23FF,U+2400-243F,U+2500-259F,U+2600-26FF,U+2700-27BF,U+27C0-27FF,U+2800-28FF,U+2900-297F,U+2B00-2BFF,U+E0A0-E0D7,U+1FB00-1FBFF';
/** The subsetter, pinned: the same version gives the same bytes. */
export const SUBSET_TOOL = 'fonttools==4.59.0';

/** The reading font's "same as the UI font": not a family, the UI font's. */
export const READ_SAME = 'ui';

const NPM = (name: string, version: string): string => `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`;
const GF_REF = 'ff5f6bca9517e1875f133deba6cc680c1212a936';
const GF = (path: string): string => `https://raw.githubusercontent.com/google/fonts/${GF_REF}/ofl/${path}`;
const GNOME = (path: string): string => `https://gitlab.gnome.org/GNOME/adwaita-fonts/-/raw/51.0/${path}`;
const IOSEVKA = 'https://github.com/be5invis/Iosevka/releases/download/v34.9.2/PkgTTF-Unhinted-IosevkaTerm-34.9.2.zip';
const SANS = 'system-ui, sans-serif';
const SERIF = 'Georgia, serif';
const NERD = 'https://github.com/ryanoasis/nerd-fonts/releases/download/v3.5.1/NerdFontsSymbolsOnly.zip';
/** The symbols' family: behind every mono font, in the pages' code and in the terminals. */
export const SYMBOLS_FAMILY = 'Symbols Nerd Font Mono';
const MONO = `'${SYMBOLS_FAMILY}', ui-monospace, monospace`;

/** Every family the settings offer, in the settings' order per role; the first of a role is its default. */
export const FONTS: readonly FontFamilyDef[] = [
	{
		id: 'geist',
		role: 'ui',
		family: 'Geist',
		fallback: SANS,
		version: '1.10.0 (npm geist)',
		home: 'https://github.com/vercel/geist-font',
		licence: { file: 'Geist-OFL.txt', from: `${NPM('geist', '1.10.0')}!package/LICENSE.txt`, sha256: '930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137' },
		faces: [
			{ file: 'Geist-Variable.ttf', weight: [100, 900], from: `${NPM('geist', '1.10.0')}!package/dist/fonts/geist-sans/Geist-Variable.ttf`, original: '7f57c0a648bad24a125960ce59b4e646c9ee9ebcdaf4b36f4eeca32eb54d847a', sha256: '9f789a4c635edc8c030567f4a818266b4c5c7eb0aa1f7adfa001f290c9552d62' },
			{ file: 'Geist-Italic-Variable.ttf', weight: [100, 900], italic: true, from: `${NPM('geist', '1.10.0')}!package/dist/fonts/geist-sans/Geist-Italic[wght].ttf`, original: '6de1f50bda0065a48af84305f397fee4d8c4afdade21a7ef17481d886506b753', sha256: '9a113b116c7a6ea74d4580ae224e35cb94803c9b1f8e3baa4578896715d73f33' },
		],
	},
	{
		// Committed whole: its licence reserves the name "Plex", and a cut font is a modified version that may not carry it.
		id: 'plex',
		role: 'ui',
		family: 'IBM Plex Sans',
		fallback: SANS,
		version: '1.0.0 (npm @ibm/plex-sans-variable)',
		home: 'https://github.com/IBM/plex',
		licence: { file: 'IBM-Plex-Sans-OFL.txt', from: `${NPM('@ibm/plex-sans-variable', '1.0.0')}!package/LICENSE.txt`, sha256: '7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da' },
		faces: [
			{ file: 'IBMPlexSans-Variable.ttf', weight: [100, 700], from: `${NPM('@ibm/plex-sans-variable', '1.0.0')}!package/fonts/complete/ttf/IBM Plex Sans Var-Roman.ttf`, sha256: '9f48cc6cb70120b9951d554c60efa51d77c93baf792761fe2e46d9d7fd2c73cc' },
			{ file: 'IBMPlexSans-Italic-Variable.ttf', weight: [100, 700], italic: true, from: `${NPM('@ibm/plex-sans-variable', '1.0.0')}!package/fonts/complete/ttf/IBM Plex Sans Var-Italic.ttf`, sha256: '64532d1c847f76181289688ced05985fff336d26be01cb8bb982c2a37f424388' },
		],
	},
	{
		id: 'work',
		role: 'ui',
		family: 'Work Sans',
		fallback: SANS,
		version: `google/fonts ${GF_REF.slice(0, 7)}`,
		home: 'https://github.com/weiweihuanghuang/Work-Sans',
		licence: { file: 'Work-Sans-OFL.txt', from: GF('worksans/OFL.txt'), sha256: '749aca05078664ce682dce1b1b10096ac397cb088c1a6df4e1bb56f0092a9272' },
		faces: [
			{ file: 'WorkSans-Variable.ttf', weight: [100, 900], from: GF('worksans/WorkSans[wght].ttf'), original: 'f50f61f2ba738e239442d40bf1069adb195c224b6a5a73a581fc2f3ed62a9f63', sha256: '23b81c549fe32536ea0aa66f3f829381289015d16fda9f7760b791689b269fe8' },
			{ file: 'WorkSans-Italic-Variable.ttf', weight: [100, 900], italic: true, from: GF('worksans/WorkSans-Italic[wght].ttf'), original: '0a9f935ea490d3477fc97e40248f356c29bce11a1973939056c4316b122341ec', sha256: 'acbd9d0f173d2a2691a7f5332569a9f9108e992377d42812d84c66b446083dc8' },
		],
	},
	{
		// 300–700 and no italic: a page's italic is slanted by the browser; Compose asks for none.
		id: 'space',
		role: 'ui',
		family: 'Space Grotesk',
		fallback: SANS,
		version: `google/fonts ${GF_REF.slice(0, 7)}`,
		home: 'https://github.com/floriankarsten/space-grotesk',
		licence: { file: 'Space-Grotesk-OFL.txt', from: GF('spacegrotesk/OFL.txt'), sha256: '564ce565c371c5e5bbf286006565a7c9aa55a9f56e7ca58d56e05d649dd61a72' },
		faces: [{ file: 'SpaceGrotesk-Variable.ttf', weight: [300, 700], from: GF('spacegrotesk/SpaceGrotesk[wght].ttf'), original: 'acad6de1fc93436f5c0f1f4137751ef04f1aea3063e7036535970ffcfbd79f72', sha256: '5614979ca5beead3c4f5a9c189b3921651d533fc99b810397e859d292511ec01' }],
	},
	{
		id: 'literata',
		role: 'read',
		family: 'Literata',
		fallback: SERIF,
		version: `google/fonts ${GF_REF.slice(0, 7)}`,
		home: 'https://github.com/googlefonts/literata',
		licence: { file: 'Literata-OFL.txt', from: GF('literata/OFL.txt'), sha256: '8742963604cd89dc81437811a850018fc03b2bfad686d7422c8235967c87614e' },
		faces: [
			{ file: 'Literata-Variable.ttf', weight: [200, 900], from: GF('literata/Literata[opsz,wght].ttf'), original: 'b41138c9373112f32abb589cc22e8674b06ed4048b0c513be922bdd26f274440', sha256: 'f0099692e046ea383ded259b7c542c8f6d621ded9327df3bbb99d019ede06cca' },
			{ file: 'Literata-Italic-Variable.ttf', weight: [200, 900], italic: true, from: GF('literata/Literata-Italic[opsz,wght].ttf'), original: 'd483dfaeba9cbf4ce71d32a52ee65df82f7e35b15fff8d1011cdb242d1fcd465', sha256: '71600a2a4e3c8543e0d992eb20f350c2de0359b1d4a3b59c84ad0c389f74f6da' },
		],
		// x-height at 15–17 px: Geist 8.48 px, Literata 8.12 px (1.044).
		sizeFactor: 1.05,
	},
	{
		id: 'newsreader',
		role: 'read',
		family: 'Newsreader',
		fallback: SERIF,
		version: `google/fonts ${GF_REF.slice(0, 7)}`,
		home: 'https://github.com/productiontype/Newsreader',
		licence: { file: 'Newsreader-OFL.txt', from: GF('newsreader/OFL.txt'), sha256: 'fdfad38143ec470553cae82a1e45320bdd1b9ec70415d37bd0171051d8a4ded8' },
		faces: [
			{ file: 'Newsreader-Variable.ttf', weight: [200, 800], from: GF('newsreader/Newsreader[opsz,wght].ttf'), original: '8a08d13f8a6c0d51be379a60af84f945f65369a67e509ee3c3bdcc421254d7c1', sha256: 'a51c61ab25c687c7cd366ce119fda317697ac0a95d20ebc4c5c6c7748eb15be5' },
			{ file: 'Newsreader-Italic-Variable.ttf', weight: [200, 800], italic: true, from: GF('newsreader/Newsreader-Italic[opsz,wght].ttf'), original: '796668611f80b64d5adf182fde3b6f29ed83b4e7cbec7b96937e84ac01364792', sha256: '6468569f7527726bdc81df3d458667f058328622f5c668ddcab37034b4c45a35' },
		],
		// x-height at 15–17 px: Geist 8.48 px, Newsreader 7.03 px (1.206).
		sizeFactor: 1.2,
	},
	{
		// Static Regular and Bold: a weight between (500) draws as Regular.
		id: 'adwaita',
		role: 'mono',
		family: 'Adwaita Mono',
		fallback: MONO,
		version: '51.0',
		home: 'https://gitlab.gnome.org/GNOME/adwaita-fonts',
		licence: { file: 'Adwaita-Mono-OFL.txt', from: GNOME('LICENSE'), sha256: '459687971d21c53923c1d1c9c062ec273a7ea03226b36195b79ec6af7d98dc81' },
		faces: [
			{ file: 'AdwaitaMono-Regular.ttf', weight: 400, from: GNOME('mono/AdwaitaMono-Regular.ttf'), original: 'ffc549b7fc28057d624086111f1ba0b1f752d2d7ff7c5363dfa064e4dca17d47', sha256: 'a6909233c61775785e0533a631a6a43086a48be6ae172f1075d30879ff3244ab' },
			{ file: 'AdwaitaMono-Bold.ttf', weight: 700, from: GNOME('mono/AdwaitaMono-Bold.ttf'), original: '9963c9a54805dd29cd803aa5f816c9f7c74c7bdae015467a485ae729868d2325', sha256: '8ec5623ff4977e86ba175b602549cf38e192b2c1efda60104570057009060eb9' },
		],
	},
	{
		// The Term build: in plain Iosevka the symbols a terminal counts as one cell (●, ✻) are two cells wide.
		id: 'iosevka',
		role: 'mono',
		family: 'Iosevka',
		fallback: MONO,
		version: '34.9.2 (Iosevka Term, unhinted ttf)',
		home: 'https://github.com/be5invis/Iosevka',
		licence: { file: 'Iosevka-OFL.txt', from: 'https://raw.githubusercontent.com/be5invis/Iosevka/v34.9.2/LICENSE.md', sha256: '4ba53c7c1cb39279aae5f8d7d22054c485c71169920e5a36ed098b115e2e3c5d' },
		faces: [
			{ file: 'IosevkaTerm-Regular.ttf', weight: 400, from: `${IOSEVKA}!IosevkaTerm-Regular.ttf`, original: '2a10db4b51673b5775f01baddd62ea80434b0db6b01e66049f57215d537a9925', sha256: '4522334020773490d6019cd37ce3f3ca7b8b7cad56e9f69f02073d5729429bbc' },
			{ file: 'IosevkaTerm-Bold.ttf', weight: 700, from: `${IOSEVKA}!IosevkaTerm-Bold.ttf`, original: '8cabf6cf8bd3be7a9008fcfabb9f97422493195f106793da65837dca5a3e663c', sha256: 'aa75f87200726bba7b15352e06f6c09e8332a9a2a42a30de6cbba5168ad76312' },
		],
	},
	{
		// The icons terminal programs draw (powerline, devicons, the prompt's): one file behind every mono font,
		// each glyph one cell wide. Not a choice in the settings.
		id: 'nerd-symbols',
		role: 'symbols',
		family: SYMBOLS_FAMILY,
		fallback: 'monospace',
		version: '3.5.1 (Nerd Fonts, symbols only)',
		home: 'https://github.com/ryanoasis/nerd-fonts',
		licence: { file: 'Symbols-Nerd-Font-MIT.txt', from: `${NERD}!LICENSE`, sha256: '84a7a98c82140fb12c37fe42b93805baa16024cb3e5acc599b7ffe612c55d847' },
		faces: [{ file: 'SymbolsNerdFontMono-Regular.ttf', weight: 400, from: `${NERD}!SymbolsNerdFontMono-Regular.ttf`, sha256: 'fe471e538392f51910faab985fa8e192a39dd3426125edd15b71b3680df0e749' }],
	},
];

export interface FontChoice {
	id: string;
	name: string;
}

/** The settings' options per role, the default first. The reading font starts with "Same as UI". */
export const FONT_CHOICES: Record<FontRole, FontChoice[]> = {
	ui: FONTS.filter((f) => f.role === 'ui').map((f) => ({ id: f.id, name: f.family })),
	read: [{ id: READ_SAME, name: 'Same as UI' }, ...FONTS.filter((f) => f.role === 'read').map((f) => ({ id: f.id, name: f.family }))],
	mono: FONTS.filter((f) => f.role === 'mono').map((f) => ({ id: f.id, name: f.family })),
};

/** Each role's default: the first choice. */
export const FONT_DEFAULTS: Record<FontRole, string> = { ui: FONT_CHOICES.ui[0]!.id, read: FONT_CHOICES.read[0]!.id, mono: FONT_CHOICES.mono[0]!.id };

/** The pages' attribute (and address and pref name) for each role: `data-font-ui` …, `fontUi` …. */
export const FONT_ATTRS: Record<FontRole, { attr: string; pref: string }> = {
	ui: { attr: 'fontUi', pref: 'fontUi' },
	read: { attr: 'fontRead', pref: 'fontRead' },
	mono: { attr: 'fontMono', pref: 'fontMono' },
};

/** The family a role's choice names, or null ("same as UI", or not one of the role's). */
export function fontFamily(role: FontRole, id: string): FontFamilyDef | null {
	return FONTS.find((f) => f.role === role && f.id === id) ?? null;
}

/** A choice as the settings take it: one of the role's, else the default. */
export function fontPick(role: FontRole, id: string | null | undefined): string {
	return FONT_CHOICES[role].some((c) => c.id === id) ? (id as string) : FONT_DEFAULTS[role];
}

/** The weights the Compose chrome asks for (400, Material's 500, SemiBold, the tokens' 650, Bold): one Font each from a variable face. */
export const COMPOSE_WEIGHTS = [400, 500, 600, 650, 700] as const;
