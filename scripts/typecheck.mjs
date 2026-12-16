// Typechecks every package with its own tsconfig (core packages compile without Node/DOM types).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
// The plugin's packages (packages/plugin): their declarations must exist before anything that imports them is checked.
const { buildPlugin } = await import('../packages/plugin/build.mjs');
if (existsSync(join(root, 'vendor/obsidian-herdr/src/packages'))) await buildPlugin();
const tsc = join(root, 'node_modules/.bin/tsc');
let failed = false;
for (const group of ['packages', 'apps']) {
	const base = join(root, group);
	if (!existsSync(base)) continue;
	for (const name of readdirSync(base)) {
		for (const cfg of ['tsconfig.json', 'tsconfig.test.json', 'tsconfig.browser.json']) {
			const p = join(base, name, cfg);
			if (!existsSync(p)) continue;
			try {
				execFileSync(tsc, ['-p', p], { stdio: 'inherit' });
				console.log(`ok  ${group}/${name}/${cfg}`);
			} catch {
				failed = true;
				console.error(`FAIL ${group}/${name}/${cfg}`);
			}
		}
	}
}

// apps/ui's native view: our files against the plugin's (vendor/obsidian-herdr). The plugin's own files are
// typed against Obsidian's DOM additions and its own dependencies, which it checks in its own repo; here only
// what is ours counts, and an `obsidian` name the plugin imports that apps/ui/types/obsidian.d.ts lacks.
const ui = join(root, 'apps/ui/tsconfig.ui.json');
if (!existsSync(join(root, 'vendor/obsidian-herdr/src/native/surface.ts'))) {
	console.log('skip apps/ui/tsconfig.ui.json (no plugin: git submodule update --init vendor/obsidian-herdr)');
} else {
	let out = '';
	try {
		execFileSync(tsc, ['-p', ui], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) {
		out = String(e.stdout ?? '') + String(e.stderr ?? '');
	}
	// One diagnostic is its first line and the indented lines under it.
	const blocks = out.split(/\n(?=\S)/).filter((b) => b.trim());
	const ours = blocks.filter((b) => !/^(\.\.\/\.\.\/)?vendor\//.test(b) || /Module '"obsidian"' has no exported member|Cannot find module 'obsidian'/.test(b));
	if (ours.length) {
		failed = true;
		console.error(ours.join('\n'));
		console.error('FAIL apps/ui/tsconfig.ui.json');
	} else console.log(`ok  apps/ui/tsconfig.ui.json (${blocks.length} diagnostics in the plugin's own files left to its repo)`);
}
process.exit(failed ? 1 : 0);
