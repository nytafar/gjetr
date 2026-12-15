import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAIN_JSON, CHAIN_SH, claudeConfigDir, claudeStatusline, localSettingsIo, runStatuslineCommand, STATUSLINE_DIR, STATUSLINE_FILE, statuslineScript, type SettingsIo } from '../src/session/statusline.ts';

function setup(settings?: string) {
	const root = mkdtempSync(join(tmpdir(), 'gjetr-statusline-'));
	const home = join(root, 'home');
	const configDir = join(home, '.claude');
	const spoolDir = join(root, 'state', 'gjetr-live', 'statusline');
	mkdirSync(configDir, { recursive: true });
	if (settings !== undefined) writeFileSync(join(configDir, 'settings.json'), settings);
	const env = { HOME: home } as NodeJS.ProcessEnv;
	const io = localSettingsIo(spoolDir, env);
	const ours = join(configDir, STATUSLINE_DIR);
	return {
		root, home, configDir, spoolDir, io,
		run: claudeStatusline(io),
		settings: () => JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as Record<string, unknown>,
		script: join(ours, STATUSLINE_FILE),
		chainJson: join(ours, CHAIN_JSON),
		chainSh: join(ours, CHAIN_SH),
	};
}

const USER_LINE = { type: 'command', command: 'printf "mine:%s" "$(cat | wc -c | tr -d " ")"', padding: 0 };

describe('claudeStatusline', () => {
	it('installs over no settings, then checks installed and removes cleanly', async () => {
		const t = setup();
		expect((await t.run('check')).state).toBe('missing');
		const r = await t.run('install');
		expect(r).toMatchObject({ state: 'installed', settingsPath: join(t.configDir, 'settings.json') });
		expect(r.chains).toBeUndefined();
		expect(t.settings().statusLine).toEqual({ type: 'command', command: `sh ${t.script}` });
		expect(readFileSync(t.script, 'utf8')).toContain(`spool=${t.spoolDir}`);
		expect((await t.run('check')).state).toBe('installed');
		expect((await t.run('remove')).state).toBe('missing');
		expect(t.settings()).toEqual({});
		expect(existsSync(t.script) || existsSync(t.chainJson) || existsSync(t.chainSh)).toBe(false);
	});

	it("moves the user's statusline to the sidecar, chains it, and puts it back on remove", async () => {
		const t = setup(JSON.stringify({ model: 'opus', statusLine: USER_LINE }, null, '\t'));
		const r = await t.run('install');
		expect(r).toMatchObject({ state: 'installed', chains: USER_LINE.command });
		expect(t.settings()).toEqual({ model: 'opus', statusLine: { type: 'command', command: `sh ${t.script}`, padding: 0 } });
		expect(readFileSync(join(t.configDir, 'settings.json'), 'utf8')).toContain('\n\t"model"');
		expect(JSON.parse(readFileSync(t.chainJson, 'utf8'))).toEqual(USER_LINE);
		expect(readFileSync(t.chainSh, 'utf8')).toBe(`${USER_LINE.command}\n`);
		expect(await t.run('check')).toMatchObject({ state: 'installed', chains: USER_LINE.command });
		await t.run('remove');
		expect(t.settings()).toEqual({ model: 'opus', statusLine: USER_LINE });
	});

	it('a second install, and one over an outdated script, keeps the sidecar (the script never chains itself)', async () => {
		const t = setup(JSON.stringify({ statusLine: USER_LINE }));
		await t.run('install');
		expect((await t.run('install')).state).toBe('installed');
		writeFileSync(t.script, readFileSync(t.script, 'utf8').replace('cksum', 'cksum ')); // a stale copy
		expect((await t.run('check')).state).toBe('outdated');
		expect((await t.run('install')).state).toBe('installed');
		expect(JSON.parse(readFileSync(t.chainJson, 'utf8'))).toEqual(USER_LINE);
		expect(readFileSync(t.chainSh, 'utf8')).not.toContain(STATUSLINE_FILE);
	});

	it('after an outside edit replaced our entry: check says missing, remove leaves their line and our sidecar alone', async () => {
		const t = setup(JSON.stringify({ statusLine: USER_LINE }));
		await t.run('install');
		const theirs = { type: 'command', command: 'echo new' };
		writeFileSync(join(t.configDir, 'settings.json'), JSON.stringify({ statusLine: theirs }));
		expect((await t.run('check')).state).toBe('missing');
		expect((await t.run('remove')).state).toBe('missing');
		expect(t.settings()).toEqual({ statusLine: theirs });
		expect(existsSync(t.chainJson)).toBe(true);
	});

	it('refuses settings it cannot read cleanly, and changes nothing', async () => {
		for (const [text, why] of [
			['{ not json', /not valid JSON/],
			['[1, 2]', /not an object/],
			['{"statusLine": "echo hi"}', /"statusLine" is not an object/],
			['{"n": 12345678901234567890}', /cannot be written back/],
		] as const) {
			const t = setup(text);
			const r = await t.run('install');
			expect(r.state).toBe('refused');
			expect(r.why).toMatch(why);
			expect(readFileSync(join(t.configDir, 'settings.json'), 'utf8')).toBe(text);
			expect(existsSync(t.script)).toBe(false);
		}
	});

	it('refuses when settings.json changes between the read and the write', async () => {
		const t = setup('{}');
		let reads = 0;
		const io: SettingsIo = {
			...t.io,
			async read(path) {
				const text = await t.io.read(path);
				if (path.endsWith('settings.json') && ++reads === 1) writeFileSync(path, '{"x": 1}');
				return text;
			},
		};
		const r = await claudeStatusline(io)('install');
		expect(r).toMatchObject({ state: 'refused', why: expect.stringMatching(/changed/) });
		expect(t.settings()).toEqual({ x: 1 });
		expect(existsSync(t.script)).toBe(false);
	});

	it("from a cswap profile whose settings.json links to ~/.claude's: one install beside the real file, the same from either dir", async () => {
		const t = setup(JSON.stringify({ model: 'opus', statusLine: USER_LINE }));
		const shared = join(t.configDir, 'settings.json');
		execFileSync('chmod', ['600', shared]);
		const profile = join(t.root, 'profile');
		mkdirSync(profile);
		symlinkSync(shared, join(profile, 'settings.json'));
		const fromProfile = claudeStatusline(localSettingsIo(t.spoolDir, { HOME: t.home, CLAUDE_CONFIG_DIR: profile }));
		const r = await fromProfile('install');
		expect(r).toMatchObject({ state: 'installed', chains: USER_LINE.command, settingsPath: shared, scriptPath: t.script });
		expect(lstatSync(join(profile, 'settings.json')).isSymbolicLink()).toBe(true);
		expect(statSync(shared).mode & 0o777).toBe(0o600);
		expect(existsSync(join(profile, STATUSLINE_DIR))).toBe(false);
		expect((await t.run('check')).state).toBe('installed');
		expect((await fromProfile('check')).state).toBe('installed');
		expect((await fromProfile('remove')).state).toBe('missing');
		expect(t.settings()).toEqual({ model: 'opus', statusLine: USER_LINE });
		await fromProfile('install');
		expect((await t.run('remove')).state).toBe('missing');
		expect(t.settings()).toEqual({ model: 'opus', statusLine: USER_LINE });
	});

	it('the CLI: exit 0 when done, 1 when refused, 2 for a wrong action', async () => {
		const t = setup();
		const lines: string[] = [];
		const print = (l: string) => lines.push(l);
		expect(await runStatuslineCommand(['install'], { io: t.io, print })).toBe(0);
		expect(lines[0]).toBe('statusline: installed');
		expect(await runStatuslineCommand(['check', '--json'], { io: t.io, print })).toBe(0);
		expect(JSON.parse(lines.at(-1)!)).toMatchObject({ state: 'installed' });
		expect(await runStatuslineCommand(['frob'], { io: t.io, print })).toBe(2);
		writeFileSync(join(t.configDir, 'settings.json'), '{ broken');
		expect(await runStatuslineCommand(['remove'], { io: t.io, print })).toBe(1);
		expect(lines.at(-1)).toMatch(/^why: +settings.json is not valid JSON/);
	});

	it('answers unavailable when the config dir cannot be found', async () => {
		const io: SettingsIo = { dirs: async () => { throw new Error('no home'); }, read: async () => null, write: async () => {}, remove: async () => {} };
		expect(await claudeStatusline(io)('check')).toEqual({ state: 'unavailable', why: 'no home' });
	});

	it('claudeConfigDir: CLAUDE_CONFIG_DIR (with ~), else ~/.claude', () => {
		expect(claudeConfigDir({ HOME: '/h' })).toBe('/h/.claude');
		expect(claudeConfigDir({ HOME: '/h', CLAUDE_CONFIG_DIR: '~/p/' })).toBe('/h/p');
		expect(claudeConfigDir({ HOME: '/h', CLAUDE_CONFIG_DIR: '/x/y' })).toBe('/x/y');
	});
});

const shells = ['sh', 'dash', 'bash'].filter((s) => spawnSync('sh', ['-c', `command -v ${s}`]).status === 0);

describe.each(shells)('the forwarder script under %s', (shell) => {
	const INPUT = JSON.stringify({ model: { id: 'x' }, rate_limits: { five_hour: { used_percentage: 12.5, resets_at: 1797379048 } } });

	function run(t: ReturnType<typeof setup>, env: Record<string, string>, input = INPUT) {
		const script = statuslineScript(t.spoolDir, t.chainSh);
		const file = join(t.root, 'fwd.sh');
		writeFileSync(file, script);
		return spawnSync(shell, [file], { input, env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });
	}

	it('spools `<dir>\\n<epoch>\\n<stdin>` under a checksum of the dir, and prints nothing without a chain', () => {
		const t = setup();
		const before = Math.floor(Date.now() / 1000);
		const r = run(t, { HOME: t.home });
		expect(r.status).toBe(0);
		expect(r.stdout).toBe('');
		const files = readdirSync(t.spoolDir);
		const sum = execFileSync('sh', ['-c', 'printf %s "$1" | cksum | cut -d " " -f 1', 'sh', join(t.home, '.claude')], { encoding: 'utf8' }).trim();
		expect(files).toEqual([sum]);
		const [dir, epoch, ...rest] = readFileSync(join(t.spoolDir, sum), 'utf8').split('\n');
		expect(dir).toBe(join(t.home, '.claude'));
		expect(Number(epoch)).toBeGreaterThanOrEqual(before);
		expect(rest.join('\n').trim()).toBe(INPUT);
		expect(statSync(join(t.spoolDir, sum)).mode & 0o077).toBe(0);
	});

	it('uses CLAUDE_CONFIG_DIR, runs the chained command with the same input and prints its output unchanged', () => {
		const t = setup();
		mkdirSync(join(t.configDir, STATUSLINE_DIR), { recursive: true });
		writeFileSync(t.chainSh, `${USER_LINE.command}\n`);
		const r = run(t, { HOME: t.home, CLAUDE_CONFIG_DIR: '/some/profile' });
		expect(r.stdout).toBe(`mine:${INPUT.length + 1}`);
		const [file] = readdirSync(t.spoolDir);
		expect(readFileSync(join(t.spoolDir, file!), 'utf8').split('\n')[0]).toBe('/some/profile');
	});

	it('still runs the chain when the spool cannot be written', () => {
		const t = setup();
		writeFileSync(join(t.root, 'state'), 'a file where the spool dir would be');
		mkdirSync(join(t.configDir, STATUSLINE_DIR), { recursive: true });
		writeFileSync(t.chainSh, 'echo chained\n');
		const r = run(t, { HOME: t.home });
		expect(r.stdout).toBe('chained\n');
		expect(r.stderr).toBe('');
	});
});
