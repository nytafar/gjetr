// Design 05 phase 2, the check against a real `serve` (not part of the gate). Starts its own
// throwaway agents in temp folders, opens the native view on them over a device link and prints what came:
//   node apps/host/scripts/real-check.ts <port> <stateDir> <codexDir> <claudeDir> [codex|claude|all]
// Run the host with GJETR_LIVE_STATE_DIR=<stateDir> and GJETR_LIVE_SESSION_ONLY=<codexDir>:<claudeDir>.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientMessage, type HostMessage } from '@gjetr-live/protocol';
import { formatEndpoint, wsConnect } from '@gjetr-live/transport';
import { applyTurnPatch, type Turn } from '@gjetr-live/conversation';
import { DeviceRegistry } from '../src/devices.ts';

const [port, state, codexDir, claudeDir, which = 'all'] = process.argv.slice(2);
if (!port || !state || !codexDir || !claudeDir) throw new Error('usage: real-check <port> <stateDir> <codexDir> <claudeDir> [codex|claude|all]');
const reg = new DeviceRegistry(join(state, 'devices.json'));
const say = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);

type Body = Record<string, unknown> & { t: string };
async function connect(kind: 'phone' | 'cli', name: string) {
	// A CLI link uses the host-local token (as `gjetr-live ask` does); a phone its paired token.
	const token = kind === 'cli' ? readFileSync(join(state, '..', 'run', 'local.token'), 'utf8').trim() : reg.add(name, kind).token;
	const link = await wsConnect()(formatEndpoint(`ws://127.0.0.1:${port}/v1`, token), { kind, name });
	const inbox: HostMessage[] = [];
	const waiters: Array<{ pred: (m: HostMessage) => boolean; resolve: (m: HostMessage) => void }> = [];
	link.onMessage((m) => {
		inbox.push(m);
		for (const w of [...waiters]) if (w.pred(m)) {
			waiters.splice(waiters.indexOf(w), 1);
			w.resolve(m);
		}
	});
	const send = (b: Body) => link.send(clientMessage(b as never));
	const until = <T extends HostMessage>(pred: (m: HostMessage) => boolean, ms: number, what: string, since = 0): Promise<T> => {
		const had = inbox.slice(since).find(pred);
		if (had) return Promise.resolve(had as T);
		return new Promise((resolve, reject) => {
			const w = { pred, resolve: resolve as (m: HostMessage) => void };
			waiters.push(w);
			setTimeout(() => {
				const i = waiters.indexOf(w);
				if (i >= 0) {
					waiters.splice(i, 1);
					reject(new Error(`timeout waiting for ${what}`));
				}
			}, ms);
		});
	};
	send({ t: 'hello', protocols: [1], app: { name: 'real-check', version: '0' }, features: ['workspace', 'term', 'session', 'ui'] });
	const welcome = await until((m) => m.t === 'welcome', 10_000, 'welcome');
	return { send, until, inbox, link, welcome };
}

/** The session as a client holds it: snapshot, then patches by rev. */
function holder(c: Awaited<ReturnType<typeof connect>>) {
	let key = '';
	let rev = -1;
	const turns = new Map<string, Turn>();
	let pending: unknown = null;
	let rows: unknown[] = [];
	let gaps = 0;
	c.link.onMessage((m) => {
		if (m.t === 'session.snapshot' && (m.sessionKey === key || m.replaces === key || !key)) {
			if (m.replaces) say(`rotation ${m.replaces} -> ${m.sessionKey} (addr ${m.addr})`);
			key = m.sessionKey;
			rev = m.rev;
			turns.clear();
			for (const t of m.turns) turns.set(t.id, t);
			pending = m.pending;
			rows = m.rows;
		} else if (m.t === 'session.patch' && m.sessionKey === key) {
			if (m.rev !== rev + 1) gaps++;
			rev = m.rev;
			for (const p of m.turns ?? []) {
				const id = 'full' in p ? p.full.id : p.id;
				const next = applyTurnPatch(turns.get(id), p);
				if (next) turns.set(id, next);
			}
			for (const id of m.removed ?? []) turns.delete(id);
			if (m.pending !== undefined) pending = m.pending;
			if (m.rows) rows = m.rows;
		}
	});
	return {
		get key() { return key; },
		get rev() { return rev; },
		get gaps() { return gaps; },
		get pending() { return pending as { id: string; kind: string; command?: string; decisions?: string[]; state?: string } | null; },
		get rows() { return rows; },
		turns: () => [...turns.values()],
		last: () => [...turns.values()].at(-1),
	};
}

const text = (t: Turn | undefined) => (t?.items ?? []).filter((i) => i.t === 'text').map((i) => (i as { md: string }).md).join(' | ');
const brief = (t: Turn | undefined) => (t ? `${t.id.slice(0, 13)} prompt=${JSON.stringify(t.prompt?.text.slice(0, 50))} live=${t.live} outcome=${t.outcome ?? '-'} items=[${t.items.map((i) => i.t + (i.t === 'tools' ? `(${i.calls.map((c) => `${c.title.slice(0, 40)}:${c.status}`).join(',')})` : '')).join(' ')}] text=${JSON.stringify(text(t).slice(0, 80))}` : 'none');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll(pred: () => boolean, ms: number, what: string): Promise<void> {
	const end = Date.now() + ms;
	while (!pred()) {
		if (Date.now() > end) throw new Error(`timeout: ${what}`);
		await wait(200);
	}
}

async function codexCheck(): Promise<void> {
	say('=== managed Codex ===');
	const phone = await connect('phone', 'check-phone');
	const s = holder(phone);
	phone.send({ t: 'term.start', reqId: 's1', cwd: codexDir, agent: 'codex', name: 'gjetr-check-codex' });
	const started = await phone.until<Extract<HostMessage, { t: 'term.started' }>>((m) => (m.t === 'term.started' || m.t === 'error') && 'reqId' in m && m.reqId === 's1', 60_000, 'term.started');
	if (started.t !== 'term.started') throw new Error(`term.start: ${JSON.stringify(started)}`);
	say(`term.started ${started.addr}`);
	await wait(1500);
	phone.send({ t: 'session.open', reqId: 'o1', addr: started.addr });
	const snap = await phone.until((m) => (m.t === 'session.snapshot' && m.reqId === 'o1') || (m.t === 'error' && m.reqId === 'o1'), 20_000, 'snapshot');
	say(`open: ${JSON.stringify(snap).slice(0, 300)}`);
	phone.send({ t: 'session.prompt', reqId: 'p1', sessionKey: s.key, promptId: 'p1', text: 'Reply with just the word READY.', when: 'now' });
	say(`prompt p1: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'p1', 90_000, 'p1 answer'))}`);
	await poll(() => !s.key.endsWith(':new'), 30_000, 'rotation to the thread');
	await poll(() => s.last()?.outcome === 'completed', 120_000, 'first turn done');
	say(`turn 1: ${brief(s.last())}`);
	phone.send({ t: 'session.setting', reqId: 'm1', sessionKey: s.key, setting: 'mode', value: 'read-only', scope: 'session' });
	say(`mode read-only: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'm1', 20_000, 'setting'))}`);
	const ask = (id: string) => phone.send({
		t: 'session.prompt', reqId: id, sessionKey: s.key, promptId: id, when: 'now',
		text: 'Use your shell tool to run exactly this command once, with escalated permissions since the sandbox is read-only: echo ran >> count.txt . Do not run anything else.',
	});
	// The model may finish without asking; ask again (a turn's outcome without a request).
	const approval = async (tag: string) => {
		for (let i = 1; i <= 3; i++) {
			const before = s.turns().length;
			ask(`${tag}-${i}`);
			await poll(() => (s.pending?.kind === 'codex-command' && s.pending.state === 'open') || (s.turns().length > before && !s.last()?.live && !!s.last()?.outcome), 120_000, 'approval or turn end');
			if (s.pending?.kind === 'codex-command') return;
			say(`no approval asked (${brief(s.last())}); asking again`);
		}
		throw new Error('no approval in three turns');
	};
	await approval('p2');
	say(`pending: ${JSON.stringify(s.pending)}`);
	const ws = phone.inbox.filter((m) => m.t === 'workspace' || m.t === 'workspace.patch').flatMap((m) => ('terms' in m ? (m.terms ?? []) : [])).filter((t) => t.request).at(-1);
	say(`workspace Term.request: ${JSON.stringify(ws?.request)} on ${ws?.addr}`);
	phone.send({ t: 'session.answer', reqId: 'a1', sessionKey: s.key, requestId: s.pending!.id, answer: { t: 'codex', decision: 'accept' } });
	say(`answer: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'a1', 20_000, 'answered'))}`);
	await poll(() => s.last()?.outcome !== undefined && !s.last()?.live, 120_000, 'turn 2 done');
	say(`turn 2: ${brief(s.last())}`);
	const count = () => (existsSync(join(codexDir, 'count.txt')) ? readFileSync(join(codexDir, 'count.txt'), 'utf8').split('\n').filter(Boolean).length : 0);
	say(`count.txt lines after one approval: ${count()}`);

	say('=== "Require a tap to approve" on ===');
	phone.send({ t: 'host.setting', reqId: 'h1', requireTap: true });
	await phone.until((m) => m.t === 'host.settings' && m.requireTap, 10_000, 'host.settings on');
	await approval('p3');
	say(`pending 2: ${JSON.stringify(s.pending)}`);
	const cli = await connect('cli', 'check-cli');
	const cs = holder(cli);
	// The TUI: where the workspace shows the request (the server terminal is hidden once it runs).
	const tui = ws?.addr ?? started.addr;
	cli.send({ t: 'session.open', reqId: 'o2', addr: tui });
	await cli.until((m) => m.t === 'session.snapshot', 20_000, 'cli snapshot');
	cli.send({ t: 'session.answer', reqId: 'a2', sessionKey: cs.key, requestId: s.pending!.id, answer: { t: 'codex', decision: 'accept' } });
	say(`cli answer under requireTap: ${JSON.stringify(await cli.until((m) => 'reqId' in m && m.reqId === 'a2', 20_000, 'cli answer'))}`);
	try {
		execFileSync(join(state, 'cos-bin', 'hc'), ['keys', tui, 'enter'], { stdio: ['ignore', 'pipe', 'pipe'] });
		say(`CoS hc keys ${tui}: allowed (terminal not blocked per hc: ${execFileSync('hc', ['get', tui], { encoding: 'utf8' }).match(/"status":\{[^}]*\}/)?.[0]})`);
	} catch (e) {
		say(`CoS hc keys ${tui}: refused, exit ${(e as { status?: number }).status}: ${String((e as { stderr?: Buffer }).stderr ?? '').trim()}`);
	}
	phone.send({ t: 'term.decide', reqId: 'd1', addr: tui, requestId: s.pending!.id, decision: 'deny' });
	say(`phone term.decide deny: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'd1', 20_000, 'decide'))}`);
	phone.send({ t: 'term.decide', reqId: 'd2', addr: tui, requestId: s.pending?.id ?? 'x', decision: 'approve' });
	say(`second decide on the same request: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'd2', 20_000, 'decide 2'))}`);
	await poll(() => !s.last()?.live, 120_000, 'turn 3 done');
	say(`turn 3: ${brief(s.last())}`);
	say(`count.txt lines at the end: ${count()} (expected 1)`);
	phone.send({ t: 'host.setting', reqId: 'h2', requireTap: false });
	await phone.until((m) => m.t === 'host.settings' && !m.requireTap, 10_000, 'host.settings off');
	say(`rev ${s.rev}, rev gaps ${s.gaps}, turns ${s.turns().length}`);
	phone.send({ t: 'term.stop', reqId: 'k1', addr: tui, how: 'kill' });
	say(`stop: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'k1', 20_000, 'stop'))}`);
	cli.link.close();
	phone.link.close();
}

async function claudeCheck(): Promise<void> {
	say('=== Claude Code ===');
	const phone = await connect('phone', 'check-phone-c');
	const s = holder(phone);
	phone.send({ t: 'term.start', reqId: 's1', cwd: claudeDir, agent: 'claude', name: 'gjetr-check-claude' });
	const started = await phone.until<Extract<HostMessage, { t: 'term.started' }>>((m) => 'reqId' in m && m.reqId === 's1', 30_000, 'term.started');
	if (started.t !== 'term.started') throw new Error(`term.start: ${JSON.stringify(started)}`);
	const addr = started.addr;
	say(`term.started ${addr}`);
	// The folder-trust dialog of a new folder: the tester answers it in the throwaway terminal.
	for (let i = 0; i < 30; i++) {
		await wait(1000);
		const screen = execFileSync('hc', ['read', addr], { encoding: 'utf8' });
		if (/trust/i.test(screen) && /Yes/i.test(screen)) {
			execFileSync('hc', ['keys', addr, 'enter']);
			say('answered the folder-trust dialog in the terminal');
			break;
		}
		if (phone.inbox.some((m) => (m.t === 'workspace' || m.t === 'workspace.patch') && (m.terms ?? []).some((t) => t.addr === addr && t.session === 'claude-code'))) break;
	}
	await poll(() => phone.inbox.some((m) => (m.t === 'workspace' || m.t === 'workspace.patch') && (m.terms ?? []).some((t) => t.addr === addr && t.session === 'claude-code')), 30_000, 'Term.session claude-code');
	phone.send({ t: 'session.open', reqId: 'o1', addr });
	const snap = await phone.until((m) => 'reqId' in m && m.reqId === 'o1', 20_000, 'snapshot');
	say(`open: ${JSON.stringify(snap).slice(0, 300)}`);
	phone.send({ t: 'session.prompt', reqId: 'p1', sessionKey: s.key, promptId: 'p1', text: 'Reply with the single word: ready', when: 'now' });
	say(`prompt: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'p1', 20_000, 'p1'))}`);
	await poll(() => /ready/i.test(text(s.last())), 90_000, 'ready answer');
	say(`turn 1: ${brief(s.last())}`);
	await poll(() => !s.rows.length, 25_000, 'row landed');
	phone.send({ t: 'session.prompt', reqId: 'p2', sessionKey: s.key, promptId: 'p2', text: 'Use the Read tool on note1.txt, then note2.txt, and so on up to note6.txt, one file per step, then list the six colours.', when: 'now' });
	say(`prompt 2: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'p2', 20_000, 'p2'))}`);
	// Steer while the answer streams: the second turn is live and has text.
	await poll(() => !!s.last()?.live && /Use the Read tool/.test(s.last()?.prompt?.text ?? '') && s.last()!.items.some((i) => i.t === 'tools'), 60_000, 'turn 2 reading');
	say(`steering during: ${brief(s.last())}`);
	phone.send({ t: 'session.prompt', reqId: 'p3', sessionKey: s.key, promptId: 'p3', text: 'Also end with the word PINEAPPLE.', when: 'steer' });
	say(`steer: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'p3', 20_000, 'p3'))}`);
	say(`rows after steer: ${JSON.stringify(s.rows)}`);
	await poll(() => !s.rows.some((r) => (r as { promptId: string }).promptId === 'p3') && s.turns().some((t) => /PINEAPPLE/.test(text(t))) && !s.last()?.live, 180_000, 'steer landed, answered and done');
	await wait(2000);
	for (const t of s.turns()) say(`turn: ${brief(t)}`);
	say(`rev ${s.rev}, rev gaps ${s.gaps}`);
	phone.send({ t: 'term.stop', reqId: 'k1', addr, how: 'kill' });
	say(`stop: ${JSON.stringify(await phone.until((m) => 'reqId' in m && m.reqId === 'k1', 20_000, 'stop'))}`);
	phone.link.close();
}

try {
	if (which === 'codex' || which === 'all') await codexCheck();
	if (which === 'claude' || which === 'all') await claudeCheck();
	if (which === 'hook' || which === 'all') {
		// Read-only: what the host sees of the Claude hook on its own machine.
		const phone = await connect('phone', 'check-hook');
		phone.send({ t: 'claude.hook', reqId: 'k1', action: 'check' });
		const r = await phone.until((m) => 'reqId' in m && m.reqId === 'k1', 30_000, 'claude.hook.state');
		const { settingsPath: _s, scriptPath: _p, ...shown } = r as Record<string, unknown>;
		say(`claude.hook check: ${JSON.stringify(shown)}`);
		phone.link.close();
	}
	say('done');
	process.exit(0);
} catch (e) {
	say(`FAILED: ${e instanceof Error ? e.stack : String(e)}`);
	process.exit(1);
}
