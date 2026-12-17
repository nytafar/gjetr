// The themes in the repo (ADR-0016). A theme is seeds per mode; a role is written out only where the
// computed one does not suit the theme. The default theme writes out today's values, so today's look does
// not move.
import { fromOmarchy, parseColorsToml } from './omarchy.ts';
import type { ThemeSource } from './types.ts';

const standard: ThemeSource = {
	id: 'default',
	name: 'Gjetr',
	dark: {
		seeds: { ground: '#18191c', ink: '#e7e7ea', accent: '#ecebe5', onAccent: '#17181a', tint: '#8fa6d6', red: '#ff6b63', amber: '#f5a623', green: '#4ccb8c', blue: '#5ea9ff' },
		roles: {
			canvas: '#111113', 'surface-raised': '#202125', 'surface-high': '#2a2c31', 'surface-top': '#34363d', border: '#2e3036', 'border-strong': '#474a53',
			'text-muted': '#a2a4ad', 'text-faint': '#6c6f79', link: '#8fb8ff', focus: '#8fb8ff', call: '#3ddc84', hangup: '#ff5a52', 'term-bg': '#0d0d0f', 'term-fg': '#d3d4d8',
		},
	},
	light: {
		seeds: { ground: '#f8f7f3', ink: '#1c1c1f', accent: '#1c1c1f', onAccent: '#f8f7f3', tint: '#5d6f99', red: '#c42f28', amber: '#b76a00', green: '#117a45', blue: '#1564d1' },
		roles: {
			canvas: '#eceae3', 'surface-raised': '#ffffff', 'surface-high': '#eae8e1', 'surface-top': '#e1dfd7', border: '#dddbd2', 'border-strong': '#b9b7ae',
			'text-muted': '#595b63', 'text-faint': '#8d8f98', link: '#1d5fd3', focus: '#1d5fd3', 'term-bg': '#fbfaf7', 'term-fg': '#26272b',
		},
	},
};

// Melange, by Sergio Alejandro Vargas (savq/melange-nvim, MIT). Its rows: a the greys, b the bright hues,
// c the dim hues. The terminal uses c for the normal colours and b for the bright ones, as Melange's own
// terminal files do.
const melange: ThemeSource = {
	id: 'melange',
	name: 'Melange',
	credit: 'Melange by Sergio Alejandro Vargas (savq/melange-nvim), MIT',
	dark: {
		seeds: { ground: '#292522', ink: '#ece1d7', accent: '#ebc06d', onAccent: '#292522', tint: '#c1a78e', red: '#d47766', amber: '#ebc06d', green: '#85b695', blue: '#a3a9ce', magenta: '#cf9bc2', cyan: '#89b3b6' },
		roles: { 'surface-raised': '#34302c', 'surface-high': '#403a36', 'text-muted': '#c1a78e', 'text-faint': '#867462', 'term-bg': '#292522', 'term-fg': '#ece1d7' },
		ansi: ['#34302c', '#bd8183', '#78997a', '#e49b5d', '#7f91b2', '#b380b0', '#7b9695', '#c1a78e', '#867462', '#d47766', '#85b695', '#ebc06d', '#a3a9ce', '#cf9bc2', '#89b3b6', '#ece1d7'],
	},
	light: {
		seeds: { ground: '#f1f1f1', ink: '#54433a', accent: '#54433a', onAccent: '#f1f1f1', tint: '#a98a78', red: '#bf0021', amber: '#a06d00', green: '#3a684a', blue: '#465aa4', magenta: '#904180', cyan: '#3d6568' },
		roles: { 'surface-raised': '#ffffff', 'surface-high': '#e9e1db', 'surface-top': '#d9d3ce', 'text-muted': '#7d6658', 'text-faint': '#a98a78', 'term-bg': '#f1f1f1', 'term-fg': '#54433a' },
		ansi: ['#e9e1db', '#c77b8b', '#6e9b72', '#bc5c00', '#7892bd', '#be79bb', '#739797', '#7d6658', '#a98a78', '#bf0021', '#3a684a', '#a06d00', '#465aa4', '#904180', '#3d6568', '#54433a'],
	},
};

// Miasma, by xero (xero/miasma.nvim), as Omarchy ships it: its colors.toml, read the way a host's is.
const MIASMA = `
mode = "dark"
accent = "#78824b"
selection = "#383838"
muted = "#666666"
background = "#222222"
dark_background = "#191919"
darker_background = "#121212"
lighter_background = "#2c2c2c"
foreground = "#c2c2b0"
dark_foreground = "#555555"
light_foreground = "#8a8a7e"
bright_foreground = "#c2c2b0"
red = "#685742"
yellow = "#b36d43"
orange = "#8d6242"
green = "#5f875f"
cyan = "#c9a554"
blue = "#78824b"
magenta = "#bb7744"
brown = "#463121"
bright_red = "#685742"
bright_yellow = "#b36d43"
bright_green = "#5f875f"
bright_cyan = "#c9a554"
bright_blue = "#78824b"
bright_magenta = "#bb7744"
`;
const miasma = fromOmarchy('miasma', 'Miasma', parseColorsToml(MIASMA), 'Miasma by xero (xero/miasma.nvim), as shipped with Omarchy');

// Claude's light look: the cream ground, near-black ink and clay accent of Anthropic's published brand
// colours. The name says where the palette comes from; it is not an Anthropic theme.
const claude: ThemeSource = {
	id: 'claude',
	name: 'Claude',
	credit: "After Anthropic's published brand colours; not affiliated",
	light: {
		seeds: { ground: '#faf9f5', ink: '#141413', accent: '#d97757', tint: '#b0aea5', red: '#b3402e', amber: '#b7791f', green: '#788c5d', blue: '#6a9bcc', magenta: '#a8689a', cyan: '#4f8f8b' },
		roles: { canvas: '#f0eee6', 'surface-raised': '#ffffff', 'surface-high': '#e8e6dc', 'surface-top': '#dedcd1' },
	},
};

/** The themes in the repo, the default first. */
export const THEMES: readonly ThemeSource[] = [standard, melange, miasma, claude];
export const DEFAULT_THEME = 'default';
/** The id of the theme that follows the host (Omarchy). Its seeds arrive at runtime. */
export const HOST_THEME = 'omarchy';
