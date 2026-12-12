// Records real Codex App Server command approvals answered three ways: the lasting
// `acceptWithExecpolicyAmendment` (then the same command again, which should run without asking),
// `decline` and `cancel`. A throwaway App Server in a temp folder with a scratch CODEX_HOME whose
// only provider is a local Responses stub: no account, nothing written to the real Codex home.
//   node scripts/record-approvals.ts [--codex /path/to/codex] [--out fixtures/conversation/codex/approvals-0.174]
// Writes messages.jsonl ({ t, client, epoch, dir, msg }, paths rewritten to /rig) and results.json.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connectAppServer, type AppServer, type MessageChannel } from '@gjetr-live/codex';
import { systemClock } from '../apps/host/src/clock.ts';
import { unixSocketChannel } from '../apps/host/src/session/codexSocket.ts';
import { startStub, stubConfig } from './lib/responsesStub.ts';

const { values } = parseArgs({ options: { codex: { type: 'string', default: 'codex' }, out: { type: 'string' }, keep: { type: 'boolean' } } });
const root = join(import.meta.dirname, '..');
const rig = mkdtempSync(join(tmpdir(), 'gjl-approvals-'));
const home = join(rig, 'codex-home');
const work = join(rig, 'work');
const count = join(rig, 'count');
mkdirSync(home, { recursive: true });
mkdirSync(work, { recursive: true });
writeFileSync(count, '');
const stub = await startStub(count);
writeFileSync(join(home, 'config.toml'), stubConfig(stub.url, work));
const version = execFileSync(values.codex!, ['--version'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' }).trim();
const say = (s: string) => console.log(s);
say(`${version}, rig ${rig}`);

const sock = join(rig, 's.sock');
const server = spawn(values.codex!, ['app-server', '--listen', `unix://${sock}`], { cwd: work, env: { ...process.env, CODEX_HOME: home }, stdio: ['ignore', 'ignore', 'pipe'] });
let serverErr = '';
server.stderr.on('data', (d: Buffer) => (serverErr += d.toString()));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 100 && !existsSync(sock); i++) await wait(100);

const lines: string[] = [];
const t0 = Date.now();
let epoch = 0;
const rec = (dir: string, text: string) => lines.push(JSON.stringify({ t: Date.now() - t0, client: 'gjetr', epoch, dir, msg: JSON.parse(text) }));
const recorded = async (): Promise<MessageChannel> => {
	const ch = await unixSocketChannel(sock);
	return {
		send(text) {
			rec('out', text);
			return ch.send(text);
		},
		onMessage(h) {
			ch.onMessage((text) => {
				rec('in', text);
				h(text);
			});
		},
		onEnd: (h) => ch.onEnd(h),
		close: () => ch.close(),
	};
};

type Req = { id: number | string; method: string; params: Record<string, unknown> };
const results: Record<string, unknown> = { version };
let as: AppServer | null = null;
try {
	epoch = 1;
	as = await connectAppServer(recorded, { client: { name: 'gjetr-live-record', version: '0' }, clock: systemClock, unhandled: 'leave' });
	const requests: Req[] = [];
	as.onServerRequest((r) => {
		requests.push(r as Req);
		return undefined;
	});
	const completed = new Set<string>();
	as.on('turn/completed', (p: { turn?: { id?: string; status?: string } }) => p.turn?.id && completed.add(`${p.turn.id}:${p.turn.status}`));
	const items: Array<Record<string, unknown>> = [];
	as.on('item/completed', (p: { item?: Record<string, unknown> }) => p.item && items.push(p.item));
	const { thread } = await as.request<{ thread: { id: string } }>('thread/start', { cwd: work }, { timeoutMs: 30_000 });
	const until = async <T>(f: () => T | undefined, what: string, ms = 30_000): Promise<T> => {
		const end = Date.now() + ms;
		for (;;) {
			const v = f();
			if (v !== undefined) return v;
			if (Date.now() > end) throw new Error(`timeout: ${what}\n${serverErr.slice(-2000)}`);
			await wait(50);
		}
	};
	const turn = async (label: string) => {
		const r = await as!.request<{ turn: { id: string } }>('turn/start', { threadId: thread.id, input: [{ type: 'text', text: `run ${label}`, text_elements: [] }], approvalPolicy: 'untrusted' }, { timeoutMs: 30_000 });
		return r.turn.id;
	};
	const doneOf = (turnId: string) => until(() => [...completed].find((c) => c.startsWith(`${turnId}:`)), `turn ${turnId} completed`);
	const runs = () => readFileSync(count, 'utf8').split('\n').filter(Boolean);
	const rulesNow = () => {
		const out: Record<string, string> = {};
		const walk = (dir: string, rel: string) => {
			if (!existsSync(dir)) return;
			for (const n of readdirSync(dir, { withFileTypes: true })) {
				if (n.isDirectory()) walk(join(dir, n.name), `${rel}${n.name}/`);
				else if (n.name.endsWith('.rules')) out[`${rel}${n.name}`] = readFileSync(join(dir, n.name), 'utf8');
			}
		};
		walk(home, 'CODEX_HOME/');
		walk(join(work, '.codex'), 'work/.codex/');
		return out;
	};

	// 1. The lasting answer: the amendment Codex offered, in its tagged shape.
	const before = rulesNow();
	const t1 = await turn('amend');
	const r1 = await until(() => requests.find((r) => r.params.turnId === t1), 'approval for amend');
	const offered = r1.params.availableDecisions as unknown[];
	const amendment = offered.find((d): d is { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } } => typeof d === 'object' && d !== null && 'acceptWithExecpolicyAmendment' in d);
	if (!amendment) throw new Error(`no amendment offered: ${JSON.stringify(offered)}`);
	as.reply(r1.id, { decision: amendment });
	await doneOf(t1);
	const after = rulesNow();
	const added = Object.fromEntries(Object.entries(after).filter(([k, v]) => before[k] !== v).map(([k, v]) => [k, v.slice((before[k] ?? '').length)]));
	results.amend = { offered, runs: runs().filter((l) => l === 'amend').length, rulesAdded: added, status: items.find((i) => i.type === 'commandExecution' && String(i.command).includes('amend'))?.status };
	say(`amend: offered ${JSON.stringify(offered)}`);
	say(`amend: ran ${String((results.amend as { runs: number }).runs)}x, rules written ${JSON.stringify(added)}`);

	// 1b. The same command again: the rule should let it run without a request.
	const asked = requests.length;
	const t1b = await turn('amend');
	await doneOf(t1b);
	results.amendAgain = { asked: requests.length - asked, runs: runs().filter((l) => l === 'amend').length };
	say(`amend again: ${requests.length - asked} new requests, ran ${String((results.amendAgain as { runs: number }).runs)}x in all`);

	// 2. decline (not in availableDecisions on 0.174) and 3. cancel.
	for (const [label, decision] of [['deny', 'decline'], ['cancel', 'cancel']] as const) {
		const t = await turn(label);
		const r = await until(() => requests.find((x) => x.params.turnId === t), `approval for ${label}`);
		as.reply(r.id, { decision });
		const done = await doneOf(t);
		const item = items.find((i) => i.type === 'commandExecution' && String(i.command).includes(` ${label} `));
		results[decision] = { offered: r.params.availableDecisions, runs: runs().filter((l) => l === label).length, item: item?.status ?? null, turn: done.split(':')[1] };
		say(`${decision}: ran ${String((results[decision] as { runs: number }).runs)}x, item ${String(item?.status)}, turn ${done.split(':')[1]}`);
	}
} finally {
	as?.close();
	server.kill('SIGTERM');
	stub.close();
}

// Scratch paths to /rig, the home folder to /home/user, the machine to rig-host, the install id to zeros.
const rewrite = (s: string) =>
	s.split(rig).join('/rig').split(process.env.HOME ?? '/nonexistent').join('/home/user')
		.replace(new RegExp(`"serverName":"${hostname()}"`, 'g'), '"serverName":"rig-host"')
		.replace(/"installationId":"[^"]*"/g, '"installationId":"00000000-0000-4000-8000-000000000000"');
if (values.out) {
	const out = join(root, values.out);
	mkdirSync(out, { recursive: true });
	writeFileSync(join(out, 'messages.jsonl'), lines.map(rewrite).join('\n') + '\n');
	writeFileSync(join(out, 'results.json'), rewrite(JSON.stringify(results, null, 2)) + '\n');
	say(`wrote ${out}`);
}
say(JSON.stringify(results, null, 2));
if (!values.keep) rmSync(rig, { recursive: true, force: true });
