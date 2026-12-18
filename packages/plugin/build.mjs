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
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const plugin = join(root, 'vendor/obsidian-herdr');
const entries = join(plugin, 'src/packages');
const dist = join(here, 'dist');
const stampFile = join(dist, '.stamp');

/** What dist/ is built from: the plugin's commit, and this build's own version. */
function stamp() {
	let commit = 'unknown';
	try {
		commit = execFileSync('git', ['-C', plugin, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		// Not a git checkout (a source archive): build every time.
		return null;
	}
	return `${commit} build-4`;
}

/**
 * The plugin commit this checkout pins (the submodule's entry in the index), or null where that cannot be
 * told (not a git checkout).
 */
function pinned() {
	try {
		const entry = execFileSync('git', ['-C', root, 'ls-files', '-s', 'vendor/obsidian-herdr'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
		return /^160000 ([0-9a-f]{40}) /.exec(entry)?.[1] ?? null;
	} catch {
		return null;
	}
}

/**
 * Refuses a submodule that is not at the pinned commit: a pull that moved the pin without
 * `git submodule update` would otherwise build an older plugin than this code imports from, and fail
 * somewhere less clear. GJETR_PLUGIN_ANY=1 builds from whatever is checked out (work on the plugin itself).
 */
function checkPin() {
	if (process.env.GJETR_PLUGIN_ANY === '1') return;
	const want = pinned();
	const have = stamp()?.split(' ')[0] ?? null;
	if (want === null || have === null || want === have) return;
	throw new Error(
		`The Gjetr plugin in vendor/obsidian-herdr is at ${have.slice(0, 7)}, and this checkout pins ${want.slice(0, 7)}.\n` +
			'  Run: git submodule update --init vendor/obsidian-herdr\n' +
			'  (GJETR_PLUGIN_ANY=1 builds from what is checked out.)',
	);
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
	checkPin();
	if (!force && pluginIsBuilt()) return false;
	const esbuild = await import('esbuild').catch(() => {
		throw new Error('esbuild is missing: run `npm install` in the repo root.');
	});
	// Built beside dist/ and put in its place only when the build is whole: a build that fails (no tsc, no node
	// for it) leaves the dist/ that worked.
	const out = `${dist}.tmp-${process.pid}`;
	rmSync(out, { recursive: true, force: true });
	try {
		await esbuild.build({
			absWorkingDir: plugin,
			entryPoints: readdirSync(entries).filter((f) => f.endsWith('.ts')).map((f) => join(entries, f)),
			outdir: out,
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
			execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', join(here, 'tsconfig.types.json'), '--outDir', join(out, 'types')], { stdio: 'ignore' });
		} catch {
			// Reported diagnostics; the declarations are emitted all the same.
		}
		for (const f of readdirSync(entries).filter((n) => n.endsWith('.ts'))) {
			const d = join(out, 'types/packages', f.replace(/\.ts$/, '.d.ts'));
			if (!existsSync(d)) throw new Error(`no declarations were emitted for ${f} (${d.replace(out, dist)})`);
		}
		// The declarations import each other without file extensions, which TypeScript follows under NodeNext
		// only in a CommonJS scope. It concerns how they are read, not what they describe.
		writeFileSync(join(out, 'types/package.json'), '{ "type": "commonjs" }\n');
		const s = stamp();
		if (s !== null) writeFileSync(join(out, '.stamp'), s);
		rmSync(dist, { recursive: true, force: true });
		try {
			renameSync(out, dist);
		} catch (e) {
			// Another start put its build there first.
			if (!pluginIsBuilt()) throw e;
		}
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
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
