// A standalone Node executable of the host: Node's single executable application (SEA) with the host bundled
// into one ES module and its run-time files as one asset (apps/host/src/assets.ts).
//
//   node scripts/build-node-sea.mjs        → build/gjetr-live-node (the Node running this, ~node's size)
//
// Needs Node >= 26 (`--build-sea`, `mainFormat: "module"`) and the plugin's dist (packages/plugin/build.mjs).
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildPlugin } from '../packages/plugin/build.mjs';
import { buildPack } from './pack-assets.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
const work = join(out, 'node-sea');
mkdirSync(work, { recursive: true });

await buildPlugin();
writeFileSync(join(out, 'assets.pack'), buildPack());
await build({
	entryPoints: [join(root, 'apps/host/bin/sea-main.ts')],
	outfile: join(work, 'main.mjs'),
	bundle: true,
	format: 'esm',
	platform: 'node',
	target: 'node26',
	// ws's optional native helpers: absent, and ws carries on without them.
	external: ['bufferutil', 'utf-8-validate'],
	// Bundled CommonJS (ws) calls require() for Node's built-ins; an ES module has none of its own.
	banner: { js: "import { createRequire as __gjetrRequire } from 'node:module'; const require = __gjetrRequire(import.meta.url);" },
	sourcemap: false,
	logLevel: 'warning',
});
const config = {
	main: join(work, 'main.mjs'),
	mainFormat: 'module',
	output: join(out, 'gjetr-live-node'),
	disableExperimentalSEAWarning: true,
	assets: { 'assets.pack': join(out, 'assets.pack') },
};
writeFileSync(join(work, 'sea-config.json'), JSON.stringify(config, null, 2));
execFileSync(process.execPath, ['--build-sea', join(work, 'sea-config.json')], { stdio: 'inherit', cwd: root });
const mb = (p) => (statSync(p).size / 1e6).toFixed(1);
console.log(`build/gjetr-live-node: ${mb(config.output)} MB (bundle ${mb(config.main)} MB, assets ${mb(config.assets['assets.pack'])} MB)`);
