// Real check of Codex approvals through the host (design 05 §7 and §11): a real `gjetr-live serve` on a
// spare port with a temp state dir (the systemd host is left alone, the native view limited to the temp folder), a
// throwaway managed Codex App Server in a herdr terminal in a temp folder, with a scratch CODEX_HOME
// whose only provider is a local Responses stub (no account, nothing written to the real Codex home):
// - `gjetr-live pending` shows the request with "Always allow" and the rule it adds;
// - `gjetr-live answer … approve` sends the lasting option (the exec policy amendment): the command
//   runs once, the rule lands in the scratch CODEX_HOME, and the same command then runs without asking;
// - with "Require a tap to approve" set from a paired phone, `answer` is refused (exit 3);
// - `gjetr-live answer … deny` on 0.174 sends decline: nothing runs, the turn goes on.
//   node scripts/check-approvals.ts
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { connectAppServer, type AppServer } from '@gjetr-live/codex';
import { clientMessage, type HostMessage } from '@gjetr-live/protocol';
import { formatEndpoint, wsConnect } from '@gjetr-live/transport';
import { systemClock } from '../apps/host/src/clock.ts';
import { unixSocketChannel } from '../apps/host/src/session/codexSocket.ts';
import { startStub, stubConfig } from './lib/responsesStub.ts';

const root = join(import.meta.dirname, '..');
const say = (s: string) => console.log(s);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, what: string): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error(`timeout: ${what}`);
		await wait(100);
	}
}
let failed = false;
const check = (ok: boolean, what: string) => {
	say(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
	if (!ok) failed = true;
};

// The rig: work folder, scratch Codex home, stub.
const rig = mkdtempSync(join(tmpdir(), 'gjl-check-'));
const work = join(rig, 'work');
const home = join(rig, 'codex-home');
const count = join(rig, 'count');
mkdirSync(work);
mkdirSync(home);
writeFileSync(count, '');
const stub = await startStub(count);
writeFileSync(join(home, 'config.toml'), stubConfig(stub.url, work));
const runs = (label: string) => readFileSync(count, 'utf8').split('\n').filter((l) => l === label).length;
const rules = () => (existsSync(join(home, 'rules/default.rules')) ? readFileSync(join(home, 'rules/default.rules'), 'utf8') : '');

// The host.
const port = await new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
const state = join(rig, 'state');
const env = { ...process.env, GJETR_LIVE_STATE_DIR: state, GJETR_LIVE_RUNTIME_DIR: join(state, 'run'), GJETR_LIVE_CONFIG_DIR: join(state, 'config'), GJETR_LIVE_SESSION_ONLY: work };
const cli = join(root, 'apps/host/bin/gjetr-live.mjs');
const gl = (...args: string[]) => spawnSync('node', [cli, ...args], { env, encoding: 'utf8', timeout: 60_000 });
const paired = JSON.parse(execFileSync('node', [cli, 'pair', '--name', 'approvals-check', '--kind', 'phone', '--host', '127.0.0.1', '--json'], { env, encoding: 'utf8' })) as { endpoint: string };
const token = decodeURIComponent(paired.endpoint.split('#')[1]!);
const host = spawn('node', [cli, 'serve', '--host', '127.0.0.1', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let hostLog = '';
host.stderr.on('data', (d: Buffer) => (hostLog += d.toString()));
await new Promise<void>((resolve, reject) => {
	host.stdout.on('data', (d: Buffer) => d.toString().includes('endpoint ') && resolve());
	host.once('exit', (c) => reject(new Error(`host exited ${c}: ${hostLog.slice(-2000)}`)));
});
say(`serve on 127.0.0.1:${port}, state ${state}`);

// The managed Codex: an App Server in a herdr terminal, labelled as ManagedCodex labels its own.
const bindingId = randomUUID();
const sock = join(rig, 's.sock');
const codex = execFileSync('sh', ['-c', 'command -v codex'], { encoding: 'utf8' }).trim();
const version = execFileSync(codex, ['--version'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' }).trim();
const labels = { 'gjetr.codex': bindingId, 'gjetr.codex.role': 'server', 'gjetr.codex.scope': `cwd:${work}`, 'gjetr.codex.gen': '1', 'gjetr.codex.sock': sock, 'gjetr.codex.bin': codex, 'gjetr.codex.ver': version.split(' ').at(-1)! };
const run = JSON.parse(execFileSync('hc', [
	'run', '--json', '--bg', '--no-parent', '--no-notify', '--name', `gjl-check-${process.pid % 100000}`, '--cwd', work,
	...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
	'env', `CODEX_HOME=${home}`, codex, 'app-server', '--listen', `unix://${sock}`,
], { encoding: 'utf8' })) as { address?: string; terminal?: { address?: string } };
const addr = run.address ?? run.terminal?.address ?? '';
say(`${version}: throwaway App Server ${addr} in ${work}`);

let as: AppServer | null = null;
try {
	await until(() => existsSync(sock), 20_000, 'the App Server socket');
	// Our own client starts the thread and the turns (as the phone's first message would), and watches.
	as = await connectAppServer(() => unixSocketChannel(sock), { client: { name: 'approvals-check', version: '0' }, clock: systemClock, unhandled: 'leave' });
	const completed = new Map<string, string>();
	as.on('turn/completed', (p: { turn?: { id?: string; status?: string } }) => p.turn?.id && completed.set(p.turn.id, String(p.turn.status)));
	const items: Array<Record<string, unknown>> = [];
	as.on('item/completed', (p: { item?: Record<string, unknown> }) => p.item && items.push(p.item));
	const { thread } = await as.request<{ thread: { id: string } }>('thread/start', { cwd: work }, { timeoutMs: 30_000 });
	execFileSync('hc', ['label', addr, `gjetr.codex.thread=${thread.id}`]);
	const turn = async (label: string) => (await as!.request<{ turn: { id: string } }>('turn/start', { threadId: thread.id, input: [{ type: 'text', text: `run ${label}`, text_elements: [] }], approvalPolicy: 'untrusted' }, { timeoutMs: 30_000 })).turn.id;
	type Waiting = Array<{ addr: string; request: { id: string; kind: string; decisions?: string[]; amendment?: string; command?: string } }>;
	const pending = async (label: string): Promise<Waiting[number]> =>
		until(() => {
			const r = gl('pending', addr, '--json');
			if (r.status !== 0) return null;
			const w = JSON.parse(r.stdout) as Waiting;
			return w.find((x) => x.request.command?.includes(` ${label} `)) ?? null;
		}, 30_000, `gjetr-live pending shows ${label}`);

	// 1. approve: the lasting option.
	const t1 = await turn('amend');
	const p1 = await pending('amend');
	say(`pending: ${p1.request.id} ${p1.request.kind} decisions=${JSON.stringify(p1.request.decisions)} amendment=${p1.request.amendment}`);
	check(p1.request.decisions?.includes('acceptWithExecpolicyAmendment') === true && !!p1.request.amendment, 'the card offers Allow always with the rule it adds');
	const a1 = gl('answer', addr, p1.request.id, 'approve');
	say(`gjetr-live answer approve: exit ${a1.status} ${a1.stdout.trim()}${a1.stderr.trim()}`);
	check(a1.status === 0 && a1.stdout.includes('Allow always (acceptWithExecpolicyAmendment)'), 'approve went as the lasting option');
	await until(() => completed.get(t1), 30_000, 'the amend turn');
	check(runs('amend') >= 1 && items.some((i) => i.type === 'commandExecution' && String(i.command).includes(' amend ') && i.status === 'completed'), `the command ran (${runs('amend')}x in the turn)`);
	const rule = rules();
	say(`rules written to CODEX_HOME/rules/default.rules: ${rule.trim().replaceAll(rig, '<rig>')}`);
	check(rule.includes('prefix_rule(') && rule.includes('echo amend >>'), 'Codex wrote the amendment as a prefix_rule in its rules file');
	const before = runs('amend');
	const t1b = await turn('amend');
	await until(() => completed.get(t1b), 30_000, 'the amend turn again');
	const again = gl('pending', addr, '--json');
	check(runs('amend') > before && (JSON.parse(again.stdout) as Waiting).length === 0, 'the same command ran again without a request');
	const stale = gl('answer', addr, p1.request.id, 'approve');
	check(stale.status === 1 && /Allerede besvart/.test(stale.stderr), `a second answer to the same request is refused (${stale.stderr.trim()})`);

	// 2. "Require a tap" on (set from the paired phone): the CLI is refused.
	const t2 = await turn('deny');
	const p2 = await pending('deny');
	const phone = await wsConnect()(formatEndpoint(`ws://127.0.0.1:${port}/v1`, token), { kind: 'phone', name: 'approvals-check' });
	const inbox: HostMessage[] = [];
	phone.onMessage((m) => inbox.push(m));
	phone.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 'approvals-check', version: '0' }, features: ['session'] }));
	await until(() => inbox.find((m) => m.t === 'welcome'), 20_000, 'welcome');
	const setTap = async (requireTap: boolean, reqId: string) => {
		phone.send(clientMessage({ t: 'host.setting', reqId, requireTap }));
		await until(() => inbox.find((m) => m.t === 'ack' && m.reqId === reqId), 10_000, `host.setting ${requireTap}`);
	};
	await setTap(true, 's1');
	const refused = gl('answer', addr, p2.request.id, 'deny');
	check(refused.status === 3, `with requireTap on, gjetr-live answer is refused (exit ${refused.status}: ${refused.stderr.trim()})`);
	// CoS's hc (the wrapper this host wrote): hc says the server terminal is not blocked, the host's card says it waits.
	const cosHc = join(state, 'cos-bin/hc');
	const keys = spawnSync(cosHc, ['--json', 'keys', addr, 'esc'], { env, encoding: 'utf8', timeout: 60_000 });
	check(keys.status === 3 && /is waiting on an answer/.test(keys.stderr), `CoS's hc refuses keys to it (exit ${keys.status}: ${keys.stderr.trim()})`);
	const exec = spawnSync(cosHc, ['exec', 'true'], { env, encoding: 'utf8', timeout: 60_000 });
	check(exec.status === 3, `CoS's hc refuses exec while the setting is on (exit ${exec.status})`);
	await setTap(false, 's2');
	phone.close('bye');

	// 3. deny on 0.174: decline.
	const a2 = gl('answer', addr, p2.request.id, 'deny');
	say(`gjetr-live answer deny: exit ${a2.status} ${a2.stdout.trim()}${a2.stderr.trim()}`);
	check(a2.status === 0 && a2.stdout.includes('Deny (decline)'), 'deny went as decline');
	const done = await until(() => completed.get(t2), 30_000, 'the deny turn');
	const declined = items.find((i) => i.type === 'commandExecution' && String(i.command).includes(' deny '));
	check(runs('deny') === 0 && declined?.status === 'declined' && done === 'completed', `nothing ran, the item is ${String(declined?.status)}, the turn ${done}`);
} catch (e) {
	failed = true;
	say(`FAIL ${e instanceof Error ? e.message : String(e)}`);
	say(hostLog.slice(-3000));
} finally {
	as?.close();
	spawnSync('hc', ['kill', addr]);
	spawnSync('hc', ['rm', addr]);
	host.kill('SIGTERM');
	await new Promise((r) => host.once('exit', r));
	stub.close();
	rmSync(rig, { recursive: true, force: true });
}
say(failed ? 'FAILED' : 'all checks passed');
process.exit(failed ? 1 : 0);
