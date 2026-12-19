// The themes in the repo (ADR-0016). A theme is seeds per mode; a role is written out only where the
// computed one does not suit the theme. The default theme writes out today's values, so today's look does
// not move.
import { withAlpha } from './color.ts';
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
const miasma = fromOmarchy('miasma', 'Miasma', parseColorsToml(MIASMA), 'Miasma by xero (xero/miasma.nvim, CC0), as shipped with Omarchy');

// A clay accent on warm paper or charcoal. Both modes use the same hues for agent states.
const claude: ThemeSource = {
	id: 'claude',
	name: 'Claude',
	credit: "Original colours inspired by Anthropic's Claude apps (November 2026), unaffiliated",
	dark: {
		seeds: { ground: '#262624', ink: '#f0eee6', accent: '#e89171', onAccent: '#241a16', tint: '#ba9787', red: '#ee8382', amber: '#dfb26d', green: '#91bd98', blue: '#89b3dc', magenta: '#c293b5', cyan: '#80bdb7' },
		mix: { canvas: 16, border: 12, borderStrong: 25 },
	},
	light: {
		seeds: { ground: '#faf9f6', ink: '#1e1e1c', accent: '#b34e30', onAccent: '#ffffff', red: '#b13e32', amber: '#905a1c', green: '#496f50', blue: '#426a90', magenta: '#895078', cyan: '#346e70' },
		mix: { muted: 67 },
		roles: { canvas: '#f3f2ee', 'surface-raised': '#ffffff', 'surface-high': '#efeee9', 'surface-top': '#e6e5df', border: '#e4e3de', 'border-strong': '#c6c5bf' },
	},
};

// Medium ground, with orange for actions and a cooler blue to separate work from completion.
const gruvboxMaterial: ThemeSource = {
	id: 'gruvbox-material',
	name: 'Gruvbox Material',
	credit: 'Gruvbox Material by sainnhe (sainnhe/gruvbox-material), MIT',
	dark: {
		seeds: { ground: '#282828', ink: '#e3cda7', accent: '#e78a4e', tint: '#c59b76', red: '#ef796f', amber: '#d8a657', green: '#a9b665', blue: '#83b5bf', magenta: '#d3869b', cyan: '#89b482' },
		mix: { muted: 72, faint: 57 },
		roles: { 'term-bg': '#282828', 'term-fg': '#d4be98', 'term-cursor': '#d4be98' },
		ansi: ['#282828', '#ea6962', '#a9b665', '#d8a657', '#7daea3', '#d3869b', '#89b482', '#d4be98', '#7c6f64', '#ea6962', '#a9b665', '#d8a657', '#7daea3', '#d3869b', '#89b482', '#ddc7a1'],
	},
	light: {
		seeds: { ground: '#fbf1c7', ink: '#543c2c', accent: '#a54717', tint: '#b68b5e', red: '#b33838', amber: '#915800', green: '#617126', blue: '#396979', magenta: '#945e80', cyan: '#4c7a5d' },
		mix: { muted: 77, faint: 61 },
		roles: { 'term-bg': '#fbf1c7', 'term-fg': '#654735', 'term-cursor': '#654735' },
		ansi: ['#fbf1c7', '#c14a4a', '#6c782e', '#b47109', '#45707a', '#945e80', '#4c7a5d', '#654735', '#a89984', '#c14a4a', '#6c782e', '#b47109', '#45707a', '#945e80', '#4c7a5d', '#4f3829'],
	},
};

const everforest: ThemeSource = {
	id: 'everforest',
	name: 'Everforest',
	credit: 'Everforest by sainnhe (sainnhe/everforest), MIT',
	dark: {
		seeds: { ground: '#2d353b', ink: '#ded3b9', accent: '#a7c080', tint: '#98b995', red: '#f18788', amber: '#dbbc7f', green: '#a7c080', blue: '#83bace', magenta: '#d699b6', cyan: '#83c092' },
		mix: { muted: 76, faint: 59 },
		roles: { 'term-bg': '#232a2e', 'term-fg': '#d3c6aa', 'term-cursor': '#e69875', 'term-selection': '#543a48' },
		ansi: ['#7a8478', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#f2efdf', '#a6b0a0', '#f85552', '#8da101', '#dfa000', '#3a94c5', '#df69ba', '#35a77c', '#fffbef'],
	},
	light: {
		seeds: { ground: '#fdf6e3', ink: '#3d5155', accent: '#506c31', tint: '#879e73', red: '#b94344', amber: '#8b5c0d', green: '#57772b', blue: '#276e92', magenta: '#a64f80', cyan: '#287d65' },
		mix: { muted: 81, faint: 64 },
		roles: { 'term-bg': '#efebd4', 'term-fg': '#5c6a72', 'term-cursor': '#f57d26', 'term-selection': '#eaedc8' },
		ansi: ['#7a8478', '#e67e80', '#9ab373', '#c1a266', '#7fbbb3', '#d699b6', '#83c092', '#b2af9f', '#a6b0a0', '#f85552', '#8da101', '#dfa000', '#3a94c5', '#df69ba', '#35a77c', '#fffbef'],
	},
};

const srcery: ThemeSource = {
	id: 'srcery',
	name: 'Srcery',
	credit: 'Srcery by Daniel Berg and contributors (srcery-colors/srcery-terminal), MIT',
	dark: {
		seeds: { ground: '#1c1b19', ink: '#fce8c3', accent: '#ff8a36', tint: '#d48047', red: '#f75341', amber: '#fbb829', green: '#98bc37', blue: '#68a8e4', magenta: '#ff5c8f', cyan: '#2be4d0' },
		roles: { 'term-bg': '#1c1b19', 'term-fg': '#fce8c3', 'term-cursor': '#fbb829' },
		ansi: ['#1c1b19', '#ef2f27', '#519f50', '#fbb829', '#2c78bf', '#e02c6d', '#0aaeb3', '#baa67f', '#918175', '#f75341', '#98bc37', '#fed06e', '#68a8e4', '#ff5c8f', '#2be4d0', '#fce8c3'],
	},
};

const kanagawaDragon: ThemeSource = {
	id: 'kanagawa-dragon',
	name: 'Kanagawa Dragon',
	credit: 'Kanagawa Dragon by Tommaso Laurenzi (rebelot/kanagawa.nvim), MIT',
	dark: {
		seeds: { ground: '#181616', ink: '#ced2cc', accent: '#c4b28a', tint: '#b09d80', red: '#c4746e', amber: '#e6b978', green: '#91a87d', blue: '#85adbf', magenta: '#a292a3', cyan: '#8ea4a2' },
		roles: { 'term-bg': '#181616', 'term-fg': '#c5c9c5', 'term-cursor': '#c8c093' },
		ansi: ['#0d0c0c', '#c4746e', '#8a9a7b', '#c4b28a', '#8ba4b0', '#a292a3', '#8ea4a2', '#c8c093', '#a6a69c', '#e46876', '#87a987', '#e6c384', '#7fb4ca', '#938aa9', '#7aa89f', '#c5c9c5'],
	},
};

const kanagawaWave: ThemeSource = {
	id: 'kanagawa-wave',
	name: 'Kanagawa Wave',
	credit: 'Kanagawa Wave by Tommaso Laurenzi (rebelot/kanagawa.nvim), MIT',
	dark: {
		seeds: { ground: '#1f1f28', ink: '#dcd7ba', accent: '#7fb4ca', tint: '#809cce', red: '#e46876', amber: '#e6c384', green: '#98bb6c', blue: '#7e9cd8', magenta: '#957fb8', cyan: '#7aa89f' },
		roles: { 'term-bg': '#1f1f28', 'term-fg': '#dcd7ba', 'term-cursor': '#dcd7ba' },
		ansi: ['#090618', '#c34043', '#76946a', '#c0a36e', '#7e9cd8', '#957fb8', '#6a9589', '#c8c093', '#727169', '#e82424', '#98bb6c', '#e6c384', '#7fb4ca', '#938aa9', '#7aa89f', '#dcd7ba'],
	},
};

const kanagawaLotus: ThemeSource = {
	id: 'kanagawa-lotus',
	name: 'Kanagawa Lotus',
	credit: 'Kanagawa Lotus by Tommaso Laurenzi (rebelot/kanagawa.nvim), MIT',
	light: {
		seeds: { ground: '#f2ecbc', ink: '#43435b', accent: '#624c83', tint: '#8a81a8', red: '#b53048', amber: '#865916', green: '#4b702e', blue: '#435f91', magenta: '#b35b79', cyan: '#597b75' },
		mix: { muted: 80, faint: 63 },
		roles: { 'term-bg': '#f2ecbc', 'term-fg': '#545464', 'term-cursor': '#43436c' },
		ansi: ['#1f1f28', '#c84053', '#6f894e', '#77713f', '#4d699b', '#b35b79', '#597b75', '#545464', '#8a8980', '#d7474b', '#6e915f', '#836f4a', '#6693bf', '#624c83', '#5e857a', '#43436c'],
	},
};

const zenburn: ThemeSource = {
	id: 'zenburn',
	name: 'Zenburn',
	credit: 'Zenburn by Jani Nurminen (jnurmine/Zenburn), GNU GPL (version unspecified)',
	dark: {
		seeds: { ground: '#3f3f3f', ink: '#e4e4d4', accent: '#d0bfab', tint: '#a8a59b', red: '#e3a1a1', amber: '#f0dfaf', green: '#9fcea9', blue: '#94bff3', magenta: '#dc8cc3', cyan: '#8cd0d3' },
		mix: { raised: 3, high: 6, muted: 77, faint: 63 },
		roles: { 'term-bg': '#3f3f3f', 'term-fg': '#dcdccc', 'term-cursor': '#73635a', 'term-selection': '#21322f' },
		ansi: ['#4d4d4d', '#7d5d5d', '#60b48a', '#f0dfaf', '#5d6d7d', '#dc8cc3', '#8cd0d3', '#dcdccc', '#709080', '#dca3a3', '#c3bf9f', '#e0cf9f', '#94bff3', '#ec93d3', '#93e0e3', '#ffffff'],
	},
};

const mellow: ThemeSource = {
	id: 'mellow',
	name: 'Mellow',
	credit: 'Mellow by Rohit K Viswanath (mellow-theme/mellow.nvim), MIT',
	dark: {
		seeds: { ground: '#161617', ink: '#d0ced4', accent: '#e29eca', tint: '#b899b9', red: '#f5a191', amber: '#ebc287', green: '#90b99f', blue: '#aca1cf', magenta: '#e29eca', cyan: '#ea83a5' },
		roles: { 'term-bg': '#161617', 'term-fg': '#c9c7cd', 'term-cursor': '#cac9dd', 'term-selection': '#2a2a2d' },
		ansi: ['#27272a', '#f5a191', '#90b99f', '#e6b99d', '#aca1cf', '#e29eca', '#ea83a5', '#c1c0d4', '#424246', '#ffae9f', '#9dc6ac', '#f0c5a9', '#b9aeda', '#ecaad6', '#f591b2', '#cac9dd'],
	},
};

const zenbones: ThemeSource = {
	id: 'zenbones',
	name: 'Zenbones',
	credit: 'Zenbones by Michael Chris Lopez (zenbones-theme/zenbones.nvim), MIT',
	dark: {
		seeds: { ground: '#1c1917', ink: '#c6cfd5', accent: '#d4dde2', tint: '#917e74', red: '#e8838f', amber: '#d59a60', green: '#8bae68', blue: '#61abda', magenta: '#cf86c1', cyan: '#65b8c1' },
		mix: { muted: 72, faint: 58 },
		roles: { 'term-bg': '#1c1917', 'term-fg': '#b4bdc3', 'term-cursor': '#c4cacf', 'term-selection': '#3d4042' },
		ansi: ['#1c1917', '#de6e7c', '#819b69', '#b77e64', '#6099c0', '#b279a7', '#66a5ad', '#b4bdc3', '#4d4540', '#e8838f', '#8bae68', '#d68c67', '#61abda', '#cf86c1', '#65b8c1', '#888f94'],
	},
	light: {
		seeds: { ground: '#f0edec', ink: '#2c363c', accent: '#2c363c', tint: '#9c8f8a', red: '#a8334c', amber: '#905323', green: '#4f6c31', blue: '#286486', magenta: '#88507d', cyan: '#3b8992' },
		roles: { 'term-bg': '#f0edec', 'term-fg': '#2c363c', 'term-cursor': '#2c363c', 'term-selection': '#cbd9e3' },
		ansi: ['#f0edec', '#a8334c', '#4f6c31', '#944927', '#286486', '#88507d', '#3b8992', '#2c363c', '#b5a7a0', '#94253e', '#3f5a22', '#803d1c', '#1d5573', '#7b3b70', '#2b747c', '#4f5e68'],
	},
};

const forestbones: ThemeSource = {
	id: 'forestbones',
	name: 'Forestbones',
	credit: 'Forestbones by Michael Chris Lopez (zenbones-theme/zenbones.nvim), MIT',
	dark: {
		seeds: { ground: '#252e2c', ink: '#e7dcc4', accent: '#e4d7bb', tint: '#a3a992', red: '#f18788', amber: '#dbbc7f', green: '#a7c080', blue: '#86b8cb', magenta: '#d699b6', cyan: '#83c092' },
		mix: { muted: 72, faint: 57 },
		roles: { 'term-bg': '#2c343a', 'term-fg': '#e7dcc4', 'term-cursor': '#ebe2cf', 'term-selection': '#615b51' },
		ansi: ['#2c343a', '#e67c7f', '#a9c181', '#ddbd7f', '#7fbcb4', '#d69ab7', '#83c193', '#e7dcc4', '#45525c', '#ed9294', '#b0ce7b', '#edc77a', '#7ac9c0', '#e5a7c4', '#7dd093', '#b2a790'],
	},
	light: {
		seeds: { ground: '#f5f3e8', ink: '#3a4a49', accent: '#344f49', tint: '#8c9c85', red: '#b84040', amber: '#92591a', green: '#50742c', blue: '#326c8b', magenta: '#b35280', cyan: '#287963' },
		mix: { muted: 79, faint: 63 },
		roles: { 'term-bg': '#faf3e1', 'term-fg': '#4f5b62', 'term-cursor': '#4f5b62', 'term-selection': '#d3dfe6' },
		ansi: ['#faf3e1', '#f85550', '#8da200', '#dea000', '#3a94c4', '#df69ba', '#36a87e', '#4f5b62', '#dbc988', '#e6271c', '#758700', '#b98500', '#297ca6', '#ca43a3', '#258c67', '#6e7f88'],
	},
};

// The light companion uses Lotus ink on a paler paper.
const kanagawabones: ThemeSource = {
	id: 'kanagawabones',
	name: 'Kanagawabones',
	credit: 'Kanagawabones by Michael Chris Lopez (zenbones-theme/zenbones.nvim), MIT (dark), original light adaptation after Kanagawa Lotus by Tommaso Laurenzi (rebelot/kanagawa.nvim), MIT',
	dark: {
		seeds: { ground: '#211f24', ink: '#ddd8bb', accent: '#e6e0c2', tint: '#a9a48d', red: '#e46a78', amber: '#e5c283', green: '#98bc6d', blue: '#7eb3c9', magenta: '#957fb8', cyan: '#7aa89f' },
		mix: { muted: 68 },
		roles: { 'term-bg': '#1f1f28', 'term-fg': '#ddd8bb', 'term-cursor': '#e6e0c2', 'term-selection': '#49473e' },
		ansi: ['#1f1f28', '#e46a78', '#98bc6d', '#e5c283', '#7eb3c9', '#957fb8', '#7eb3c9', '#ddd8bb', '#49495e', '#ec818c', '#9ec967', '#f1c982', '#7bc2df', '#a98fd2', '#7bc2df', '#a8a48d'],
	},
	light: {
		seeds: { ground: '#f6f1db', ink: '#3c3c50', accent: '#343445', tint: '#9592ab', red: '#b03849', amber: '#8e5b26', green: '#536e39', blue: '#48648b', magenta: '#784984', cyan: '#3d726a' },
		mix: { muted: 75, faint: 60 },
	},
};

const flexoki: ThemeSource = {
	id: 'flexoki',
	name: 'Flexoki',
	credit: 'Flexoki by Steph Ango (kepano/flexoki), MIT',
	dark: {
		seeds: { ground: '#100f0f', ink: '#d1cfc5', accent: '#3aa99f', tint: '#75a49b', red: '#df5b4b', amber: '#d0a215', green: '#879a39', blue: '#5296ce', magenta: '#ce5d97', cyan: '#3aa99f' },
		roles: { 'term-bg': '#100f0f', 'term-fg': '#cecdc3', 'term-cursor': '#cecdc3', 'term-selection': '#403e3c' },
		ansi: ['#100f0f', '#d14d41', '#879a39', '#d0a215', '#4385be', '#ce5d97', '#3aa99f', '#878580', '#575653', '#af3029', '#66800b', '#ad8301', '#205ea6', '#a02f6f', '#24837b', '#cecdc3'],
	},
	light: {
		seeds: { ground: '#fffcf0', ink: '#100f0f', accent: '#1c706b', tint: '#669c95', red: '#af3029', amber: '#946800', green: '#587108', blue: '#205ea6', magenta: '#a02f6f', cyan: '#24837b' },
		roles: { 'term-bg': '#fffcf0', 'term-fg': '#100f0f', 'term-cursor': '#100f0f', 'term-selection': '#cecdc3' },
		ansi: ['#100f0f', '#af3029', '#66800b', '#ad8301', '#205ea6', '#a02f6f', '#24837b', '#6f6e69', '#b7b5ac', '#d14d41', '#879a39', '#d0a215', '#4385be', '#ce5d97', '#3aa99f', '#cecdc3'],
	},
};

// Coffee brown with a coral accent. The terminal derives its colours from these seeds too.
const ristretto: ThemeSource = {
	id: 'ristretto',
	name: 'Ristretto',
	credit: 'Original colours inspired by Monokai Pro Ristretto by Wimer Hazenberg (Monokai, proprietary)',
	dark: {
		seeds: { ground: '#271e1b', ink: '#f6e6dc', accent: '#ff9075', tint: '#d48d77', red: '#ff7082', amber: '#ffc566', green: '#b3d86a', blue: '#91bafa', magenta: '#c29ded', cyan: '#75d6bf' },
	},
};

// The look of iPadOS and iOS (asked for on 2026-12-18, a light and dark theme that sits well on an iPad): the
// system's greys, grounds and separators, and its blue for what acts. Original values after Apple's published
// system colours; the light mode's state hues are the darker, accessible ones, readable as text on white.
const cupertino: ThemeSource = {
	id: 'cupertino',
	name: 'Cupertino',
	credit: 'After the system colours of iPadOS and iOS, unaffiliated',
	dark: {
		seeds: { ground: '#1c1c1e', ink: '#ffffff', accent: '#0071eb', onAccent: '#ffffff', tint: '#98989f', red: '#ff453a', amber: '#ff9f0a', green: '#30d158', blue: '#0a84ff', magenta: '#bf5af2', cyan: '#64d2ff' },
		roles: {
			canvas: '#000000', 'surface-raised': '#2c2c2e', 'surface-high': '#3a3a3c', 'surface-top': '#48484a', border: '#38383a', 'border-strong': '#545458',
			'text-muted': '#98989f', 'text-faint': '#747578', link: '#2895ff', focus: '#0a84ff', 'term-bg': '#1c1c1e', 'term-fg': '#ebebf5',
		},
	},
	light: {
		seeds: { ground: '#ffffff', ink: '#000000', accent: '#0071eb', onAccent: '#ffffff', tint: '#8e8e93', red: '#d70015', amber: '#b25000', green: '#248a3d', blue: '#0040dd', magenta: '#8944ab', cyan: '#0071a4' },
		roles: {
			canvas: '#f2f2f7', 'surface-raised': '#ffffff', 'surface-high': '#f2f2f7', 'surface-top': '#e5e5ea', border: '#e5e5ea', 'border-strong': '#c6c6c8',
			'text-muted': '#6c6c70', 'text-faint': '#959498', link: '#0070f5', focus: '#007aff', 'term-bg': '#ffffff', 'term-fg': '#1c1c1e',
		},
	},
};

// Ink: for an e-ink reader, where the screen is sixteen greys, a soft edge ghosts and every fill costs a refresh.
// White paper, black text, no shadow. Colour still means state on a colour screen, but each signal sits at its
// own lightness, so that in grey they still read apart: error darkest, then blocked, working, done.
// Three takes on how surfaces are told apart, to choose one from (the others go once it is chosen):
//   Line   every surface is paper; one mid-grey hairline where two things would run together.
//   Bare   no lines: whitespace and type do the work, and one pale grey is the only fill (fields, code, cards).
//   Paper  a warm off-white with soft hairlines and tone, closer to a printed page.
const INK_SIGNALS = { red: '#7e0000', amber: '#704d00', green: '#3e9b64', blue: '#1866d3', magenta: '#7a2a7a', cyan: '#16615f' };
/** The terminal on white: dark hues, the "whites" as greys that stay readable on paper. */
const INK_ANSI = ['#000000', '#7e0000', '#2f6b38', '#704d00', '#1866d3', '#7a2a7a', '#16615f', '#4a4a4a', '#707070', '#a01818', '#3e7d47', '#86600a', '#2f63d0', '#8f3a8f', '#1f7470', '#262626'];
const INK_COMMON = {
	'text-muted': '#3d3d3d', 'text-faint': '#6b6b6b', link: '#1866d3', focus: '#000000',
	selection: withAlpha('#000000', 0.16), press: withAlpha('#000000', 0.12), scrim: withAlpha('#000000', 0.4),
	'term-fg': '#000000', 'term-cursor': '#000000', 'term-selection': withAlpha('#000000', 0.2),
} as const;

const inkLine: ThemeSource = {
	id: 'ink-line',
	name: 'Ink · Line',
	flat: true,
	light: {
		seeds: { ground: '#ffffff', ink: '#000000', accent: '#000000', onAccent: '#ffffff', tint: '#6b6b6b', ...INK_SIGNALS },
		roles: {
			...INK_COMMON,
			canvas: '#ffffff', 'surface-raised': '#ffffff', 'surface-high': '#e4e4e4', 'surface-top': '#d2d2d2', border: '#8c8c8c', 'border-strong': '#3d3d3d',
			'term-bg': '#ffffff',
		},
		ansi: INK_ANSI,
	},
};

const inkBare: ThemeSource = {
	id: 'ink-bare',
	name: 'Ink · Bare',
	flat: true,
	light: {
		seeds: { ground: '#ffffff', ink: '#000000', accent: '#000000', onAccent: '#ffffff', tint: '#6b6b6b', ...INK_SIGNALS },
		roles: {
			...INK_COMMON,
			canvas: '#ffffff', 'surface-raised': '#efefef', 'surface-high': '#e2e2e2', 'surface-top': '#d4d4d4', border: '#ffffff', 'border-strong': '#bdbdbd',
			'term-bg': '#ffffff',
		},
		ansi: INK_ANSI,
	},
};

const inkPaper: ThemeSource = {
	id: 'ink-paper',
	name: 'Ink · Paper',
	flat: true,
	light: {
		seeds: { ground: '#f6f3ec', ink: '#1b1a17', accent: '#1b1a17', onAccent: '#f6f3ec', tint: '#76716a', ...INK_SIGNALS },
		roles: {
			...INK_COMMON,
			'text-muted': '#4a463f', 'text-faint': '#6e6962', focus: '#1b1a17',
			canvas: '#efebe2', 'surface-raised': '#fbf9f4', 'surface-high': '#ebe6db', 'surface-top': '#e0dacd', border: '#cfc9bd', 'border-strong': '#a39d90',
			'term-bg': '#f6f3ec', 'term-fg': '#1b1a17', 'term-cursor': '#1b1a17',
		},
		ansi: INK_ANSI,
	},
};

/** The themes in the repo, the default first. */
export const THEMES: readonly ThemeSource[] = [
	standard, melange, miasma, claude, cupertino,
	gruvboxMaterial,
	everforest,
	srcery,
	kanagawaDragon,
	kanagawaWave,
	kanagawaLotus,
	zenburn,
	mellow,
	zenbones,
	forestbones,
	kanagawabones,
	flexoki,
	ristretto,
	inkLine,
	inkBare,
	inkPaper,
];
export const DEFAULT_THEME = 'default';
/** The id of the theme that follows the host (Omarchy). Its seeds arrive at runtime. */
export const HOST_THEME = 'omarchy';
