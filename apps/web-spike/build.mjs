// One command: bundles the plugin's native view with the `obsidian` shim into dist/ (app.js, plugin.css,
// base.css, index.html). The plugin is read from GJETR_PLUGIN (default ~/code/nytafar/obsidian-herdr) and
// is not changed.
import { build } from 'esbuild';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { builtinModules } from 'node:module';

const here = new URL('.', import.meta.url).pathname;
const plugin = process.env.GJETR_PLUGIN ?? join(homedir(), 'code/nytafar/obsidian-herdr');
const dist = join(here, 'dist');
await mkdir(dist, { recursive: true });

const result = await build({
	absWorkingDir: here,
	entryPoints: ['src/main.ts'],
	outfile: 'dist/app.js',
	bundle: true,
	format: 'iife',
	platform: 'browser',
	target: 'es2022',
	sourcemap: 'linked',
	minify: process.argv.includes('--minify'),
	metafile: true,
	logLevel: 'warning',
	// The plugin loads Node and Electron on demand, behind `Platform.isDesktop` (its `nodeOnDemand.ts`). Left
	// external as in its own build: on a phone those `require`s are never reached.
	external: ['electron', 'node:*', ...builtinModules],
	alias: {
		obsidian: join(here, 'src/obsidian-shim.ts'),
		'@plugin': join(plugin, 'src'),
	},
	// The plugin's files resolve their own packages from the plugin's node_modules; ours from this repo's.
	nodePaths: [join(here, '../../node_modules')],
});

await copyFile(join(plugin, 'styles.css'), join(dist, 'plugin.css'));
await copyFile(join(here, 'src/base.css'), join(dist, 'base.css'));
await writeFile(
	join(dist, 'index.html'),
	`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>Gjetr: Økt outside Obsidian (spike)</title>
<link rel="stylesheet" href="base.css">
<link rel="stylesheet" href="plugin.css">
</head>
<body class="theme-dark is-mobile is-phone">
<div class="app-bar"><span class="app-bar-title">t7 · gjetr-live</span><span class="app-bar-sub">Økt</span></div>
<div id="session" class="view-content"></div>
<script src="app.js"></script>
</body>
</html>
`,
);

await writeFile(join(dist, 'meta.json'), JSON.stringify(result.metafile));
const inputs = Object.entries(result.metafile.inputs);
const from = (test) => inputs.filter(([p]) => test(p)).reduce((sum, [, v]) => sum + v.bytes, 0);
const out = await stat(join(dist, 'app.js'));
console.log(`app.js ${(out.size / 1024).toFixed(0)} KB` + (process.argv.includes('--minify') ? ' (minified)' : ''));
console.log(`  plugin source in:  ${(from((p) => p.includes('obsidian-herdr/src/')) / 1024).toFixed(0)} KB from ${inputs.filter(([p]) => p.includes('obsidian-herdr/src/')).length} files`);
console.log(`  plugin deps in:    ${(from((p) => p.includes('obsidian-herdr/node_modules/')) / 1024).toFixed(0)} KB`);
console.log(`  lucide + marked:   ${(from((p) => /node_modules\/(lucide|marked)\//.test(p) && !p.includes('obsidian-herdr')) / 1024).toFixed(0)} KB`);
console.log(`  shim + polyfill:   ${(from((p) => p.startsWith('src/')) / 1024).toFixed(0)} KB`);
