// Does each way of running the host behave the same? Starts each mode in its own sandbox (`serve --fake`), runs one
// script of what a phone and the CLI do, and prints what came back with times and ids taken out, so the modes can
// be compared with diff. Exit 1 when a mode differs from the first or a step fails.
//
//   node bench/host-runtime/parity.ts --config <bench.json> --out <dir>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Client3, Got3 } from '@gjetr-live/transport';
import { connect, loadConfig, sandbox, sleep, startHost, stopHost, until, waitReady, type Mode, type Sandbox } from './lib.ts';

const { values: a } = parseArgs({ options: { config: { type: 'string' }, out: { type: 'string' } } });
const cfg = loadConfig(a.config!);
mkdirSync(a.out!, { recursive: true });
/** A version as the mode reports it; one that matches the mode's expected version reads the same for every mode. */
const ver = (m: Mode, v: unknown) => (m.version !== undefined && v === m.version ? '<expected>' : v);
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);

async function step<T>(res: Record<string, unknown>, name: string, fn: () => Promise<T>): Promise<T | undefined> {
	try {
		const v = await fn();
		res[name] = v;
		return v;
	} catch (e) {
		res[name] = { FAILED: String(e) };
		return undefined;
	}
}

function cli(m: Mode, sb: Sandbox, args: string[]): string {
	return execFileSync(m.cmd[0]!, [...m.cmd.slice(1), ...args], { env: sb.env, cwd: sb.dir, encoding: 'utf8', timeout: 30_000 });
}

async function script(m: Mode, sb: Sandbox, link: Client3): Promise<Record<string, unknown>> {
	const r: Record<string, unknown> = {};
	const inbox: Got3[] = [];
	link.on((g) => inbox.push(g));
	r.welcome = { host: { ...link.welcome.host, version: ver(m, link.welcome.host.version) }, lines: link.welcome.snapshot.lines.map((l) => l.id) };

	const ws = (await step(r, 'workspace', async () => {
		const p = until(link, (g) => (g.header.t === 'sub.snap' && g.header.sub === 1 ? (g.body as { terms: Array<{ addr: string; agent?: string; session?: string }>; spaces: unknown[]; machines: unknown[] }) : undefined), 5000);
		link.sub(1, { kind: 'workspace' });
		const w = await p;
		if (!w) throw new Error('no snapshot');
		return { terms: w.terms.map((t) => `${t.addr}:${t.agent ?? ''}:${t.session ?? ''}`), spaces: hash(w.spaces), machines: (w.machines as Array<{ name: string }>).map((x) => x.name) };
	})) as { terms: string[] } | undefined;

	const sessions: Record<string, unknown> = {};
	let sub = 10;
	for (const t of ws?.terms.filter((x) => x.split(':')[2]) ?? []) {
		const addr = t.split(':')[0]!;
		await step(sessions, addr, async () => {
			const s = ++sub;
			const p = until(link, (g) => (g.header.sub === s && g.header.t === 'sub.snap' && (g.body as { turns: unknown[] }).turns.length ? (g.body as { sessionKey: string; turns: Array<{ id: string; prompt?: unknown; entries?: unknown[] }>; earlier: unknown }) : undefined), 8000);
			link.sub(s, { kind: 'session', addr });
			const b = await p;
			if (!b) throw new Error('no snapshot with turns');
			const e = await link.request({ t: 'session.earlier', sessionKey: b.sessionKey, before: b.turns[0]!.id, turns: 20 } as never);
			link.unsub(s);
			return { key: b.sessionKey, turns: b.turns.length, ids: hash(b.turns.map((x) => x.id)), prompts: hash(b.turns.map((x) => x.prompt)), entries: b.turns.reduce((n, x) => n + (x.entries?.length ?? 0), 0), earlier: b.earlier, earlierRep: { code: e.code ?? null, turns: (e.body as { turns?: unknown[] }).turns?.length } };
		});
	}
	r.sessions = sessions;

	await step(r, 'pending', async () => {
		const rep = await link.request({ t: 'term.pending' } as never);
		return (rep.body as { waiting: Array<{ addr: string; request: { kind: string } }> }).waiting.map((w) => `${w.addr}:${w.request.kind}`);
	});

	await step(r, 'terminal', async () => {
		const frames = new Map<number, number>();
		const off = link.onTerm((sid, _k, p) => void frames.set(sid, (frames.get(sid) ?? 0) + p.length));
		const att = until(link, (g) => (g.header.t === 'term.attached' ? (g.body as { streamId: number; addr: string }) : g.header.t === 'error' ? { error: g.body } : undefined), 5000);
		link.send('term.attach', { reqId: 'p1', addr: 't3', cols: 80, rows: 24, observe: false });
		const got = await att;
		if (!got || 'error' in got) throw new Error(`attach: ${JSON.stringify(got)}`);
		await sleep(300);
		const before = frames.get(got.streamId) ?? 0;
		// Keys typed into a fake terminal are echoed.
		link.sendTerm(got.streamId, 0, new TextEncoder().encode('parity-echo'));
		await sleep(500);
		const echoed = (frames.get(got.streamId) ?? 0) - before;
		link.send('term.detach', { streamId: got.streamId });
		off();
		return { attached: got.addr, firstBytes: before > 0, echoedBytes: echoed };
	});

	await step(r, 'call', async () => {
		type Ev = { type: string; role?: string; text?: string; state?: string; outcome?: string };
		const from = inbox.length;
		link.send('call.start', { callId: 'pc1', lineId: 'cos', media: { kind: 'webrtc', sdp: 'v=0 offer' } });
		if (!(await until(link, (g) => (g.header.t === 'call.accepted' ? true : undefined), 5000))) throw new Error('not accepted');
		link.send('call.state', { callId: 'pc1', media: 'connected' });
		const done = await until(link, (g) => (g.header.t === 'event' && (g.body as { event: Ev }).event.type === 'delegation' && (g.body as { event: Ev }).event.state === 'done' ? (g.body as { event: Ev }).event : undefined), 10_000);
		await sleep(1500);
		link.send('call.end', { callId: 'pc1' });
		if (!(await until(link, (g) => (g.header.t === 'call.ended' ? true : undefined), 5000))) throw new Error('not ended');
		const evs = inbox.slice(from).filter((g) => g.header.t === 'event').map((g) => (g.body as { event: Ev }).event);
		return { outcome: done?.outcome ?? null, events: [...new Set(evs.map((e) => e.type + (e.role ? `:${e.role}` : '')))].sort(), transcripts: evs.filter((e) => e.type === 'transcript').map((e) => `${e.role}:${(e.text ?? '').slice(0, 40)}`) };
	});

	await step(r, 'big', async () => {
		const pad = 'y'.repeat(700 * 1024);
		const p = until(link, (g) => (g.header.t === 'pong' ? (g.body as { pad?: string }) : undefined), 10_000);
		link.send('ping', { pad });
		const b = await p;
		return { echoed: b?.pad === pad };
	});

	await step(r, 'refusesBadToken', async () => {
		try {
			(await connect(sb.endpoint.replace(/#.*/, '#wrong-token'), 'parity-bad', 3000)).close();
			return false;
		} catch (e) {
			return /auth|refused|closed|4\d\d\d/i.test(String(e)) ? true : String(e);
		}
	});

	// The CLI, as the executable or the runtime with the script, against this sandbox.
	await step(r, 'cli', async () => {
		const version = cli(m, sb, ['--version']).trim();
		const paired = JSON.parse(cli(m, sb, ['pair', '--name', 'parity-phone', '--kind', 'phone', '--json'])) as { device: { name: string; kind: string }; endpoint: string };
		const port = /:(\d+)\/v1#/.exec(paired.endpoint)?.[1];
		const viaPair = await connect(paired.endpoint.replace(/ws:\/\/[^:]+:/, 'ws://127.0.0.1:'), 'parity-paired', 3000).then((l) => (l.close(), true), (e) => String(e));
		const devices = cli(m, sb, ['devices', 'ls']).trim().split('\n').map((l) => l.split('\t').slice(1, 3).join(':'));
		const status = JSON.parse(cli(m, sb, ['status', '--json'])) as Record<string, unknown>;
		const pending = cli(m, sb, ['pending', '--json']).length > 2;
		return { version: ver(m, version), paired: `${paired.device.name}:${paired.device.kind}`, portMatches: port === String(m.port), viaPair, devices, statusKeys: Object.keys(status).sort(), pending };
	});
	return r;
}

const results: Record<string, unknown> = {};
for (const m of cfg.modes) {
	const sb = sandbox(cfg, m);
	const h = startHost(cfg, m, sb);
	try {
		const { link } = await waitReady(h, sb.endpoint);
		results[m.name] = await script(m, sb, link);
		link.close('done');
	} catch (e) {
		results[m.name] = { FAILED: String(e), stderr: h.stderr().slice(-1500) };
	}
	const st = await stopHost(h);
	(results[m.name] as Record<string, unknown>).exit = { code: st.code, signal: st.signal };
	writeFileSync(join(a.out!, `parity-${m.name}.json`), JSON.stringify(results[m.name], null, 2) + '\n');
}

const [first, ...rest] = cfg.modes.map((m) => m.name);
let ok = !JSON.stringify(results).includes('FAILED');
for (const n of rest) {
	const same = JSON.stringify(results[n]) === JSON.stringify(results[first!]);
	if (!same) ok = false;
	console.log(`${n} vs ${first}: ${same ? 'same' : 'DIFFERENT (diff the parity-*.json files)'}`);
}
console.log(ok ? 'parity: ok' : 'parity: FAILED or different');
process.exit(ok ? 0 : 1);
