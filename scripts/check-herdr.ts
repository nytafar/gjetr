// Real check of the herdr client features (design 04, phase 1) against a real `gjetr-live serve`
// on a spare port with a temp state dir (the systemd host is left alone), and the real hc:
// - `workspace` with spaces from herdr-app's document;
// - `term.attach` on a throwaway Claude Code terminal (started here in an empty temp folder, so no
//   real session is resized or typed into), both ways with credit;
// - `term.looking` writes `herdr.seen`, read back with `hc get`.
//   node scripts/check-herdr.ts
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { creditPayload, TermFrameKind, type HostMessage } from '@gjetr-live/protocol';
import { formatEndpoint, wsConnect3 } from '@gjetr-live/transport';

const root = join(import.meta.dirname, '..');
const say = (s: string) => console.log(s);
const port = await new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
const state = mkdtempSync(join(tmpdir(), 'gjetr-live-herdr-check-'));
const env = { ...process.env, GJETR_LIVE_STATE_DIR: state, GJETR_LIVE_RUNTIME_DIR: join(state, 'run'), GJETR_LIVE_CONFIG_DIR: join(state, 'config') };
const cli = join(root, 'apps/host/bin/gjetr-live.mjs');
const paired = JSON.parse(execFileSync('node', [cli, 'pair', '--name', 'herdr-check', '--kind', 'phone', '--host', '127.0.0.1', '--json'], { env, encoding: 'utf8' })) as { endpoint: string };
const token = decodeURIComponent(paired.endpoint.split('#')[1]!);
const host = spawn('node', [cli, 'serve', '--host', '127.0.0.1', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let hostLog = '';
host.stderr.on('data', (d: Buffer) => (hostLog += d.toString()));
await new Promise<void>((resolve, reject) => {
	host.stdout.on('data', (d: Buffer) => d.toString().includes('endpoint ') && resolve());
	host.once('exit', (c) => reject(new Error(`host exited ${c}: ${hostLog.slice(-2000)}`)));
});
say(`serve (real composition) on 127.0.0.1:${port}, state ${state}`);

const cwd = mkdtempSync(join(tmpdir(), 'gjetr-check-'));
const run = JSON.parse(execFileSync('hc', ['run', '--json', '--bg', '--no-parent', '--no-notify', '--name', `gjetr-check-${process.pid % 100000}`, '--cwd', cwd, 'claude'], { encoding: 'utf8' })) as { address?: string; terminal?: { address?: string } };
const addr = run.address ?? run.terminal?.address ?? '';
say(`throwaway Claude Code terminal ${addr} in ${cwd}`);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, what: string): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error(`timeout: ${what}`);
		await wait(50);
	}
}

let failed = false;
const check = (ok: boolean, what: string) => {
	say(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
	if (!ok) failed = true;
};

try {
	const link = await wsConnect3(formatEndpoint(`ws://127.0.0.1:${port}/v1`, token), { device: { kind: 'phone', name: 'herdr-check' }, app: { name: 'herdr-check', version: '0' }, caps: ['calls', 'subs', 'term'], timeoutMs: 20_000 });
	// Protocol 3: the shell's messages as v1's bodies, and the workspace subscription (1) as v1's workspace
	// and workspace.patch, so the checks below read one shape.
	const inbox: HostMessage[] = [];
	const frames: Array<{ streamId: number; kind: number; payload: Uint8Array }> = [];
	link.on(({ header, body }) => {
		const b = (body ?? {}) as Record<string, unknown>;
		if (header.sub === 1 && (header.t === 'sub.snap' || header.t === 'sub.patch')) inbox.push({ ...b, t: header.t === 'sub.snap' ? 'workspace' : 'workspace.patch', rev: header.rev } as unknown as HostMessage);
		else if (!header.t.startsWith('sub.') && header.t !== 'rep') inbox.push({ ...b, t: header.t } as unknown as HostMessage);
	});
	link.onTerm((streamId, kind, payload) => frames.push({ streamId, kind, payload }));
	link.sub(1, { kind: 'workspace' });
	const welcome = link.welcome;
	check(JSON.stringify(welcome.caps) === '["calls","subs","term"]', `welcome.caps ${JSON.stringify(welcome.caps)}`);
	const ws = await until(() => inbox.find((m): m is Extract<HostMessage, { t: 'workspace' }> => m.t === 'workspace' && m.terms.length > 0 && m.spaces.length > 0), 20_000, 'workspace with spaces');
	const bytes = new TextEncoder().encode(JSON.stringify(ws)).length;
	const att: Record<string, number> = {};
	for (const t of ws.terms) att[t.attention] = (att[t.attention] ?? 0) + 1;
	say(`workspace rev ${ws.rev}: ${ws.machines.length} machines (${ws.machines.map((m) => `${m.name} ${m.state}`).join(', ')}), ${ws.spaces.length} spaces, ${ws.terms.length} terms, ${(bytes / 1024).toFixed(1)} KiB`);
	say(`  spaces: ${ws.spaces.map((s) => `${s.name || '(unnamed)'} [${s.tabs.length} tabs]`).join(', ')}`);
	say(`  attention: ${JSON.stringify(att)}, agents: ${ws.terms.filter((t) => t.isAgent).length}, callable: ${ws.terms.filter((t) => t.lineId).length}, placed in a space: ${ws.terms.filter((t) => t.spaceId).length}`);
	check(ws.spaces.length > 0 && ws.terms.some((t) => t.spaceId), 'workspace has spaces from herdr-app and terms placed in them');

	// The throwaway terminal shows up (by patch) with a status once Claude reports.
	const termOf = () => {
		for (const m of [...inbox].reverse()) {
			if (m.t === 'workspace.patch') { const x = m.terms?.find((t) => t.addr === addr); if (x) return x; }
			if (m.t === 'workspace') { const x = m.terms.find((t) => t.addr === addr); if (x) return x; }
		}
		return undefined;
	};
	const mine = await until(() => { const t = termOf(); return t?.status ? t : undefined; }, 30_000, `${addr} with a status in the workspace`);
	say(`${addr} in the workspace: agent ${mine.agent}, status ${mine.status?.state}, attention ${mine.attention}, turn ${mine.turn}, lineId ${mine.lineId}`);
	check(welcome.snapshot.lines.length > 0, `lines in welcome: ${welcome.snapshot.lines.length}`);

	// Seen: looking writes herdr.seen=<turn>.
	link.send('term.looking', { addr, looking: true });
	const seen = await until(() => {
		const labels = (JSON.parse(execFileSync('hc', ['get', addr, '--json'], { encoding: 'utf8' })) as { labels?: Record<string, string> }).labels ?? {};
		return labels['herdr.seen'] !== undefined ? labels['herdr.seen'] : undefined;
	}, 10_000, 'herdr.seen label');
	say(`hc get ${addr}: herdr.seen=${seen}`);
	check(seen === String(mine.turn), `herdr.seen written from term.looking (turn ${mine.turn})`);
	// A page's request: answered by its rep.
	const rep = await link.request({ t: 'term.mark', addr, pinned: true }, 10_000);
	check(!rep.code, `term.mark answered ${rep.code ?? 'ok'}`);
	const pinned = (JSON.parse(execFileSync('hc', ['get', addr, '--json'], { encoding: 'utf8' })) as { labels?: Record<string, string> }).labels?.['herdr.pinned'];
	check(pinned === '1', `term.mark pinned → ack, hc get shows herdr.pinned=${pinned}`);

	// Attach as the active viewer at phone size; type; credit back what was written.
	link.send('term.attach', { reqId: 'a1', addr, cols: 52, rows: 30, observe: false, history: 2000 });
	const attached = await until(() => inbox.find((m): m is Extract<HostMessage, { t: 'term.attached' }> => m.t === 'term.attached'), 10_000, 'term.attached');
	say(`term.attached streamId ${attached.streamId}, automaticInput ${attached.automaticInput}, resizeNotifications ${attached.resizeNotifications}`);
	let got = 0;
	let credited = 0;
	let text = '';
	const dec = new TextDecoder();
	const pump = setInterval(() => {
		while (frames.length) {
			const f = frames.shift()!;
			if (f.streamId !== attached.streamId || f.kind !== TermFrameKind.Data) continue;
			got += f.payload.length;
			text += dec.decode(f.payload, { stream: true });
			// A client credits what it has written into its emulator.
			link.sendTerm(f.streamId, TermFrameKind.Credit, creditPayload(f.payload.length));
			credited += f.payload.length;
		}
	}, 20);
	await until(() => got > 0, 10_000, 'first paint');
	const paint = got;
	say(`first paint: ${paint} bytes`);
	const plain = () => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\s+/g, '');
	const word = 'gjetrcheck';
	link.sendTerm(attached.streamId, TermFrameKind.Data, new TextEncoder().encode(word));
	await until(() => plain().includes(word), 15_000, 'typed text drawn back');
	check(true, `typed "${word}" as DATA, drawn back by Claude Code (${got} bytes so far)`);
	// Clear the prompt again: Ctrl+U.
	link.sendTerm(attached.streamId, TermFrameKind.Data, new Uint8Array([0x15]));
	await wait(1500);
	clearInterval(pump);
	say(`stream: ${got} bytes received, ${credited} bytes credited back`);
	check(got > paint && credited === got, 'bytes flowed both ways and every byte was credited');
	link.send('term.detach', { streamId: attached.streamId });
	const closed = await until(() => inbox.find((m) => m.t === 'term.closed'), 10_000, 'term.closed');
	check(closed.t === 'term.closed' && closed.reason === 'detached', `term.closed ${JSON.stringify(closed)}`);
	link.close();
} catch (e) {
	failed = true;
	say(`FAIL ${e instanceof Error ? e.message : String(e)}`);
	say(hostLog.slice(-1500));
} finally {
	try {
		execFileSync('hc', ['kill', addr], { stdio: 'ignore' });
		execFileSync('hc', ['rm', addr], { stdio: 'ignore' });
	} catch { /* gone */ }
	host.kill('SIGTERM');
}
say(failed ? 'herdr check FAILED' : 'herdr check passed');
process.exit(failed ? 1 : 0);
