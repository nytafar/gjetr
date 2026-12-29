// A real host of its own for a check, apart from everything on this machine: its own hc core with stand-ins for
// agents (stand-in.mjs), its own folders and port.
//
// The host looks further than its folders: for usage it goes through every running agent's process to that agent's
// login, and hc knows the machines. A temporary HOME hides neither, so the whole check (this script, the host, hc,
// Chromium) runs in a sandbox of bubblewrap: the system's programs and this checkout to read, and nothing else of
// the disk; no process, socket or network but its own. It ends with the check, and all it started or wrote with it.
//
// `--fake` needs none of that: `gjetr serve --fake` starts no hc, no Codex and reads no login. It gets temporary
// folders only, so it runs without hc and bubblewrap.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { say } from './stand-in.mjs';

const root = resolve(import.meta.dirname, '../../..');
const cli = join(root, 'apps/host/bin/gjetr.mjs');
const standIn = join(import.meta.dirname, 'stand-in.mjs');
/** The whole check, from the host's start; the sandbox is ended a little later, should this not have. */
const LIMIT_MS = 50_000;

const where = (tool) => {
	const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
	return r.status === 0 ? realpathSync(r.stdout.trim()) : null;
};

/** Runs this script again in the sandbox and exits as it did; returns only when inside it. */
export async function enterSandbox() {
	if (process.env.GJETR_SANDBOX) {
		// The proof that it holds, before anything starts.
		if (networkInterfaces().lo?.length !== Object.values(networkInterfaces()).flat().length) throw new Error('the sandbox has a network');
		if (readdirSync(process.env.HOME).length) throw new Error('the sandbox has a home with something in it');
		const others = readdirSync('/proc').filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid && Number(p) !== 1);
		if (others.length) throw new Error(`the sandbox sees processes that are not its own: ${others.join(', ')}`);
		return;
	}
	const missing = ['bwrap', 'hc'].filter((tool) => !where(tool));
	if (missing.length) {
		console.error(`host-live needs ${missing.join(' and ')} (bwrap is bubblewrap). --fake runs without them.`);
		process.exit(1);
	}
	// The host builds the plugin's packages when they are old, and cannot from in there.
	await (await import('../../../packages/plugin/build.mjs')).buildPlugin();
	const read = (path, at = path) => ['--ro-bind-try', path, at];
	const tools = ['hc', 'bun'].map((name) => [name, where(name)]).filter(([, path]) => path);
	const r = spawnSync(
		'bwrap',
		[
			'--unshare-all', '--die-with-parent', '--new-session', '--hostname', 'demo', '--clearenv',
			...['/usr', '/etc', '/opt', '/bin', '/sbin', '/lib', '/lib64'].flatMap((p) => read(p)),
			'--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/home/user', '--perms', '0700', '--dir', '/run/user',
			...read(root), ...read(resolve(root, execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim())),
			...[['node', process.execPath], ...tools].flatMap(([name, path]) => read(path, `/tools/${name}`)),
			...Object.entries({
				GJETR_SANDBOX: '1', HOME: '/home/user', PATH: '/tools:/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user', LANG: 'C.UTF-8',
				...Object.fromEntries(['CHROMIUM', 'GJETR_RUNTIME'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
			}).flatMap(([k, v]) => ['--setenv', k, v]),
			'node', ...process.argv.slice(1),
		],
		{ stdio: 'inherit', timeout: LIMIT_MS + 8000, killSignal: 'SIGKILL' },
	);
	if (r.error) console.error(r.error.code === 'ETIMEDOUT' ? 'host-live: not done in time' : r.error.message);
	process.exit(r.status ?? 1);
}

const freePort = () => new Promise((r) => {
	const s = createServer().listen(0, '127.0.0.1', () => {
		const { port } = s.address();
		s.close(() => r(port));
	});
});

/**
 * Starts the host and pairs a phone with it. `endpoint` is the phone's; `log()` what the host has said. The real
 * one (in the sandbox only) also has `agents`: a stand-in for Claude Code per name, on its own hc core, each with
 * a transcript of that many turns; `skills`: the ones Claude has there, name → description; and `codexAsked()`: the methods its Codex stand-in was called with.
 */
export async function startHost({ fake = false, agents = {}, skills = {} } = {}) {
	if (!process.env.GJETR_SANDBOX && (!fake || Object.keys(agents).length)) throw new Error('a real host and an hc core start only in the sandbox');
	const dir = mkdtempSync(join(tmpdir(), 'gjetr-host-live-'));
	let host = null;
	let log = '';
	// However this script ends, the host and its folders go with it.
	process.once('exit', () => {
		host?.kill('SIGKILL');
		rmSync(dir, { recursive: true, force: true });
	});
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(1));
	setTimeout(() => {
		console.error(`not done after ${LIMIT_MS / 1000} s; the host's log:\n${log}`);
		process.exit(1);
	}, LIMIT_MS).unref();
	const at = (name) => join(dir, name);
	const env = {
		PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: at('home'), HC_SESSION: 'gjetr-host-live',
		XDG_RUNTIME_DIR: at('xdg'), XDG_CACHE_HOME: at('cache'), XDG_CONFIG_HOME: at('home/.config'), XDG_STATE_HOME: at('home/.local/state'),
		GJETR_CONFIG_DIR: at('config'), GJETR_STATE_DIR: at('state'), GJETR_RUNTIME_DIR: at('run'), GJETR_CACHE_DIR: at('cache/gjetr'),
		...(process.env.GJETR_RUNTIME ? { GJETR_RUNTIME: process.env.GJETR_RUNTIME } : {}),
	};
	for (const name of ['home', 'xdg', 'config', 'project']) mkdirSync(at(name), { recursive: true, mode: 0o700 });
	for (const [name, description] of Object.entries(skills)) {
		mkdirSync(at(`home/.claude/skills/${name}`), { recursive: true });
		writeFileSync(at(`home/.claude/skills/${name}/SKILL.md`), `---\ndescription: ${description}\n---\n`);
	}
	const port = await freePort();
	writeFileSync(at('config/config.json'), JSON.stringify({
		listen: { hosts: ['127.0.0.1'], port },
		// The host starts a Codex app-server whatever it is asked for: this one has no account and no model behind it.
		codex: { bin: process.execPath, args: [standIn, 'codex', at('codex.log')] },
		live: { cos: 'mediated', sessions: 'mediated' },
	}));
	const run = (cmd, ...args) => execFileSync(cmd, args, { env, cwd: at('project'), encoding: 'utf8', timeout: 20_000 });

	const terminals = {};
	for (const [name, turns] of Object.entries(agents)) {
		const transcript = at(`${name}.jsonl`);
		for (let n = 1; n <= turns; n++) {
			say(transcript, 'user', `Question ${n} to ${name}`);
			say(transcript, 'assistant', `Answer ${n} from ${name}.`);
		}
		const { address } = JSON.parse(run('hc', 'run', '--json', '--bg', '--no-notify', '--name', name, 'node', standIn, 'claude', transcript));
		terminals[name] = { address, transcript, screen: () => run('hc', 'read', address) };
	}
	const { endpoint } = JSON.parse(run(cli, 'pair', '--name', 'host-live', '--kind', 'phone', '--host', '127.0.0.1', '--json'));

	host = spawn(cli, ['serve', '--host', '127.0.0.1', '--port', String(port), ...(fake ? ['--fake'] : [])], { env, cwd: at('project'), stdio: ['ignore', 'pipe', 'pipe'] });
	const ended = new Promise((r) => host.once('close', r));
	const stop = async () => {
		host.kill('SIGTERM');
		const late = setTimeout(() => host.kill('SIGKILL'), 5000);
		await ended;
		clearTimeout(late);
		if (!fake) run('hc', 'server', 'stop');
	};
	host.stderr.on('data', (d) => (log += d));
	const up = await new Promise((r) => {
		host.stdout.on('data', (d) => (log += d) && log.includes(`endpoint ws://127.0.0.1:${port}/`) && r(true));
		host.once('error', (e) => r((log += e.message) && false));
		void ended.then(() => r(false));
	});
	if (!up) {
		await stop();
		throw new Error(`the host did not start:\n${log}`);
	}
	return {
		endpoint, terminals, stop,
		log: () => log,
		settings: () => JSON.parse(readFileSync(at('state/host-settings.json'), 'utf8')),
		codexAsked: () => readFileSync(at('codex.log'), 'utf8').trim().split('\n'),
	};
}
