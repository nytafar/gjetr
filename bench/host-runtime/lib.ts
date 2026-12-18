// Shared by the host runtime benchmark (bench.ts) and the parity check (parity.ts): how a host under test is
// started in its own sandbox, how a client reaches it, and what /proc says about it. Linux only.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wsConnect3, type Client3, type Got3 } from '@gjetr-live/transport';
import { DeviceRegistry } from '../../apps/host/src/devices.ts';

export interface Mode {
	name: string;
	/** argv before the CLI's own arguments: [runtime, script] from source, [executable] standalone. */
	cmd: string[];
	port: number;
	/** The version this mode should report (a release executable has its own); parity checks it, then compares as equal. */
	version?: string;
}

export interface BenchConfig {
	modes: Mode[];
	/** Where each mode's sandbox (config, state, run, cache) goes. */
	sandboxRoot: string;
	/** taskset CPU lists; empty: not pinned. */
	hostCpus?: string;
	/** Extra environment for every host (PATH is /usr/bin:/bin unless given). */
	env?: Record<string, string>;
}

export const loadConfig = (p: string): BenchConfig => JSON.parse(readFileSync(p, 'utf8')) as BenchConfig;

export interface Sandbox {
	dir: string;
	token: string;
	endpoint: string;
	env: Record<string, string>;
}

/** A fresh config/state/run for `mode` (the cache is kept unless `freshCache`), its local token written ahead. */
export function sandbox(cfg: BenchConfig, mode: Mode, o: { freshCache?: boolean } = {}): Sandbox {
	const dir = join(cfg.sandboxRoot, mode.name);
	for (const d of ['config', 'state', 'run']) rmSync(join(dir, d), { recursive: true, force: true });
	if (o.freshCache) rmSync(join(dir, 'cache'), { recursive: true, force: true });
	for (const d of ['config', 'state', 'run', 'cache']) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ listen: { hosts: ['127.0.0.1'], port: mode.port }, sessions: { hc: false } }) + '\n');
	// The host keeps a local token it finds (localToken.ts), so the client knows it before the host is up.
	const token = `bench-${mode.name}-local-token-0123456789`;
	writeFileSync(join(dir, 'run', 'local.token'), token + '\n', { mode: 0o600 });
	const env: Record<string, string> = {
		HOME: process.env.HOME ?? '/tmp',
		PATH: '/usr/bin:/bin',
		LANG: 'C.UTF-8',
		...cfg.env,
		GJETR_LIVE_CONFIG_DIR: join(dir, 'config'),
		GJETR_LIVE_STATE_DIR: join(dir, 'state'),
		GJETR_LIVE_RUNTIME_DIR: join(dir, 'run'),
		GJETR_LIVE_CACHE_DIR: join(dir, 'cache', 'gjetr-live'),
		XDG_CACHE_HOME: join(dir, 'cache'),
		BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(dir, 'cache', 'bun-transpiler'),
	};
	return { dir, token, endpoint: `ws://127.0.0.1:${mode.port}/v1#${token}`, env };
}

/**
 * `n` paired devices in the sandbox, one endpoint each. The host keeps one link per device and closes the older
 * one (engine.ts, 'replaced'), so clients that should all stay connected need a device each, as phones have.
 */
export function addDevices(sb: Sandbox, n: number): string[] {
	const reg = new DeviceRegistry(join(sb.env.GJETR_LIVE_STATE_DIR!, 'devices.json'));
	const base = sb.endpoint.replace(/#.*/, '');
	return Array.from({ length: n }, (_, i) => `${base}#${encodeURIComponent(reg.add(`bench-${i}`, 'phone').token)}`);
}

export interface Started {
	child: ChildProcess;
	pid: number;
	t0: number;
	/** ms from spawn to the `endpoint` line on stdout (null until then). */
	endpointAt: () => number | null;
	stderr: () => string;
	exited: Promise<{ code: number | null; signal: string | null; at: number }>;
}

/** Every host this process started and has not seen exit: killed if this process ends first. */
const live = new Set<ChildProcess>();
const killAll = () => {
	for (const c of live) c.kill('SIGKILL');
};
process.on('exit', killAll);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => (killAll(), process.exit(130)));
process.on('uncaughtException', (e) => (console.error(e), killAll(), process.exit(1)));

/** Throws when something already listens on the port: the client would measure that instead. */
export function assertPortFree(port: number): void {
	const out = execFileSync('ss', ['-ltnH', `sport = :${port}`], { encoding: 'utf8' }).trim();
	if (out) throw new Error(`port ${port} is taken: ${out}`);
}

export function startHost(cfg: BenchConfig, mode: Mode, sb: Sandbox, args: string[] = ['serve', '--fake']): Started {
	if (args[0] === 'serve') assertPortFree(mode.port);
	const argv = [...(cfg.hostCpus ? ['taskset', '-c', cfg.hostCpus] : []), ...mode.cmd, ...args];
	const t0 = performance.now();
	// taskset execs the host in place, so the pid is the host's.
	const child = spawn(argv[0]!, argv.slice(1), { env: sb.env, cwd: sb.dir, stdio: ['ignore', 'pipe', 'pipe'] });
	live.add(child);
	child.on('exit', () => live.delete(child));
	let endpointAt: number | null = null;
	let out = '';
	let err = '';
	child.stdout!.on('data', (d: Buffer) => {
		out += d.toString();
		if (endpointAt === null && out.includes('endpoint ')) endpointAt = performance.now() - t0;
	});
	child.stderr!.on('data', (d: Buffer) => void (err = (err + d.toString()).slice(-20_000)));
	const exited = new Promise<{ code: number | null; signal: string | null; at: number }>((resolve) =>
		child.on('exit', (code, signal) => resolve({ code, signal, at: performance.now() - t0 })),
	);
	return { child, pid: child.pid!, t0, endpointAt: () => endpointAt, stderr: () => err, exited };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function connect(endpoint: string, name = 'bench', timeoutMs = 5000): Promise<Client3> {
	return wsConnect3(endpoint, { device: { kind: 'cli', name }, app: { name, version: '0' }, caps: ['calls', 'subs'], timeoutMs });
}

/** Connects as soon as the host takes it: the first accepted hello, as ms from spawn. */
export async function waitReady(h: Started, endpoint: string, limitMs = 30_000): Promise<{ link: Client3; readyMs: number }> {
	let exited = false;
	void h.exited.then(() => (exited = true));
	for (;;) {
		if (exited) throw new Error(`host exited before ready: ${h.stderr().slice(-2000)}`);
		if (performance.now() - h.t0 > limitMs) throw new Error(`host not ready in ${limitMs} ms: ${h.stderr().slice(-2000)}`);
		try {
			const link = await connect(endpoint, 'bench', 2000);
			const readyMs = performance.now() - h.t0;
			// Ours, not another process on the port: ours is still running.
			if (exited || h.child.exitCode !== null) throw new Error(`host exited, yet something answered on its port: ${h.stderr().slice(-2000)}`);
			return { link, readyMs };
		} catch {
			await sleep(2);
		}
	}
}

export async function stopHost(h: Started, ms = 10_000): Promise<{ code: number | null; signal: string | null; stopMs: number }> {
	const t = performance.now();
	h.child.kill('SIGTERM');
	const timer = setTimeout(() => h.child.kill('SIGKILL'), ms);
	const e = await h.exited;
	clearTimeout(timer);
	return { code: e.code, signal: e.signal, stopMs: performance.now() - t };
}

/** Resolves with the first message `pick` maps to a value, or null after `ms`. */
export function until<T>(link: Client3, pick: (m: Got3) => T | undefined, ms: number): Promise<T | null> {
	return new Promise((resolve) => {
		const off = link.on((m) => {
			const v = pick(m);
			if (v !== undefined) {
				off();
				clearTimeout(t);
				resolve(v);
			}
		});
		const t = setTimeout(() => (off(), resolve(null)), ms);
	});
}

// ---------- /proc ----------

const TICK_MS = 10; // USER_HZ 100 on Linux

/** The process and its descendants. */
export function tree(pid: number): number[] {
	const out = [pid];
	for (let i = 0; i < out.length; i++) {
		const p = out[i]!;
		try {
			for (const t of readdirSync(`/proc/${p}/task`)) {
				const kids = readFileSync(`/proc/${p}/task/${t}/children`, 'utf8').trim();
				if (kids) out.push(...kids.split(' ').map(Number));
			}
		} catch {
			// gone
		}
	}
	return [...new Set(out)];
}

export interface Mem {
	pssKb: number;
	rssKb: number;
	/** Private_Clean + Private_Dirty. Clean file pages count as private only while no other process maps the file. */
	privateKb: number;
	/** Anonymous memory (heaps, stacks): the same whatever else maps the binary. */
	anonKb: number;
	threads: number;
	procs: number;
}

/** PSS, RSS and private memory (smaps_rollup) and threads, summed over the tree. */
export function mem(pid: number): Mem {
	const m: Mem = { pssKb: 0, rssKb: 0, privateKb: 0, anonKb: 0, threads: 0, procs: 0 };
	for (const p of tree(pid)) {
		try {
			const r = readFileSync(`/proc/${p}/smaps_rollup`, 'utf8');
			const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(r)?.[1] ?? 0);
			m.pssKb += kb('Pss');
			m.rssKb += kb('Rss');
			m.privateKb += kb('Private_Clean') + kb('Private_Dirty');
			m.anonKb += kb('Anonymous');
			m.threads += Number(/^Threads:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/status`, 'utf8'))?.[1] ?? 0);
			m.procs++;
		} catch {
			// gone
		}
	}
	return m;
}

/** CPU ms (user + system) used so far by the tree's live processes. */
export function cpuMs(pid: number): number {
	let ticks = 0;
	for (const p of tree(pid)) {
		try {
			const s = readFileSync(`/proc/${p}/stat`, 'utf8');
			const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
			ticks += Number(f[11]) + Number(f[12]); // utime, stime (fields 14, 15)
		} catch {
			// gone
		}
	}
	return ticks * TICK_MS;
}

export const loadavg = () => readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).map(Number);

// ---------- numbers ----------

export function pct(xs: number[], p: number): number {
	if (!xs.length) return NaN;
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

export function stats(xs: number[]) {
	const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
	// A loop, not Math.max(...xs): a load run's samples are more than the call stack takes as arguments.
	let max = -Infinity, min = Infinity;
	for (const x of xs) {
		if (x > max) max = x;
		if (x < min) min = x;
	}
	return { n: xs.length, mean, p50: pct(xs, 50), p90: pct(xs, 90), p99: pct(xs, 99), p999: pct(xs, 99.9), max: xs.length ? max : NaN, min: xs.length ? min : NaN };
}

export const exists = existsSync;
