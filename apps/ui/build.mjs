// One command: builds the design gallery into dist/.
//   - the gallery's pages (index, tokens, row, agents, workspace, topbar, terminal): HTML + ui.js + the sheets
//   - native.html: the Gjetr plugin's native view, bundled with the `obsidian` stand-in (src/native). The
//     plugin is read from GJETR_PLUGIN (default ~/code/nytafar/obsidian-herdr) and is not changed. Without
//     the plugin on disk the rest still builds and native.html is left out.
//   node build.mjs [--minify]
import { build } from 'esbuild';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { builtinModules } from 'node:module';

const here = new URL('.', import.meta.url).pathname;
const plugin = process.env.GJETR_PLUGIN ?? join(homedir(), 'code/nytafar/obsidian-herdr');
const dist = join(here, 'dist');
const minify = process.argv.includes('--minify');
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const common = { absWorkingDir: here, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', sourcemap: 'linked', minify, logLevel: 'warning' };

await build({ ...common, entryPoints: ['src/gallery/main.js'], outfile: 'dist/ui.js', nodePaths: [join(here, '../../node_modules')] });
for (const sheet of ['tokens.css', 'ui.css', 'obsidian-vars.css', 'native-base.css']) await copyFile(join(here, 'src/styles', sheet), join(dist, sheet));

// The theme is set before the first paint, from the query string or the last pick.
const THEME = "<script>try{var t=new URLSearchParams(location.search).get('theme')||localStorage.getItem('gj.theme');if(t)document.documentElement.dataset.theme=t}catch(e){}</script>";
const head = (title, sheets) =>
	`<!doctype html>
<html lang="nb" data-theme="natt">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>${title} · gjetr-live</title>
${THEME}
${sheets.map((s) => `<link rel="stylesheet" href="${s}">`).join('\n')}
</head>`;

// `panel`: the page is one screen (a panel over the middle); the others are spec pages that scroll.
const PAGES = [
	['index', 'Designrunde 1', false],
	['tokens', 'Tokens', false],
	['row', 'Agentrad', false],
	['agents', 'Agenter', true],
	['workspace', 'Arbeidsområde', true],
	['topbar', 'Toppfelt', false],
	['terminal', 'Terminal', false],
];
for (const [page, title, panel] of PAGES) {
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

if (existsSync(join(plugin, 'src/native/surface.ts'))) {
	const result = await build({
		...common,
		entryPoints: ['src/native/main.ts'],
		outfile: 'dist/app.js',
		metafile: true,
		// The plugin loads Node and Electron on demand, behind `Platform.isDesktop` (its `nodeOnDemand.ts`). Left
		// external as in its own build: on a phone those `require`s are never reached.
		external: ['electron', 'node:*', ...builtinModules],
		alias: { obsidian: join(here, 'src/native/obsidian-shim.ts'), '@plugin': join(plugin, 'src') },
		// The plugin's files resolve their own packages from the plugin's node_modules; ours from this repo's.
		nodePaths: [join(here, '../../node_modules')],
	});
	await copyFile(join(plugin, 'styles.css'), join(dist, 'plugin.css'));
	// Sheet order: our tokens, Obsidian's names for them, base elements, the plugin's own sheet, then the shell.
	await writeFile(
		join(dist, 'native.html'),
		`${head('Native visning', ['tokens.css', 'obsidian-vars.css', 'native-base.css', 'plugin.css', 'ui.css'])}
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
	const kb = (test) => (inputs.filter(([p]) => test(p)).reduce((sum, [, v]) => sum + v.bytes, 0) / 1024).toFixed(0);
	console.log(`native.html: plugin source ${kb((p) => p.includes('obsidian-herdr/src/'))} KB from ${inputs.filter(([p]) => p.includes('obsidian-herdr/src/')).length} files, stand-in ${kb((p) => p.startsWith('src/'))} KB`);
} else {
	console.warn(`native.html left out: no plugin at ${plugin} (set GJETR_PLUGIN)`);
}
console.log(`built ${dist}`);
