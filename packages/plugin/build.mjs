// The Gjetr plugin's shared packages (vendor/obsidian-herdr/src/packages: the turn model and reducers, the
// transcript sources, the hc client, the prompt queue, the session model), built for this repo's Node code.
//
// Node runs our own TypeScript as it is, but not the plugin's: its imports carry no file extension and it uses
// syntax Node does not strip. So the entries are bundled here, in ONE esbuild run with shared chunks, because
// the modules behind them hold state every entry must share (where Node's built-ins come from, the timers).
// The declarations are emitted beside the bundle; the plugin's own repo is where its sources are checked.
//
// dist/ is not committed. It is built after `npm install`, before the tests and the typecheck, and by the
// host when it starts and the pinned commit is not the one dist/ was built from.
//
//   node packages/plugin/build.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const plugin = join(root, 'vendor/obsidian-herdr');
const entries = join(plugin, 'src/packages');
const dist = join(here, 'dist');
const stampFile = join(dist, '.stamp');

/**
 * Modules of the plugin the host needs that no package entry of its own exports yet, built as entries of
 * their own in the same run: the Codex App Server wire parsers (what turns a raw message into what the
 * thread reducer folds) and Codex's vocabulary (its tool kinds). Both are free of Obsidian and Node; the
 * build fails if one stops being so. They belong in the plugin's `src/packages/turns.ts`; until they are
 * exported there, these two names stand in.
 */
const EXTRA = { 'codex-wire': 'codex/wire.ts', 'codex-vocabulary': 'agents/codex/vocabulary.ts' };

/** What dist/ is built from: the plugin's commit, and this build's own version. */
function stamp() {
	let commit = 'unknown';
	try {
		commit = execFileSync('git', ['-C', plugin, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		// Not a git checkout (a source archive): build every time.
		return null;
	}
	return `${commit} build-2`;
}

export function pluginIsBuilt() {
	const want = stamp();
	return want !== null && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === want;
}

/** Builds dist/ unless it is already built from the pinned commit. Returns whether it built. */
export async function buildPlugin({ force = false } = {}) {
	if (!existsSync(entries)) {
		throw new Error(`The Gjetr plugin's packages are missing at ${entries}.\n  Check out the submodule: git submodule update --init vendor/obsidian-herdr`);
	}
	if (!force && pluginIsBuilt()) return false;
	const esbuild = await import('esbuild').catch(() => {
		throw new Error('esbuild is missing: run `npm install` in the repo root.');
	});
	rmSync(dist, { recursive: true, force: true });
	await esbuild.build({
		absWorkingDir: plugin,
		entryPoints: {
			...Object.fromEntries(readdirSync(entries).filter((f) => f.endsWith('.ts')).map((f) => [f.replace(/\.ts$/, ''), join(entries, f)])),
			...Object.fromEntries(Object.entries(EXTRA).map(([name, file]) => [name, join(plugin, 'src', file)])),
		},
		outdir: dist,
		bundle: true,
		splitting: true,
		format: 'esm',
		platform: 'node',
		target: 'node24',
		chunkNames: 'chunks/[name]-[hash]',
		sourcemap: 'linked',
		logLevel: 'warning',
	});
	// Declarations only: the errors tsc reports are in the plugin's own files (typed against Obsidian's DOM
	// additions), which its repo checks. A missing entry declaration is what counts here.
	try {
		execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', join(here, 'tsconfig.types.json')], { stdio: 'ignore' });
	} catch {
		// Reported diagnostics; the declarations are emitted all the same.
	}
	for (const f of readdirSync(entries).filter((n) => n.endsWith('.ts'))) {
		const d = join(dist, 'types/packages', f.replace(/\.ts$/, '.d.ts'));
		if (!existsSync(d)) throw new Error(`no declarations were emitted for ${f} (${d})`);
	}
	for (const file of Object.values(EXTRA)) {
		const d = join(dist, 'types', file.replace(/\.ts$/, '.d.ts'));
		if (!existsSync(d)) throw new Error(`no declarations were emitted for ${file} (${d})`);
	}
	// The declarations import each other without file extensions, which TypeScript follows under NodeNext
	// only in a CommonJS scope. It concerns how they are read, not what they describe.
	writeFileSync(join(dist, 'types/package.json'), '{ "type": "commonjs" }\n');
	const s = stamp();
	if (s !== null) writeFileSync(stampFile, s);
	return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	if (process.argv.includes('--if-present') && !existsSync(entries)) {
		console.warn('packages/plugin: not built, the plugin submodule is not checked out (git submodule update --init vendor/obsidian-herdr)');
		process.exit(0);
	}
	const built = await buildPlugin({ force: process.argv.includes('--force') });
	console.log(built ? 'built packages/plugin/dist' : 'packages/plugin/dist is up to date');
}
