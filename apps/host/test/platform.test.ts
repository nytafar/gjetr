// Taking the old-named folders over (gjetr-live → gjetr): moved once, linked back, refused when unclear.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { env, oldEndpoint, oldHostAlive, resolveDirs, takeOverOldDirs } from '../src/platform.ts';

const dead = async () => false;
const live = async () => true;

function home() {
	const h = mkdtempSync(join(tmpdir(), 'gjetr-platform-'));
	// No XDG variables: the defaults under the home.
	const e: NodeJS.ProcessEnv = { HOME: h };
	return { h, e, cfg: join(h, '.config'), st: join(h, '.local', 'state') };
}

function put(dir: string, file: string, text: string) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, file), text);
}

describe('takeOverOldDirs (Linux)', () => {
	it('neither folder: nothing to do', async () => {
		const { h, e } = home();
		expect(await takeOverOldDirs(e, h, false, dead)).toEqual({ ok: true, moved: [] });
	});

	it('only the old ones: moves both, keeps every file and leaves a link at each old path', async () => {
		const { h, e, cfg, st } = home();
		put(join(cfg, 'gjetr-live'), 'config.json', '{"a":1}');
		put(join(st, 'gjetr-live'), 'devices.json', '{"phone":1}');
		put(join(st, 'gjetr-live', 'cos-bin'), 'hc', '#!/bin/sh');
		const r = await takeOverOldDirs(e, h, false, dead);
		expect(r.ok).toBe(true);
		expect(r.ok && r.moved).toHaveLength(2);
		expect(readFileSync(join(cfg, 'gjetr-host', 'config.json'), 'utf8')).toBe('{"a":1}');
		expect(readFileSync(join(st, 'gjetr-host', 'devices.json'), 'utf8')).toBe('{"phone":1}');
		expect(existsSync(join(st, 'gjetr-host', 'cos-bin', 'hc'))).toBe(true);
		expect(lstatSync(join(st, 'gjetr-live')).isSymbolicLink()).toBe(true);
		expect(readlinkSync(join(cfg, 'gjetr-live'))).toBe(join(cfg, 'gjetr-host'));
		// Through the link, as a rolled-back 0.4.0 host would read it.
		expect(readFileSync(join(st, 'gjetr-live', 'devices.json'), 'utf8')).toBe('{"phone":1}');
		// A second start finds the links and moves nothing.
		expect(await takeOverOldDirs(e, h, false, dead)).toEqual({ ok: true, moved: [] });
	});

	it('only the new ones: nothing to do', async () => {
		const { h, e, cfg, st } = home();
		put(join(cfg, 'gjetr-host'), 'config.json', '{}');
		put(join(st, 'gjetr-host'), 'devices.json', '{}');
		expect(await takeOverOldDirs(e, h, false, dead)).toEqual({ ok: true, moved: [] });
	});

	it('both hold files: refuses and moves nothing', async () => {
		const { h, e, st } = home();
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		put(join(st, 'gjetr-host'), 'devices.json', 'new');
		const r = await takeOverOldDirs(e, h, false, dead);
		expect(r.ok).toBe(false);
		expect(!r.ok && r.why).toMatch(/both .*gjetr-live.* and .*gjetr-host exist/);
		expect(readFileSync(join(st, 'gjetr-live', 'devices.json'), 'utf8')).toBe('old');
		expect(readFileSync(join(st, 'gjetr-host', 'devices.json'), 'utf8')).toBe('new');
	});

	it('refuses everything when only one of two folders is unclear', async () => {
		const { h, e, cfg, st } = home();
		put(join(cfg, 'gjetr-live'), 'config.json', 'old');
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		put(join(st, 'gjetr-host'), 'devices.json', 'new');
		const r = await takeOverOldDirs(e, h, false, dead);
		expect(r.ok).toBe(false);
		expect(existsSync(join(cfg, 'gjetr-host'))).toBe(false);
		expect(lstatSync(join(cfg, 'gjetr-live')).isDirectory()).toBe(true);
	});

	it('an empty new folder does not block the move', async () => {
		const { h, e, st } = home();
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		mkdirSync(join(st, 'gjetr-host'));
		const r = await takeOverOldDirs(e, h, false, dead);
		expect(r.ok).toBe(true);
		expect(readFileSync(join(st, 'gjetr-host', 'devices.json'), 'utf8')).toBe('old');
	});

	it('refuses while the old host still answers on its endpoint', async () => {
		const { h, e, st } = home();
		e.XDG_RUNTIME_DIR = join(h, 'run');
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		put(join(h, 'run', 'gjetr-live'), 'local.endpoint', 'ws://127.0.0.1:7421/v1#x');
		const r = await takeOverOldDirs(e, h, false, live, { waitMs: 0 });
		expect(r.ok).toBe(false);
		expect(!r.ok && r.why).toMatch(/still answers at ws:\/\/127\.0\.0\.1:7421/);
		expect(existsSync(join(st, 'gjetr-host'))).toBe(false);
		// Once it is stopped, the same start goes through.
		expect((await takeOverOldDirs(e, h, false, dead)).ok).toBe(true);
	});

	it('waits for an old host that is still stopping', async () => {
		const { h, e, st } = home();
		e.XDG_RUNTIME_DIR = join(h, 'run');
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		put(join(h, 'run', 'gjetr-live'), 'local.endpoint', 'ws://127.0.0.1:7421/v1#x');
		let answers = 2;
		const r = await takeOverOldDirs(e, h, false, async () => answers-- > 0, { waitMs: 5000 });
		expect(r.ok).toBe(true);
	});

	it('a link that cannot be made is reported, and the move stands', async () => {
		const { h, e, st } = home();
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		const r = await takeOverOldDirs(e, h, false, dead, { link: () => { throw new Error('EPERM'); } });
		expect(r.ok && r.moved.map((m) => m.linked)).toEqual([false]);
		expect(readFileSync(join(st, 'gjetr-host', 'devices.json'), 'utf8')).toBe('old');
	});

	it('refuses when the old path is made again before the link takes its place', async () => {
		const { h, e, st } = home();
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		const r = await takeOverOldDirs(e, h, false, dead, {
			link: (_to, at) => {
				put(join(at, 'statusline'), 'spool', 'x'); // a 0.4.0 statusline script's mkdir -p
				throw new Error('EEXIST');
			},
		});
		expect(r.ok).toBe(false);
		expect(!r.ok && r.why).toMatch(/made again/);
	});

	it('refuses an old path that links elsewhere', async () => {
		const { h, e, st } = home();
		put(join(h, 'elsewhere'), 'devices.json', 'x');
		mkdirSync(st, { recursive: true });
		symlinkSync(join(h, 'elsewhere'), join(st, 'gjetr-live'));
		const r = await takeOverOldDirs(e, h, false, dead);
		expect(r.ok).toBe(false);
	});

	it('a dangling old link with no new folder is refused, not read as taken over', async () => {
		const { h, e, st } = home();
		mkdirSync(st, { recursive: true });
		symlinkSync(join(st, 'gjetr-host'), join(st, 'gjetr-live'));
		expect((await takeOverOldDirs(e, h, false, dead)).ok).toBe(false);
	});

	it('folders set by the environment are left alone', async () => {
		const { h, e, cfg, st } = home();
		e.GJETR_LIVE_CONFIG_DIR = join(h, 'c');
		e.GJETR_STATE_DIR = join(h, 's');
		put(join(cfg, 'gjetr-live'), 'config.json', 'old');
		put(join(st, 'gjetr-live'), 'devices.json', 'old');
		expect(await takeOverOldDirs(e, h, false, dead)).toEqual({ ok: true, moved: [] });
		expect(lstatSync(join(cfg, 'gjetr-live')).isDirectory()).toBe(true);
	});
});

describe('takeOverOldDirs (macOS)', () => {
	it('moves the one folder that holds config and state', async () => {
		const { h, e } = home();
		const sup = join(h, 'Library', 'Application Support');
		put(join(sup, 'gjetr-live', 'state'), 'devices.json', 'old');
		const r = await takeOverOldDirs(e, h, true, dead);
		expect(r.ok && r.moved).toHaveLength(1);
		expect(readFileSync(join(sup, 'gjetr-host', 'state', 'devices.json'), 'utf8')).toBe('old');
		expect(lstatSync(join(sup, 'gjetr-live')).isSymbolicLink()).toBe(true);
	});
});

describe('resolveDirs', () => {
	it('beside a 0.4.0 host: its folders, and nothing made', async () => {
		const { h, e, cfg, st } = home();
		e.XDG_RUNTIME_DIR = join(h, 'run');
		put(join(cfg, 'gjetr-live'), 'config.json', '{}');
		put(join(st, 'gjetr-live'), 'devices.json', '{}');
		put(join(h, 'run', 'gjetr-live'), 'local.endpoint', 'ws://127.0.0.1:1/v1#x');
		const d = resolveDirs(e, h, false, false);
		expect(d).toMatchObject({ config: join(cfg, 'gjetr-live'), state: join(st, 'gjetr-live'), runtime: join(h, 'run', 'gjetr-live') });
		expect(readdirSync(cfg)).toEqual(['gjetr-live']);
		expect(readdirSync(st)).toEqual(['gjetr-live']);
	});

	it('a serve that took over: the new names only', () => {
		const { h, e, cfg, st } = home();
		e.XDG_RUNTIME_DIR = join(h, 'run');
		put(join(h, 'run', 'gjetr-live'), 'local.endpoint', 'stale');
		expect(resolveDirs(e, h, false, true)).toMatchObject({ config: join(cfg, 'gjetr-host'), state: join(st, 'gjetr-host'), runtime: join(h, 'run', 'gjetr-host') });
	});

	it('the runtime folder whose host left an endpoint, new before old', () => {
		const { h, e } = home();
		e.XDG_RUNTIME_DIR = join(h, 'run');
		mkdirSync(join(h, 'run', 'gjetr-host'), { recursive: true }); // left by a stopped 0.4.1
		put(join(h, 'run', 'gjetr-live'), 'local.endpoint', 'ws://127.0.0.1:1/v1#x'); // a rolled-back 0.4.0
		expect(resolveDirs(e, h, false, false).runtime).toBe(join(h, 'run', 'gjetr-live'));
		put(join(h, 'run', 'gjetr-host'), 'local.endpoint', 'ws://127.0.0.1:2/v1#x');
		expect(resolveDirs(e, h, false, false).runtime).toBe(join(h, 'run', 'gjetr-host'));
	});

	it('macOS: state stays under Application Support when only the config folder is set', async () => {
		const { h, e } = home();
		e.GJETR_LIVE_CONFIG_DIR = join(h, 'x');
		const sup = join(h, 'Library', 'Application Support');
		put(join(sup, 'gjetr-live', 'state'), 'devices.json', 'old');
		expect(resolveDirs(e, h, true, false)).toMatchObject({ config: join(h, 'x'), state: join(sup, 'gjetr-live', 'state') });
		const r = await takeOverOldDirs(e, h, true, dead);
		expect(r.ok && r.moved).toHaveLength(1);
		expect(resolveDirs(e, h, true, true).state).toBe(join(sup, 'gjetr-host', 'state'));
		expect(readFileSync(join(sup, 'gjetr-host', 'state', 'devices.json'), 'utf8')).toBe('old');
	});
});

describe('the old host', () => {
	it('its endpoint, found as 0.4.0 found its runtime folder', () => {
		const { h, e } = home();
		e.GJETR_LIVE_RUNTIME_DIR = join(h, 'rt');
		put(join(h, 'rt'), 'local.endpoint', 'ws://127.0.0.1:9/v1#x');
		expect(oldEndpoint(e, h, false)).toBe('ws://127.0.0.1:9/v1#x');
	});

	it('answers while something listens on its port, and not after', async () => {
		const srv = createServer().listen(0, '127.0.0.1');
		await new Promise((r) => srv.once('listening', r));
		const port = (srv.address() as { port: number }).port;
		expect(await oldHostAlive(`ws://127.0.0.1:${port}/v1#x`)).toBe(true);
		await new Promise((r) => srv.close(r));
		expect(await oldHostAlive(`ws://127.0.0.1:${port}/v1#x`)).toBe(false);
	});
});

describe('env', () => {
	it('prefers GJETR_ and still reads GJETR_LIVE_', () => {
		expect(env('DEBUG', { GJETR_DEBUG: '1', GJETR_LIVE_DEBUG: '2' })).toBe('1');
		expect(env('DEBUG', { GJETR_LIVE_DEBUG: '2' })).toBe('2');
		expect(env('DEBUG', {})).toBeUndefined();
	});
});
