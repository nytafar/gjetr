// Commands that talk to a running host (`ask`, `status`, `pending`, `answer`) or to the local-mode app
// (`dial`, `hangup`, `toggle`, `ptt`) over its control socket.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { localControl, type LocalCommand, type LocalReply } from '@gjetr-live/client/local-control';
import { clientMessage, PROTOCOL, type ClientLink, type HostMessage, type LineInfo } from '@gjetr-live/protocol';
import { wsConnect } from '@gjetr-live/transport';
import { systemClock } from './clock.ts';
import { loadConfig } from './config.ts';
import { configDir, runtimeDir } from './platform.ts';

const TESTED_CODEX = '0.174';
import { VERSION } from './serve.ts';

function localEndpoint(): string {
	const f = join(runtimeDir(), 'local.endpoint');
	if (!existsSync(f)) throw new Error('no host running here (start `gjetr-live serve`)');
	return readFileSync(f, 'utf8').trim();
}

/** Connects with the local token and completes hello/welcome. */
async function connectHost(features?: string[]): Promise<{ link: ClientLink; welcome: Extract<HostMessage, { t: 'welcome' }>; next(pred: (m: HostMessage) => boolean, timeoutMs: number): Promise<HostMessage> }> {
	const link = await wsConnect({ after: systemClock.after, timeoutMs: 5000 })(localEndpoint(), { kind: 'cli', name: 'gjetr-live cli' });
	const waiters: Array<{ pred: (m: HostMessage) => boolean; resolve(m: HostMessage): void }> = [];
	link.onMessage((m) => {
		const i = waiters.findIndex((w) => w.pred(m));
		if (i >= 0) waiters.splice(i, 1)[0]!.resolve(m);
	});
	const next = (pred: (m: HostMessage) => boolean, timeoutMs: number) =>
		new Promise<HostMessage>((resolve, reject) => {
			const cancel = systemClock.after(timeoutMs, () => reject(new Error('no answer in time')));
			waiters.push({ pred, resolve: (m) => { cancel(); resolve(m); } });
		});
	const w = next((m) => m.t === 'welcome', 5000);
	link.send(clientMessage({ t: 'hello', protocols: [PROTOCOL], app: { name: 'gjetr-live-cli', version: VERSION }, ...(features ? { features } : {}) }));
	const welcome = (await w) as Extract<HostMessage, { t: 'welcome' }>;
	return { link, welcome, next };
}

async function ask(args: string[]): Promise<number> {
	const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { line: { type: 'string', default: 'cos' }, timeout: { type: 'string', default: '300' } } });
	const text = positionals.join(' ').trim();
	if (!text) {
		console.error('usage: gjetr-live ask [--line cos] <text>');
		return 2;
	}
	const { link, next } = await connectHost();
	const delegationId = `cli-${Date.now().toString(36)}`;
	const done = next((m) => m.t === 'event' && m.event.type === 'delegation' && m.event.delegationId === delegationId && ['done', 'question', 'failed', 'cancelled'].includes(m.event.state), Number(values.timeout) * 1000);
	const refused = next((m) => m.t === 'error', 5000).catch(() => null);
	link.send(clientMessage({ t: 'line.send', lineId: values.line!, delegationId, text }));
	const m = await Promise.race([done, refused.then((r) => r ?? new Promise<never>(() => {}))]);
	link.close('bye');
	if (m.t === 'error') {
		console.error(m.message);
		return 1;
	}
	if (m.t === 'event' && m.event.type === 'delegation') {
		console.log(m.event.text ?? '');
		return m.event.state === 'failed' || m.event.state === 'cancelled' ? 1 : 0;
	}
	return 1;
}

type Waiting = Extract<HostMessage, { t: 'term.waiting' }>['waiting'][number];

function printWaiting(w: Waiting): void {
	const r = w.request;
	const what = r.kind === 'codex-command' ? r.command : r.kind === 'permission' ? r.title : r.kind === 'question' ? (r.questions[0]?.question ?? '') : r.kind === 'plan' ? 'plan' : r.kind === 'trust' ? r.folder : r.label;
	console.log(`${w.addr}${w.name ? ` (${w.name})` : ''}  ${r.id}  ${r.kind}: ${what.split('\n')[0]}`);
	if (r.kind === 'codex-command') {
		console.log(`  cwd: ${r.cwd}${r.reason ? `\n  reason: ${r.reason}` : ''}`);
		console.log(`  decisions: ${r.decisions.join(', ')}${r.state !== 'open' ? `  (${r.state})` : ''}`);
		if (r.amendment) console.log(`  approve adds to Codex's rules (Allow always): ${r.amendment}`);
	}
	if (r.answerable.now === 'yes') console.log(`  answer: gjetr-live answer ${w.addr} ${r.id} approve|deny [--once]`);
	else console.log(`  answer in the terminal${r.answerable.why ? ` (${r.answerable.why})` : ''}`);
}

/** `pending [addr]`: what waits on an answer, through the host's engine (the same card the phone shows). */
async function pending(args: string[]): Promise<number> {
	const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
	const { link, next } = await connectHost(['session']);
	const reqId = `cli-${Date.now().toString(36)}`;
	const got = next((m) => (m.t === 'term.waiting' || m.t === 'error') && 'reqId' in m && m.reqId === reqId, 20_000);
	link.send(clientMessage({ t: 'term.pending', reqId, ...(positionals[0] ? { addr: positionals[0] } : {}) }));
	const m = await got;
	link.close('bye');
	if (m.t === 'error') {
		console.error(m.message);
		return 1;
	}
	if (m.t !== 'term.waiting') return 1;
	if (values.json) console.log(JSON.stringify(m.waiting, null, 2));
	else if (!m.waiting.length) console.log(positionals[0] ? `${positionals[0]} waits on nothing the session view can see` : 'nothing waits');
	else for (const w of m.waiting) printWaiting(w);
	return 0;
}

/**
 * `answer <addr> <requestId> approve|deny [--once]`: through the host's engine, so the request id must
 * still be the one shown, the first answer wins, approve is the lasting option unless --once, and
 * requireTap refuses it (exit 3).
 */
async function answer(args: string[]): Promise<number> {
	const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { once: { type: 'boolean' } } });
	const [addr, requestId, what] = positionals;
	if (!addr || !requestId || (what !== 'approve' && what !== 'deny')) {
		console.error('usage: gjetr-live answer <addr> <requestId> approve|deny [--once]');
		return 2;
	}
	const { link, next } = await connectHost(['session']);
	const reqId = `cli-${Date.now().toString(36)}`;
	const got = next((m) => (m.t === 'session.answered' || m.t === 'error') && 'reqId' in m && m.reqId === reqId, 30_000);
	link.send(clientMessage({ t: 'term.answer', reqId, addr, requestId, answer: what, ...(values.once ? { once: true } : {}) }));
	const m = await got;
	link.close('bye');
	if (m.t === 'error') {
		console.error(m.message);
		return m.code === 'tap-required' ? 3 : 1;
	}
	if (m.t !== 'session.answered') return 1;
	if (m.ok) {
		console.log(`sent: ${m.sent ?? what}`);
		return 0;
	}
	console.error(m.error ?? m.outcome ?? 'not sent');
	return 1;
}

function printLines(lines: LineInfo[]): void {
	for (const l of lines) console.log(`  ${l.id.padEnd(12)} ${l.state.padEnd(8)} ${l.unheard ? `${l.unheard} unheard  ` : ''}${l.title}`);
}

async function status(args: string[]): Promise<number> {
	const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
	const out: Record<string, unknown> = {};
	try {
		const { link, welcome } = await connectHost();
		link.close('bye');
		out.host = welcome.host;
		out.lines = welcome.snapshot.lines;
		out.calls = welcome.snapshot.calls;
	} catch (e) {
		out.host = null;
		out.hostError = e instanceof Error ? e.message : String(e);
	}
	const sock = join(runtimeDir(), 'local.sock');
	if (existsSync(sock)) {
		const r = await localControl(sock, { cmd: 'status' }, 3000).catch(() => null);
		out.local = r && r.ok ? { link: r.state.link, call: r.state.call } : null;
	}
	out.warnings = warnings();
	if (values.json) {
		console.log(JSON.stringify(out, null, 2));
		return out.host ? 0 : 1;
	}
	if (!out.host) {
		console.log(`host: not running (${String(out.hostError)})`);
		for (const w of out.warnings as string[]) console.log(`warning: ${w}`);
		return 1;
	}
	const h = out.host as { name: string; version: string };
	console.log(`host: ${h.name} ${h.version}`);
	printLines(out.lines as LineInfo[]);
	const calls = out.calls as Array<{ lineId: string; deviceName?: string }>;
	if (calls.length) console.log(`call: ${calls.map((c) => c.lineId).join(', ')}`);
	if (out.local !== undefined) console.log(`local mode: ${out.local ? JSON.stringify(out.local) : 'not responding'}`);
	for (const w of out.warnings as string[]) console.log(`warning: ${w}`);
	return 0;
}

/** Things that quietly change behaviour: prompt overrides and an untested Codex version. */
function warnings(): string[] {
	const out: string[] = [];
	const dir = join(configDir(), 'prompts');
	if (existsSync(dir)) {
		for (const f of readdirSync(dir)) {
			out.push(f.endsWith('.extra.md') ? `prompt ${f.replace(/\.extra\.md$/, '.md')} is extended by ${join(dir, f)}` : `prompt ${f} is overridden by ${join(dir, f)}`);
		}
	}
	try {
		const v = execFileSync(loadConfig().codex.bin, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
		if (!v.includes(TESTED_CODEX)) out.push(`Codex is ${v}; gjetr-live is tested with ${TESTED_CODEX}`);
	} catch {
		out.push('Codex not found on PATH');
	}
	return out;
}

async function local(cmd: string, args: string[]): Promise<number> {
	let c: LocalCommand;
	if (cmd === 'ptt') {
		if (args[0] !== 'down' && args[0] !== 'up') {
			console.error('usage: gjetr-live ptt down|up');
			return 2;
		}
		c = { cmd: 'ptt', down: args[0] === 'down' };
	} else if (cmd === 'hangup') c = { cmd: 'hangup' };
	else c = { cmd: cmd as 'dial' | 'toggle', ...(args[0] ? { line: args[0] } : {}) };
	const sock = join(runtimeDir(), 'local.sock');
	if (!existsSync(sock)) {
		console.error('local mode is not running (start `gjetr-live local`)');
		return 1;
	}
	const r: LocalReply = await localControl(sock, c);
	if (!r.ok) {
		console.error(r.error);
		return 1;
	}
	const call = r.state.call;
	console.log(call ? `${call.lineId}: ${call.phase}${call.muted ? ' (muted)' : ''}` : 'no call');
	return 0;
}

export async function runClientCommand(cmd: string, args: string[]): Promise<number> {
	try {
		if (cmd === 'ask') return await ask(args);
		if (cmd === 'status') return await status(args);
		if (cmd === 'pending') return await pending(args);
		if (cmd === 'answer') return await answer(args);
		return await local(cmd, args);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		return 1;
	}
}
