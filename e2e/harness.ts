// Starts a real host and the local app as child processes, in a temp state/runtime/config dir.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localControl } from '@gjetr-live/client/local-control';
import type { ClientState } from '@gjetr-live/client';

export const ROOT = new URL('..', import.meta.url).pathname;
export const FAKE_CODEX = join(ROOT, 'packages/codex/bin/fake-codex.mjs');

export function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const port = (s.address() as { port: number }).port;
			s.close(() => resolve(port));
		});
	});
}

function waitForLine(child: ChildProcess, re: RegExp, timeoutMs: number, what: string): Promise<string> {
	return new Promise((resolve, reject) => {
		let out = '';
		const t = setTimeout(() => reject(new Error(`${what}: timeout waiting for ${re}\n${out}`)), timeoutMs);
		const on = (d: Buffer) => {
			out += d.toString();
			const m = out.match(re);
			if (m) {
				clearTimeout(t);
				resolve(m[0]);
			}
		};
		child.stdout?.on('data', on);
		child.stderr?.on('data', on);
		child.once('exit', (code) => {
			clearTimeout(t);
			reject(new Error(`${what} exited ${code}\n${out}`));
		});
	});
}

export interface Env {
	dir: string;
	env: NodeJS.ProcessEnv;
	children: ChildProcess[];
	logs: string[];
}

export function makeEnv(config?: object): Env {
	const dir = mkdtempSync(join(tmpdir(), 'gjetr-e2e-'));
	for (const d of ['state', 'run', 'cfg']) mkdirSync(join(dir, d), { recursive: true });
	if (config) writeFileSync(join(dir, 'cfg', 'config.json'), JSON.stringify(config));
	return {
		dir,
		children: [],
		logs: [],
		env: { ...process.env, GJETR_LIVE_STATE_DIR: join(dir, 'state'), GJETR_LIVE_RUNTIME_DIR: join(dir, 'run'), GJETR_LIVE_CONFIG_DIR: join(dir, 'cfg') },
	};
}

export async function startHost(e: Env, opts: { fake?: boolean; extraEnv?: NodeJS.ProcessEnv } = {}): Promise<{ endpoint: string; port: number }> {
	const port = await freePort();
	const args = [join(ROOT, 'apps/host/bin/gjetr-live.mjs'), 'serve', '--host', '127.0.0.1', '--port', String(port), ...(opts.fake ? ['--fake'] : [])];
	const child = spawn(process.execPath, args, { env: { ...e.env, ...opts.extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
	child.stdout.on('data', (d) => e.logs.push(`[host] ${d}`));
	child.stderr.on('data', (d) => e.logs.push(`[host] ${d}`));
	e.children.push(child);
	await waitForLine(child, /endpoint \S+/, 20_000, 'host');
	return { endpoint: readFileSync(join(e.dir, 'run', 'local.endpoint'), 'utf8').trim(), port };
}

export interface LocalApp {
	socket: string;
	control<R = { ok: boolean; state: ClientState; error?: string }>(cmd: object): Promise<R>;
	stop(): Promise<void>;
}

/** The Rust local client: $GJETR_LIVE_LOCAL_BIN, else the release build, else the debug build. */
export function rustLocalBin(): string {
	const candidates = [process.env.GJETR_LIVE_LOCAL_BIN, join(ROOT, 'apps/local-rs/target/release/gjetr-live-local'), join(ROOT, 'apps/local-rs/target/debug/gjetr-live-local')];
	const bin = candidates.find((c) => c && existsSync(c));
	if (!bin) throw new Error('the Rust local client is not built: cargo build --release --manifest-path apps/local-rs/Cargo.toml');
	return bin;
}

/** Starts a local-mode client: the Electron app (default here, it is also the simulated phone) or the Rust one. */
export async function startLocal(e: Env, args: string[], opts: { client?: 'electron' | 'rust' } = {}): Promise<LocalApp> {
	const [cmd, argv] = opts.client === 'rust' ? [rustLocalBin(), args] : [process.execPath, [join(ROOT, 'apps/local/bin/gjetr-live-local.mjs'), ...args]];
	const child = spawn(cmd, argv, { env: e.env, stdio: ['ignore', 'pipe', 'pipe'] });
	child.stdout.on('data', (d) => e.logs.push(`[local] ${d}`));
	child.stderr.on('data', (d) => e.logs.push(`[local] ${d}`));
	e.children.push(child);
	const line = await waitForLine(child, /control \S+/, 30_000, 'local app');
	const socket = line.slice('control '.length);
	await until(async () => (await localControl<{ state: ClientState }>(socket, { cmd: 'status' })).state.link === 'up', 15_000, 'local app link up');
	return {
		socket,
		control: (cmd) => localControl(socket, cmd as never),
		stop: () =>
			new Promise<void>((r) => {
				if (child.exitCode !== null) return r();
				child.once('exit', () => r());
				child.kill('SIGTERM');
			}),
	};
}

export async function stopAll(e: Env): Promise<void> {
	await Promise.all(
		e.children.reverse().map(
			(c) =>
				new Promise<void>((r) => {
					if (c.exitCode !== null || c.signalCode !== null) return r();
					c.once('exit', () => r());
					c.kill('SIGTERM');
					setTimeout(() => c.kill('SIGKILL'), 4000);
				}),
		),
	);
}

export async function until<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs: number, what: string): Promise<T> {
	const end = Date.now() + timeoutMs;
	let last: unknown;
	while (Date.now() < end) {
		try {
			const v = await fn();
			if (v) return v;
		} catch (err) {
			last = err;
		}
		await new Promise((r) => setTimeout(r, 200));
	}
	throw new Error(`timeout: ${what}${last ? ` (${String(last)})` : ''}`);
}

export function readDump(file: string): Array<{ id?: unknown; method?: string; params?: any }> {
	try {
		return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
	} catch {
		return [];
	}
}

/**
 * Chromium's fake mic loops its file. Writes `<speech><silence>` to a temp file so a test hears the
 * utterance once per `totalSec`. Expects a canonical 44-byte PCM WAV header.
 */
export function paddedWav(e: Env, src: string, leadSec: number, totalSec: number): string {
	const wav = readFileSync(src);
	const byteRate = wav.readUInt32LE(28);
	const block = wav.readUInt16LE(32);
	const data = wav.subarray(44);
	const lead = Math.floor((byteRate * leadSec) / block) * block;
	const total = Math.max(lead + data.length, Math.floor((byteRate * totalSec) / block) * block);
	const out = Buffer.alloc(44 + total);
	wav.copy(out, 0, 0, 44);
	data.copy(out, 44 + lead);
	out.writeUInt32LE(36 + total, 4);
	out.writeUInt32LE(total, 40);
	const file = join(e.dir, `padded-${Date.now()}.wav`);
	writeFileSync(file, out);
	return file;
}
