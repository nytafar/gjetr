// How long the running host takes to answer `session.open`, per session: the time to the first
// snapshot and to the first snapshot that carries turns. Read-only: it connects with the host-local
// token, opens each session once and closes it; it sends no prompt and answers nothing.
//
//   node scripts/time-session-open.ts                 every Claude and Codex session in the workspace
//   node scripts/time-session-open.ts t1rc asher/t15r  only these terminals
//
// A session another device has open (or had, within the host's linger) is warm; the column says
// which a run was only by its time, so run it twice a minute apart to see both.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientMessage, PROTOCOL, type HostMessage } from '@gjetr-live/protocol';
import { wsConnect } from '@gjetr-live/transport';
import { systemClock } from '../apps/host/src/clock.ts';
import { runtimeDir } from '../apps/host/src/platform.ts';

const WAIT_MS = 30_000;
const only = new Set(process.argv.slice(2));
const endpointFile = join(runtimeDir(), 'local.endpoint');
if (!existsSync(endpointFile)) throw new Error('no host running here (start `gjetr-live serve`)');

const link = await wsConnect({ after: systemClock.after, timeoutMs: 5000 })(readFileSync(endpointFile, 'utf8').trim(), { kind: 'cli', name: 'time-session-open' });
const listeners = new Set<(m: HostMessage) => void>();
link.onMessage((m) => { for (const l of [...listeners]) l(m); });
const until = <T>(pick: (m: HostMessage) => T | undefined, ms: number) =>
	new Promise<T | null>((resolve) => {
		const done = (v: T | null) => { listeners.delete(on); cancel(); resolve(v); };
		const cancel = systemClock.after(ms, () => done(null));
		const on = (m: HostMessage) => { const v = pick(m); if (v !== undefined) done(v); };
		listeners.add(on);
	});

const workspace = until((m) => (m.t === 'workspace' ? m : undefined), 10_000);
link.send(clientMessage({ t: 'hello', protocols: [PROTOCOL], app: { name: 'time-session-open', version: '0' }, features: ['workspace', 'session'] }));
const ws = await workspace;
if (!ws) throw new Error('no workspace from the host');

const terms = ws.terms.filter((t) => (only.size ? only.has(t.addr) : t.session !== undefined));
console.log(`${terms.length} sessions`);
console.log(['addr', 'agent', 'first ms', 'turns ms', 'turns', 'earlier', 'bytes'].join('\t'));
let n = 0;
for (const term of terms) {
	const reqId = `t${++n}`;
	const start = performance.now();
	let first: number | null = null;
	let sessionKey: string | null = null;
	const withTurns = until((m) => {
		if (m.t === 'error' && m.reqId === reqId) return { failed: m.message } as const;
		if (m.t !== 'session.snapshot' || (m.reqId !== reqId && m.sessionKey !== sessionKey)) return undefined;
		sessionKey = m.sessionKey;
		first ??= performance.now() - start;
		return m.turns.length ? ({ at: performance.now() - start, m } as const) : undefined;
	}, WAIT_MS);
	link.send(clientMessage({ t: 'session.open', reqId, addr: term.addr }));
	const got = await withTurns;
	const ms = (v: number | null) => (v === null ? '-' : v.toFixed(0));
	if (got && 'failed' in got) console.log([term.addr, term.session ?? '', '-', '-', '-', '-', got.failed].join('\t'));
	else console.log([term.addr, term.session ?? '', ms(first), ms(got?.at ?? null), got?.m.turns.length ?? 0, got?.m.earlier ?? '-', got ? JSON.stringify(got.m).length : 0].join('\t'));
	if (sessionKey) link.send(clientMessage({ t: 'session.close', sessionKey }));
}
link.close('bye');
process.exit(0);
