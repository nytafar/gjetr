// How long a host takes to answer a session subscription, per session: the time to the first snapshot, to the
// first snapshot that carries turns (a long transcript's tail), and to the snapshot that has the whole
// session (`earlier` a number: the file read from its start). Read-only: it opens each session once and
// closes it; it sends no prompt and answers nothing.
//
//   node scripts/time-session-open.ts                 every Claude and Codex session in the workspace
//   node scripts/time-session-open.ts t1rc asher/t15r  only these terminals
//   node scripts/time-session-open.ts --endpoint 'ws://127.0.0.1:4711/v1#<token>' [addr ...]
//
// Without --endpoint it connects to the host running here, with the host-local token (its runtime dir,
// which GJETR_LIVE_RUNTIME_DIR moves).
//
// A session another device has open (or had, within the host's linger) is warm; the column says
// which a run was only by its time, so run it twice a minute apart to see both.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Term } from '@gjetr-live/protocol';
import { wsConnect3, type Got3 } from '@gjetr-live/transport';
import { systemClock } from '../apps/host/src/clock.ts';
import { runtimeDir } from '../apps/host/src/platform.ts';

const WAIT_MS = 30_000;
const args = process.argv.slice(2);
const at = args.indexOf('--endpoint');
const given = at >= 0 ? args.splice(at, 2)[1] : undefined;
const only = new Set(args);
const endpointFile = join(runtimeDir(), 'local.endpoint');
if (!given && !existsSync(endpointFile)) throw new Error('no host running here (start `gjetr-live serve`, or pass --endpoint)');

// Protocol 3: the workspace and each session are subscriptions; a session's body is opened here as the page does.
const link = await wsConnect3(given ?? readFileSync(endpointFile, 'utf8').trim(), {
	device: { kind: given ? 'phone' : 'cli', name: 'time-session-open' }, app: { name: 'time-session-open', version: '0' }, caps: ['calls', 'subs'],
	after: systemClock.after, timeoutMs: 5000,
});
const until = <T>(pick: (m: Got3) => T | undefined, ms: number) =>
	new Promise<T | null>((resolve) => {
		const done = (v: T | null) => { off(); cancel(); resolve(v); };
		const cancel = systemClock.after(ms, () => done(null));
		const off = link.on((m) => { const v = pick(m); if (v !== undefined) done(v); });
	});

type Snap = { sessionKey: string; turns: unknown[]; earlier: number | 'unknown' };
const workspace = until((m) => (m.header.t === 'sub.snap' && m.header.sub === 1 ? (m.body as { terms: Term[] }) : undefined), 10_000);
link.sub(1, { kind: 'workspace' });
const ws = await workspace;
if (!ws) throw new Error('no workspace from the host');

const terms = ws.terms.filter((t) => (only.size ? only.has(t.addr) : t.session !== undefined));
console.log(`${terms.length} sessions`);
console.log(['addr', 'agent', 'first ms', 'turns ms', 'turns', 'earlier', 'bytes', 'whole ms', 'earlier then'].join('\t'));
let n = 1;
for (const term of terms) {
	const sub = ++n;
	const start = performance.now();
	let first: number | null = null;
	// The whole session: the first snapshot or patch that counts the earlier turns.
	let whole: { at: number; earlier: number } | null = null;
	const mine = (m: Got3) => m.header.sub === sub;
	const counted = until((m) => {
		const earlier = (m.body as { earlier?: unknown } | undefined)?.earlier;
		if (!mine(m) || (m.header.t !== 'sub.snap' && m.header.t !== 'sub.patch') || typeof earlier !== 'number') return undefined;
		return (whole = { at: performance.now() - start, earlier });
	}, WAIT_MS);
	const withTurns = until((m) => {
		if (!mine(m)) return undefined;
		if (m.header.t === 'sub.end') return { failed: String((m.body as { message?: unknown } | undefined)?.message ?? m.header.code) } as const;
		if (m.header.t !== 'sub.snap') return undefined;
		const b = m.body as Snap;
		first ??= performance.now() - start;
		if (typeof b.earlier === 'number') whole ??= { at: performance.now() - start, earlier: b.earlier };
		return b.turns.length ? ({ at: performance.now() - start, m: b } as const) : undefined;
	}, WAIT_MS);
	link.sub(sub, { kind: 'session', addr: term.addr });
	const got = await withTurns;
	const ms = (v: number | null) => (v === null ? '-' : v.toFixed(0));
	if (got && 'failed' in got) console.log([term.addr, term.session ?? '', '-', '-', '-', '-', got.failed].join('\t'));
	else {
		// Opened on its tail: wait for the read of the whole file.
		if (got && got.m.earlier === 'unknown' && !whole) await counted;
		const settled = whole as { at: number; earlier: number } | null;
		console.log([term.addr, term.session ?? '', ms(first), ms(got?.at ?? null), got?.m.turns.length ?? 0, got?.m.earlier ?? '-', got ? JSON.stringify(got.m).length : 0, got?.m.earlier === 'unknown' ? ms(settled?.at ?? null) : '=', settled?.earlier ?? '-'].join('\t'));
	}
	link.unsub(sub);
}
link.close('bye');
process.exit(0);
