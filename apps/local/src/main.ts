// Electron main: Chromium switches, a hidden window running the renderer, and process lifecycle.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LocalOptions } from './options.ts';

function runtimeDir(): string {
	if (process.env.GJETR_LIVE_RUNTIME_DIR) return process.env.GJETR_LIVE_RUNTIME_DIR;
	if (process.env.XDG_RUNTIME_DIR) return join(process.env.XDG_RUNTIME_DIR, 'gjetr-live');
	return join(app.getPath('temp'), 'gjetr-live');
}

function parse(argv: string[]): LocalOptions {
	const flag = (name: string) => argv.includes(`--${name}`);
	const value = (name: string) => {
		const i = argv.indexOf(`--${name}`);
		return i >= 0 ? argv[i + 1] : undefined;
	};
	const dir = runtimeDir();
	const sim = flag('sim');
	let endpoint = value('endpoint') ?? process.env.GJETR_LIVE_ENDPOINT;
	if (!endpoint) {
		try {
			endpoint = readFileSync(join(dir, 'local.endpoint'), 'utf8').trim();
		} catch {
			throw new Error(`no endpoint: start \`gjetr-live serve\` first, or pass --endpoint (looked in ${dir}/local.endpoint)`);
		}
	}
	const fakeAudio = value('fake-audio');
	const autodial = value('autodial');
	return {
		endpoint,
		socket: value('socket') ?? join(dir, sim ? 'sim.sock' : 'local.sock'),
		kind: sim && !flag('as-local') ? 'phone' : 'local',
		name: value('name') ?? (sim ? 'sim phone' : 'local'),
		sim,
		show: flag('show'),
		...(fakeAudio ? { fakeAudio } : {}),
		...(autodial ? { autodial } : {}),
	};
}

let opts: LocalOptions;
try {
	opts = parse(process.argv.slice(1));
} catch (e) {
	console.error(String(e instanceof Error ? e.message : e));
	process.exit(2);
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (opts.sim) {
	app.commandLine.appendSwitch('use-fake-device-for-media-stream');
	app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
	if (opts.fakeAudio) app.commandLine.appendSwitch('use-file-for-fake-audio-capture', opts.fakeAudio);
}
app.on('window-all-closed', () => app.quit());

void app.whenReady().then(() => {
	session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
	session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'media');
	const win = new BrowserWindow({
		show: opts.show,
		width: 420,
		height: 600,
		title: 'gjetr-live',
		webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false },
	});
	win.webContents.on('console-message', (ev) => {
		const { level, message } = ev as unknown as { level: string; message: string };
		if (level === 'warning' || level === 'error') console.error(`[renderer] ${message}`);
	});
	ipcMain.on('ready', (_e, socket: string) => console.log(`control ${socket}`));
	ipcMain.on('fatal', (_e, msg: string) => {
		console.error(msg);
		app.exit(1);
	});
	ipcMain.on('quit', () => app.quit());
	void win.loadFile(join(__dirname, '..', 'index.html'), { query: { opts: JSON.stringify(opts) } });
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => app.quit());
