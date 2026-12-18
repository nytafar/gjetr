// Host runtime benchmark: the same host, started four ways (Node or Bun, from source or as one executable),
// measured by one client that always runs on Node. Every host serves `--fake` (the real engine, herdr front
// and session service on the repo's fixtures) in its own sandbox on its own port. See README.md.
//
//   node bench/host-runtime/bench.ts --config <bench.json> --out <dir> [--phases startup,steady,load]
//        [--startups 20] [--cold 8] [--rounds 2] [--load-secs 60] [--clients 16]
//   node bench/host-runtime/bench.ts --role load --endpoint <ws://…#token>… --secs S   (internal; one client per endpoint)
//
// Writes <out>/raw.jsonl (one record per sample) and <out>/meta.json. summarize.ts turns them into tables.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Client3 } from '@gjetr-live/transport';
import { addDevices, connect, cpuMs, loadavg, loadConfig, mem, sandbox, sleep, startHost, stats, stopHost, until, waitReady, type BenchConfig, type Mode, type Started } from './lib.ts';

const { values: a } = parseArgs({
	options: {
		config: { type: 'string' }, out: { type: 'string' }, phases: { type: 'string', default: 'startup,steady,load' },
		startups: { type: 'string', default: '20' }, cold: { type: 'string', default: '8' }, rounds: { type: 'string', default: '2' },
		'load-secs': { type: 'string', default: '60' }, clients: { type: 'string', default: '16' }, procs: { type: 'string', default: '2' },
		role: { type: 'string' }, endpoint: { type: 'string', multiple: true }, secs: { type: 'string' }, 'client-cpus': { type: 'string' },
	},
});

// ---------- workload pieces (one client) ----------

let subId = 100;
const nextSub = () => ++subId;

async function workspace(link: Client3): Promise<{ ms: number; sessions: string[] }> {
	const sub = nextSub();
	const t = performance.now();
	const p = until(link, (m) => (m.header.t === 'sub.snap' && m.header.sub === sub ? (m.body as { terms: Array<{ addr: string; session?: string }> }) : undefined), 10_000);
	link.sub(sub, { kind: 'workspace' });
	const w = await p;
	if (!w) throw new Error('no workspace snapshot');
	return { ms: performance.now() - t, sessions: w.terms.filter((x) => x.session).map((x) => x.addr) };
}

/** Opens a session view: ms to the first snapshot with turns, its size; left open when `keep`. */
async function openSession(link: Client3, addr: string, keep = false): Promise<{ ms: number; bytes: number; turns: number; sub: number; sessionKey: string; firstTurn: string }> {
	const sub = nextSub();
	const t = performance.now();
	const p = until(link, (m) => {
		if (m.header.sub !== sub) return undefined;
		if (m.header.t === 'sub.end') return { end: true } as const;
		const b = m.body as { turns?: Array<{ id: string }>; sessionKey?: string } | undefined;
		return m.header.t === 'sub.snap' && b?.turns?.length ? b : undefined;
	}, 10_000);
	link.sub(sub, { kind: 'session', addr });
	const s = await p;
	const ms = performance.now() - t;
	if (!s || 'end' in s) throw new Error(`session ${addr} did not open`);
	if (!keep) link.unsub(sub);
	return { ms, bytes: JSON.stringify(s).length, turns: s.turns!.length, sub, sessionKey: s.sessionKey!, firstTurn: s.turns![0]!.id };
}

async function ping(link: Client3, body: unknown): Promise<number> {
	const t = performance.now();
	const p = until(link, (m) => (m.header.t === 'pong' ? true : undefined), 10_000);
	link.send('ping', body);
	if (!(await p)) throw new Error('no pong');
	return performance.now() - t;
}

async function req(link: Client3, body: Record<string, unknown>): Promise<number> {
	const t = performance.now();
	const r = await link.request(body as never, 10_000);
	if (r.code) throw new Error(`${String(body.t)}: ${r.code}`);
	return performance.now() - t;
}

/** term.attach to the first frame of its own stream (not a late one from an earlier stream); detached after. */
async function attach(link: Client3, addr: string): Promise<number> {
	const reqId = `a${nextSub()}`;
	const frames: Array<[number, number]> = [];
	const off = link.onTerm((streamId) => void frames.push([streamId, performance.now()]));
	const t = performance.now();
	const att = until(link, (m) => (m.header.t === 'term.attached' && (m.body as { reqId?: string }).reqId === reqId ? (m.body as { streamId: number }) : undefined), 10_000);
	link.send('term.attach', { reqId, addr, cols: 80, rows: 24, observe: true });
	const got = await att;
	if (!got) throw new Error('no term.attached');
	const end = performance.now() + 10_000;
	let mine: [number, number] | undefined;
	while (!(mine = frames.find(([s]) => s === got.streamId)) && performance.now() < end) await sleep(1);
	off();
	link.send('term.detach', { streamId: got.streamId });
	if (!mine) throw new Error('no term frame');
	return mine[1] - t;
}

const blob = (bytes: number) => ({ pad: 'x'.repeat(bytes) });

// ---------- load role: N clients in one process, closed loop ----------

if (a.role === 'load') {
	const endpoints = a.endpoint!;
	const until_ = performance.now() + Number(a.secs) * 1000;
	// Every answer counted, its time kept in a uniform sample (algorithm R) of at most KEEP per op.
	const KEEP = 20_000;
	const lat: Record<string, number[]> = { ping: [], pending: [], earlier: [], ping64k: [] };
	const count: Record<string, number> = { ping: 0, pending: 0, earlier: 0, ping64k: 0 };
	const max: Record<string, number> = { ping: 0, pending: 0, earlier: 0, ping64k: 0 };
	const keep = (op: string, ms: number) => {
		const n = ++count[op]!;
		if (ms > max[op]!) max[op] = ms;
		if (n <= KEEP) lat[op]!.push(ms);
		else {
			const j = Math.floor(Math.random() * n);
			if (j < KEEP) lat[op]![j] = ms;
		}
	};
	let errors = 0;
	await Promise.all(
		endpoints.map(async (endpoint, i) => {
			const link = await connect(endpoint, `load-${i}`);
			const { sessions } = await workspace(link);
			// Each client holds two sessions open and watches one terminal stream, as a phone with a page open does.
			const held = [await openSession(link, sessions[i % sessions.length]!, true), await openSession(link, sessions[(i + 1) % sessions.length]!, true)];
			link.send('term.attach', { reqId: `l${i}`, addr: i % 2 ? 't1' : 't2', cols: 80, rows: 24, observe: true });
			let k = i;
			while (performance.now() < until_) {
				k++;
				try {
					if (k % 10 < 6) keep('pending', await req(link, { t: 'term.pending' }));
					else if (k % 10 < 8) keep('ping', await ping(link, { k }));
					else if (k % 10 < 9) keep('earlier', await req(link, { t: 'session.earlier', sessionKey: held[0]!.sessionKey, before: held[0]!.firstTurn, turns: 20 }));
					else keep('ping64k', await ping(link, blob(64 * 1024)));
				} catch {
					errors++;
				}
			}
			link.close('done');
		}),
	);
	// A pipe is written asynchronously: exit only once it is out.
	process.stdout.write(JSON.stringify({ lat, count, max, errors }) + '\n', () => process.exit(0));
	await new Promise<never>(() => {}); // the orchestration below is not this role's
}

// ---------- orchestration ----------

const cfg: BenchConfig = loadConfig(a.config!);
const out = a.out!;
mkdirSync(out, { recursive: true });
const raw = join(out, 'raw.jsonl');
const rec = (r: Record<string, unknown>) => appendFileSync(raw, JSON.stringify({ at: new Date().toISOString(), loadavg: loadavg(), ...r }) + '\n');
const phases = new Set(a.phases!.split(','));

const size = (m: Mode) => {
	const f = m.cmd.length === 1 ? m.cmd[0]! : null;
	return f ? statSync(f).size : null;
};
writeFileSync(join(out, 'meta.json'), JSON.stringify({
	started: new Date().toISOString(), argv: process.argv.slice(2), config: cfg, node: process.version,
	cpu: cpus()[0]?.model, cpus: cpus().length, memGb: totalmem() / 2 ** 30,
	sizes: Object.fromEntries(cfg.modes.map((m) => [m.name, size(m)])),
}, null, 2));

/** One start: ready, the workspace, each session cold then warm, memory once open, stop. */
async function startupSample(m: Mode, round: number, freshCache: boolean): Promise<void> {
	const sb = sandbox(cfg, m, { freshCache });
	const h = startHost(cfg, m, sb);
	try {
		const { link, readyMs } = await waitReady(h, sb.endpoint);
		const cpuReady = cpuMs(h.pid);
		const memReady = mem(h.pid);
		const w = await workspace(link);
		const cold: Record<string, number> = {};
		const warm: Record<string, number> = {};
		for (const addr of w.sessions) cold[addr] = (await openSession(link, addr)).ms;
		// Within the linger (30 s) the session is still loaded: a warm open.
		for (const addr of w.sessions) warm[addr] = (await openSession(link, addr)).ms;
		const attachMs = await attach(link, 't1');
		link.close('done');
		const st = await stopHost(h);
		rec({ phase: 'startup', mode: m.name, round, freshCache, readyMs, endpointMs: h.endpointAt(), cpuReadyMs: cpuReady, memReady, workspaceMs: w.ms, cold, warm, attachMs, stop: st });
	} catch (e) {
		await stopHost(h);
		rec({ phase: 'startup', mode: m.name, round, freshCache, error: String(e), stderr: h.stderr().slice(-1500) });
	}
}

function sampler(h: Started, everyMs = 500) {
	const samples: Array<{ t: number; cpuMs: number } & ReturnType<typeof mem>> = [];
	const t0 = performance.now();
	const tick = () => samples.push({ t: performance.now() - t0, cpuMs: cpuMs(h.pid), ...mem(h.pid) });
	tick();
	const i = setInterval(tick, everyMs);
	return { stop: () => (clearInterval(i), tick(), samples) };
}

const window_ = (s: Array<{ t: number; cpuMs: number; pssKb: number; rssKb: number; privateKb: number; anonKb: number; threads: number }>) => {
	const first = s[0]!, last = s[s.length - 1]!;
	return {
		secs: (last.t - first.t) / 1000,
		cpuPct: ((last.cpuMs - first.cpuMs) / (last.t - first.t)) * 100,
		pssKb: stats(s.map((x) => x.pssKb)),
		rssKb: stats(s.map((x) => x.rssKb)),
		// USS (private): what only this process maps. Its clean file pages turn shared when another process maps the same binary.
		ussKb: stats(s.map((x) => x.privateKb)),
		// Anonymous: heaps and stacks, the same whatever else maps the binary. RSS: every page touched, shared or not.
		anonKb: stats(s.map((x) => x.anonKb)),
		threads: last.threads,
		// Memory drift over the window, KB per minute (least squares on PSS).
		pssSlopeKbPerMin: slope(s.map((x) => [x.t / 60_000, x.pssKb] as const)),
		ussSlopeKbPerMin: slope(s.map((x) => [x.t / 60_000, x.privateKb] as const)),
		rssSlopeKbPerMin: slope(s.map((x) => [x.t / 60_000, x.rssKb] as const)),
		anonSlopeKbPerMin: slope(s.map((x) => [x.t / 60_000, x.anonKb] as const)),
	};
};

function slope(pts: ReadonlyArray<readonly [number, number]>): number {
	const n = pts.length;
	const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
	const num = pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0), den = pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
	return den ? num / den : 0;
}

/** One long-lived host: idle, single-client latency, then load and what is left after it. */
async function steadySample(m: Mode, round: number): Promise<void> {
	const sb = sandbox(cfg, m);
	const h = startHost(cfg, m, sb);
	try {
		const { link } = await waitReady(h, sb.endpoint);
		link.close('idle');
		await sleep(5000);
		if (phases.has('steady')) await idleAndLatency(h, sb, m, round);
		if (phases.has('load')) await loadSample(h, sb, m, round);
		await stopHost(h);
	} catch (e) {
		await stopHost(h);
		rec({ phase: 'steady', mode: m.name, round, error: String(e), stderr: h.stderr().slice(-1500) });
	}
}

async function idleAndLatency(h: Started, sb: ReturnType<typeof sandbox>, m: Mode, round: number): Promise<void> {
	{
		const idle = sampler(h);
		await sleep(20_000);
		const idleWin = window_(idle.stop());

		const c = await connect(sb.endpoint);
		const { sessions } = await workspace(c);
		const lat: Record<string, number[]> = { ping: [], ping64k: [], ping700k: [], pending: [], earlier: [], warmOpen: [], attach: [] };
		const s0 = await openSession(c, 't1', true);
		for (let i = 0; i < 200; i++) await ping(c, { i }); // warm-up, not recorded
		for (let i = 0; i < 2000; i++) lat.ping!.push(await ping(c, { i }));
		for (let i = 0; i < 2000; i++) lat.pending!.push(await req(c, { t: 'term.pending' }));
		for (let i = 0; i < 500; i++) lat.earlier!.push(await req(c, { t: 'session.earlier', sessionKey: s0.sessionKey, before: s0.firstTurn, turns: 20 }));
		for (let i = 0; i < 300; i++) lat.ping64k!.push(await ping(c, blob(64 * 1024)));
		for (let i = 0; i < 60; i++) lat.ping700k!.push(await ping(c, blob(700 * 1024)));
		for (const addr of sessions) await openSession(c, addr); // each loaded once (cold), so the loop below is warm
		for (let i = 0; i < 200; i++) lat.warmOpen!.push((await openSession(c, sessions[i % sessions.length]!)).ms);
		for (let i = 0; i < 30; i++) lat.attach!.push(await attach(c, i % 2 ? 't1' : 't2'));
		c.close('done');
		rec({ phase: 'steady', mode: m.name, round, idle: idleWin, lat: Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, v])) });
	}
}

async function loadSample(h: Started, sb: ReturnType<typeof sandbox>, m: Mode, round: number): Promise<void> {
		{
			const procs = Number(a.procs), clients = Number(a.clients), secs = Number(a['load-secs']);
			const s = sampler(h);
			const eps = addDevices(sb, clients);
			const per = Math.ceil(clients / procs);
			let results: Awaited<ReturnType<typeof loadProc>>[];
			let samples: ReturnType<ReturnType<typeof sampler>['stop']>;
			try {
				results = await Promise.all(Array.from({ length: procs }, (_, i) => loadProc(eps.slice(i * per, (i + 1) * per), secs)));
			} finally {
				samples = s.stop();
			}
			const loadWin = window_(samples);
			await sleep(15_000);
			const after = sampler(h);
			await sleep(10_000);
			const afterWin = window_(after.stop());
			// Each process's sample is uniform over its own answers; the processes ran alike, so the union stands for all.
			const lat2: Record<string, number[]> = {};
			const count: Record<string, number> = {};
			const max: Record<string, number> = {};
			let errors = 0;
			for (const r of results) {
				errors += r.errors;
				for (const [k, v] of Object.entries(r.lat)) (lat2[k] ??= []).push(...v);
				for (const [k, v] of Object.entries(r.count)) count[k] = (count[k] ?? 0) + v;
				for (const [k, v] of Object.entries(r.max)) max[k] = Math.max(max[k] ?? 0, v);
			}
			const ops = Object.values(count).reduce((n, v) => n + v, 0);
			rec({ phase: 'load', mode: m.name, round, clients, secs, ops, opsPerSec: ops / secs, errors, count, max, load: loadWin, after: afterWin, lat: lat2 });
		}
}

function loadProc(endpoints: string[], secs: number): Promise<{ lat: Record<string, number[]>; count: Record<string, number>; max: Record<string, number>; errors: number }> {
	const argv = [...(a['client-cpus'] ? ['taskset', '-c', a['client-cpus']] : []), process.execPath, new URL(import.meta.url).pathname, '--role', 'load', ...endpoints.flatMap((e) => ['--endpoint', e]), '--secs', String(secs)];
	return new Promise((resolve, reject) => {
		const p = spawn(argv[0]!, argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
		let o = '';
		let err = '';
		p.stdout.on('data', (d: Buffer) => void (o += d.toString()));
		p.stderr.on('data', (d: Buffer) => void (err = (err + d.toString()).slice(-3000)));
		p.on('exit', (code) => {
			try {
				if (code !== 0) throw new Error(`load process exited ${code}: ${err}`);
				resolve(JSON.parse(o));
			} catch (e) {
				reject(e instanceof Error ? e : new Error(String(e)));
			}
		});
	});
}

const modes = cfg.modes;
const rotate = <T>(xs: T[], k: number) => xs.map((_, i) => xs[(i + k) % xs.length]!);

if (phases.has('startup')) {
	// Interleaved (ABCD, BCDA, …) so drift in the machine's load spreads over every mode. Fresh-cache starts first
	// in each round: the executables unpack their files, Bun from source fills its transpiler cache.
	const n = Number(a.startups), cold = Number(a.cold);
	for (let r = 0; r < n; r++) {
		for (const m of rotate(modes, r)) await startupSample(m, r, r < cold);
		process.stderr.write(`startup round ${r + 1}/${n}\n`);
	}
}
if (phases.has('steady') || phases.has('load')) {
	for (let r = 0; r < Number(a.rounds); r++) {
		for (const m of rotate(modes, r)) {
			process.stderr.write(`steady ${m.name} round ${r + 1}\n`);
			await steadySample(m, r);
		}
	}
}
process.stderr.write(`done: ${raw}\n`);
