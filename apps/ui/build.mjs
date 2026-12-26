// One command: builds the design gallery into dist/.
//   - the gallery's pages (index, tokens, row, agents, workspace, topbar, terminal, notifications, settings, usage,
//     usage-lab):
//     HTML + ui.js + the sheets
//   - native.html: the Gjetr plugin's native view, bundled with the `obsidian` stand-in (src/native). The
//     plugin is read from the submodule at vendor/obsidian-herdr (pinned to a commit), or from GJETR_PLUGIN
//     when set (a local checkout), and is not changed. Without the plugin on disk the rest still builds and
//     native.html is left out.
//   node build.mjs [--minify] [--app] [--out <dir>]
//   --app: what the phone app bundles into its APK (Gradle runs this): minified, no source maps, and a
//   missing plugin is an error instead of a warning. --out: where to write (default dist/).
import { build } from 'esbuild';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { builtinModules } from 'node:module';

const here = new URL('.', import.meta.url).pathname;
const root = join(here, '../..');
const plugin = process.env.GJETR_PLUGIN ? resolve(process.env.GJETR_PLUGIN.replace(/^~(?=\/|$)/, homedir())) : join(root, 'vendor/obsidian-herdr');
const args = process.argv.slice(2);
const app = args.includes('--app');
const outAt = args.indexOf('--out');
const dist = outAt >= 0 && args[outAt + 1] ? resolve(args[outAt + 1]) : join(here, 'dist');
const minify = app || args.includes('--minify');
const hasPlugin = existsSync(join(plugin, 'src/native/surface.ts'));
if (!existsSync(join(root, 'node_modules/esbuild'))) {
	console.error('apps/ui: no node_modules at the repo root. Run `npm ci` there first.');
	process.exit(1);
}
if (app && !hasPlugin) {
	console.error(
		`apps/ui: no Gjetr plugin source at ${plugin}.\n` +
			'  Check out the submodule (git submodule update --init vendor/obsidian-herdr), or set GJETR_PLUGIN to a local checkout.',
	);
	process.exit(1);
}
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const common = { absWorkingDir: here, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', sourcemap: app ? false : 'linked', minify, logLevel: 'warning' };

await build({ ...common, entryPoints: ['src/gallery/main.js'], outfile: join(dist, 'ui.js'), nodePaths: [join(root, 'node_modules')] });
for (const sheet of ['tokens.css', 'ui.css', 'axes.css', 'obsidian-vars.css', 'native-base.css']) await copyFile(join(here, 'src/styles', sheet), join(dist, sheet));
let hostTheme = null;
/** Where the app's fonts go in the build (not `fonts/`, the lab's candidates). */
const TYPEFACES = 'typefaces';
// The themes (ADR-0016): every theme, mode and OLED switch as literal custom properties, and the density,
// shape and reading tables, computed by packages/theme. Linked right after tokens.css on every page.
{
	const { THEMES, DEFAULT_THEME, HOST_THEME, deriveAll, emitThemesCss, emitScalesCss, emitFontsCss, fromOmarchy, parseColorsToml } = await import('../../packages/theme/src/index.ts');
	const themes = [...THEMES];
	// The gallery also draws "current Omarchy theme" when the machine that builds it has one: the same
	// reading and derivation the host does for the app. Never in the app's bundle, where it arrives at runtime.
	const current = join(homedir(), '.local/state/omarchy/current');
	if (!app && existsSync(join(current, 'theme/colors.toml'))) {
		try {
			const name = existsSync(join(current, 'theme.name')) ? (await readFile(join(current, 'theme.name'), 'utf8')).trim() : 'host';
			const theme = fromOmarchy(HOST_THEME, `Current Omarchy theme (${name})`, parseColorsToml(await readFile(join(current, 'theme/colors.toml'), 'utf8')));
			themes.push(theme);
			hostTheme = { id: theme.id, name: theme.name, modes: [theme.dark ? 'dark' : '', theme.light ? 'light' : ''].filter(Boolean) };
		} catch (e) {
			console.warn(`apps/ui: the host's Omarchy theme was left out: ${e.message}`);
		}
	}
	await writeFile(join(dist, 'themes.css'), `${emitThemesCss(themes.flatMap(deriveAll), DEFAULT_THEME)}\n${emitScalesCss()}\n${emitFontsCss(TYPEFACES)}`);
}
// The fonts the settings offer (packages/theme/src/fonts.ts), with their licences: in the app's bundle too, where
// Android's Typeface and Compose read the same files from the assets (ui/typefaces/).
{
	const { FONTS } = await import('../../packages/theme/src/index.ts');
	await mkdir(join(dist, TYPEFACES), { recursive: true });
	for (const x of FONTS.flatMap((f) => [f.licence, ...f.faces])) await copyFile(join(root, 'packages/theme/fonts', x.file), join(dist, TYPEFACES, x.file));
}

// The design lab (issue #44, design pass): the design-system alternatives as one sheet, each scoped to
// `<html data-alt>`, and the font candidates. Neither is in the app's bundle, and a page without `?alt=` is
// drawn as before. The fonts are fetched, not checked in (`node fonts/fetch.mjs`); without them the pages
// fall back to the system's.
const LAB = [];
if (!app) {
	const altDir = join(here, 'src/styles/alts');
	const alts = existsSync(altDir) ? (await readdir(altDir)).filter((f) => f.endsWith('.css')).sort() : [];
	if (alts.length) {
		await writeFile(join(dist, 'alts.css'), (await Promise.all(alts.map((f) => readFile(join(altDir, f), 'utf8')))).join('\n'));
		LAB.push('alts.css');
	}
	const fontDir = join(here, 'fonts/files');
	if (existsSync(join(fontDir, 'fonts.css'))) {
		await mkdir(join(dist, 'fonts'), { recursive: true });
		for (const f of await readdir(fontDir)) await copyFile(join(fontDir, f), join(dist, 'fonts', f));
		LAB.unshift('fonts/fonts.css');
	}
}

// The theme is set before the first paint, from the query string or the last pick. `?embed=1` is the page
// inside the phone app: no gallery chrome, and the app draws the frame around it (ui.css, html[data-embed]).
// The font settings' attributes take only a choice that is not the default (packages/theme/src/fonts.ts).
const { FONT_ATTRS, FONT_CHOICES, FONT_DEFAULTS } = await import('../../packages/theme/src/index.ts');
const FONT_PICKS = Object.fromEntries(Object.entries(FONT_ATTRS).map(([role, a]) => [a.attr, FONT_CHOICES[role].map((c) => c.id).filter((id) => id !== FONT_DEFAULTS[role])]));
const THEME =
	"<script>try{var d=document.documentElement,q=new URLSearchParams(location.search),g=function(k){return q.get(k)||localStorage.getItem('gj.'+k)};if(q.get('embed'))d.dataset.embed='1';" +
	// `theme` is a theme's id; `natt` and `dag`, its two old values, are the default theme's modes. The gallery
	// keeps them as its day and night switch and names the theme in `skin`.
	"var t=g('theme'),m=q.get('mode'),s=g('skin');if(t==='natt'||t==='dag'){m=m||(t==='dag'?'light':'dark');t=s||'default'}d.dataset.theme=t||s||'default';d.dataset.mode=m==='light'?'light':'dark';" +
	// The fonts are named by their pref names (`fontUi`, `fontRead`, `fontMono`): the lab's `ui`, `mono` and `prose` are its own.
	`if(g('oled')==='1')d.dataset.oled='1';var x=${JSON.stringify({ dens: ['compact', 'airy'], shape: ['square', 'round'], read: ['s', 'm', 'l'], fx: ['0'], display: ['ink'], zen: ['on'], ...FONT_PICKS })};for(var k in x){var v=g(k);if(x[k].indexOf(v)>=0)d.dataset[k]=v}` +
	// The lab's alternatives (not in the app).
	(app ? '' : "var a=g('alt');if(a&&a!=='none')d.dataset.alt=a;var l=g('dial');if(a==='d'&&l&&l!=='default')d.dataset.dial=l;") +
	'}catch(e){}</script>' +
	(hostTheme ? `<script>window.__gjHostTheme=${JSON.stringify(hostTheme).replace(/</g, '\\u003c')}</script>` : '');
const head = (title, sheets) =>
	`<!doctype html>
<html lang="en" data-theme="default" data-mode="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>${title} · gjetr</title>
${THEME}
${[...sheets.flatMap((s) => (s === 'tokens.css' ? [s, 'themes.css'] : [s])), 'axes.css', ...LAB].map((s) => `<link rel="stylesheet" href="${s}">`).join('\n')}
</head>`;

// `panel`: the page is one screen (a panel over the middle); the others are spec pages that scroll.
// `lab`: options to choose between, not in the app's bundle.
const PAGES = [
	['index', 'Design round 2', false],
	['tokens', 'Tokens', false],
	['row', 'Agent row', false],
	['agents', 'Agents', true],
	['workspace', 'Workspace', true],
	['topbar', 'Top bar', false],
	['terminal', 'Terminal chrome', false],
	['notifications', 'Notifications', false],
	['settings', 'Settings', false],
	['usage', 'Usage', false],
	['usage-lab', 'Usage lab', false, true],
	['designs', 'Design system alternatives', false, true],
	['fonts', 'Font candidates', false, true],
];
for (const [page, title, panel, lab] of PAGES) {
	if (app && lab) continue;
	await writeFile(
		join(dist, `${page}.html`),
		`${head(title, ['tokens.css', 'ui.css'])}
<body class="gj-page" data-page="${page}"${panel ? ' data-fixed' : ''}>
<div id="gal"></div>
<main id="stage"${panel ? ' class="gj-stage"' : ''}></main>
<script src="ui.js"></script>
</body>
</html>
`,
	);
}

// Design round 3, the tablet (tablet.html): its own script and sheet, and not in the app's bundle.
if (!app) {
	await build({ ...common, entryPoints: ['src/gallery/tablet.js'], outfile: join(dist, 'tablet.js'), nodePaths: [join(root, 'node_modules')] });
	await copyFile(join(here, 'src/styles/tablet.css'), join(dist, 'tablet.css'));
	await writeFile(
		join(dist, 'tablet.html'),
		`${head('Tablet', ['tokens.css', 'ui.css', 'tablet.css'])}
<body>
<main id="stage"></main>
<script src="tablet.js"></script>
</body>
</html>
`,
	);
}

/**
 * `gjetr:icons`, the icons the stand-in's `setIcon` can draw: only the Lucide icons whose names appear as string
 * literals in the plugin's source or ours, not the whole set (1,700 icons, half the bundle before). An id built
 * at runtime that is not a literal anywhere would be missing; `setIcon` marks such an element
 * (`data-missing-icon`), and `live.mjs` fails on one.
 */
async function iconModule() {
	const { icons } = await import('lucide');
	const kebab = (n) => n.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])([0-9])/g, '$1-$2').toLowerCase();
	const byId = new Map(Object.keys(icons).map((n) => [kebab(n), n]));
	const sources = async (dir) => {
		const out = [];
		for (const e of await readdir(dir, { withFileTypes: true })) {
			if (e.isDirectory()) out.push(...(await sources(join(dir, e.name))));
			else if (e.name.endsWith('.ts')) out.push(join(dir, e.name));
		}
		return out;
	};
	const used = new Map();
	for (const f of [...(await sources(join(plugin, 'src'))), ...(await sources(join(here, 'src/native')))]) {
		for (const m of (await readFile(f, 'utf8')).matchAll(/['"`]([a-z0-9]+(?:-[a-z0-9]+)*)['"`]/g)) if (byId.has(m[1])) used.set(m[1], byId.get(m[1]));
	}
	const sorted = [...used].sort(([a], [b]) => a.localeCompare(b));
	return `import { ${[...new Set(sorted.map(([, n]) => n))].join(', ')} } from 'lucide';\nexport const icons = {\n${sorted.map(([id, n]) => `\t'${id}': ${n},`).join('\n')}\n};\n`;
}
const icons = {
	name: 'gjetr-icons',
	setup(b) {
		b.onResolve({ filter: /^gjetr:icons$/ }, () => ({ path: 'gjetr:icons', namespace: 'gjetr-icons' }));
		b.onLoad({ filter: /.*/, namespace: 'gjetr-icons' }, async () => ({ contents: await iconModule(), loader: 'js', resolveDir: here }));
	},
};

if (hasPlugin) {
	const result = await build({
		...common,
		entryPoints: ['src/native/main.ts'],
		outfile: join(dist, 'app.js'),
		metafile: true,
		plugins: [icons],
		// The plugin loads Node and Electron on demand, behind `Platform.isDesktop` (its `nodeOnDemand.ts`). Left
		// external as in its own build: on a phone those `require`s are never reached.
		external: ['electron', 'node:*', ...builtinModules],
		alias: { obsidian: join(here, 'src/native/obsidian-shim.ts'), '@plugin': join(plugin, 'src') },
		// The plugin's files resolve their packages from the plugin's node_modules when it has them (a local
		// checkout), else from this repo's, which the submodule sits under; ours from this repo's.
		nodePaths: [join(root, 'node_modules')],
	});
	await copyFile(join(plugin, 'styles.css'), join(dist, 'plugin.css'));
	// The image viewer's own sheet (PhotoSwipe, MIT; ADR-0018).
	await copyFile(join(root, 'node_modules/photoswipe/dist/photoswipe.css'), join(dist, 'photoswipe.css'));
	// Sheet order: our tokens, Obsidian's names for them, base elements, the plugin's own sheet, then the shell.
	await writeFile(
		join(dist, 'native.html'),
		`${head('Native view', ['tokens.css', 'obsidian-vars.css', 'native-base.css', 'plugin.css', 'photoswipe.css', 'ui.css'])}
<body class="theme-dark is-mobile is-phone" data-page="native">
<div id="gal"></div>
<div id="topbar"></div>
<div id="session" class="view-content"></div>
<main id="stage" hidden></main>
<script src="ui.js"></script>
<script src="app.js"></script>
</body>
</html>
`,
	);
	const inputs = Object.entries(result.metafile.inputs);
	// The page reads what the host already checked. A schema here means that an import took a package's whole index.
	const zod = inputs.filter(([p]) => p.includes('node_modules/zod/'));
	if (zod.length) throw new Error(`app.js has zod in it (${zod.length} files): import the one module needed, not the index that brings the schemas`);
	const kb = (test) => (inputs.filter(([p]) => test(p)).reduce((sum, [, v]) => sum + v.bytes, 0) / 1024).toFixed(0);
	const fromPlugin = (p) => resolve(here, p).startsWith(join(plugin, 'src') + sep);
	console.log(`native.html: plugin source ${kb(fromPlugin)} KB from ${inputs.filter(([p]) => fromPlugin(p)).length} files, stand-in ${kb((p) => p.startsWith('src/'))} KB`);
} else {
	console.warn(`native.html left out: no plugin at ${plugin} (git submodule update --init vendor/obsidian-herdr, or set GJETR_PLUGIN)`);
}
console.log(`built ${dist}`);
