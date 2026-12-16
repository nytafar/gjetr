// Bundles the reducer-compare script with esbuild (the plugin's source has extensionless imports and
// parameter properties, which plain `node file.ts` cannot load) and runs it.
//   node scripts/reducer-compare/run.mjs server <transcript.jsonl>... (server-run.ts)
// `compare` and `explain` set the plugin's reducers beside gjetr-live's own; those are removed (issue
// #30), so there is nothing left to compare. What they found is the finding `reducer-comparison`.
// GJETR_ROOT: the gjetr-live checkout (default: two folders up).
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.env.GJETR_ROOT ?? join(here, '../..'));
const { build } = await import(createRequire(join(root, 'package.json')).resolve('esbuild'));
const [which = 'server', ...rest] = process.argv.slice(2);
if (which !== 'server') {
	console.error(`reducer-compare ${which}: gone. gjetr-live's own transcript reducers are removed (issue #30); the host reads with the plugin's. Their differences as they stood are in the finding reducer-comparison. \`server\` still runs: the plugin's parser opened tail first, as the host opens it.`);
	process.exit(1);
}
const entry = join(here, 'server-run.ts');
const out = join(mkdtempSync(join(tmpdir(), 'reducer-compare-')), 'bundle.mjs');
await build({
	entryPoints: [entry],
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	outfile: out,
	logLevel: 'warning',
	nodePaths: [join(root, 'node_modules')],
	define: { ROOT: JSON.stringify(root) },
	alias: {
		'@repo': root,
		'@plugin': join(root, 'vendor/obsidian-herdr/src'),
		'@plugin-tests': join(root, 'vendor/obsidian-herdr/tests'),
		'@gjetr-live/conversation': join(root, 'packages/conversation/src/index.ts'),
		obsidian: join(root, 'apps/ui/src/native/obsidian-shim.ts'),
	},
	banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const r = spawnSync(process.execPath, ['--max-old-space-size=8192', '--expose-gc', out, ...rest], { stdio: 'inherit' });
process.exit(r.status ?? 1);
