// A call to an empty managed Codex (design 09, ADR-0003): the call starts its thread without a turn,
// and the thread label and the TUI follow its first turn.
import { describe, expect, it } from 'vitest';
import type { AppServer } from '@gjetr/codex';
import { hcName, ManagedCodex, type ManagedBinding } from '../src/session/managed.ts';

const micro = async (n = 30) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

/** An app-server whose notifications reach every open connection, as Codex's do for a thread it started. */
function server() {
	const rpc: string[] = [];
	const handlers = new Set<{ m: string; h: (p: any) => void }>();
	let threads = 0;
	const connect = async (): Promise<AppServer> =>
		({
			ended: false,
			async request(method: string, p: Record<string, unknown>) {
				rpc.push(`${method}${p.threadId ? ` ${String(p.threadId)}` : ''}`);
				if (method === 'thread/start') return { thread: { id: `th${++threads}` } };
				return {};
			},
			on(m: string, h: (p: any) => void) {
				const e = { m, h };
				handlers.add(e);
				return () => handlers.delete(e);
			},
			onEnd() {},
			close() {},
		}) as unknown as AppServer;
	const notify = (m: string, p: unknown) => {
		for (const e of [...handlers]) if (e.m === m) e.h(p);
	};
	return { rpc, connect, notify };
}

function setup() {
	const s = server();
	const hc: string[] = [];
	const runs: string[] = [];
	const request = async <T>(method: string, p?: Record<string, unknown>): Promise<T> => {
		if (method === 'terminal.run') runs.push(String(p?.name));
		hc.push(method === 'terminal.label' ? `label ${String(p?.terminal)} ${JSON.stringify(p?.labels)}` : `${method} ${JSON.stringify(p?.labels ?? {})}`);
		return (method === 'terminal.run' ? { address: 't9' } : {}) as T;
	};
	const m = new ManagedCodex({ request, connect: s.connect, newId: () => 'x', now: () => 0 });
	const b: ManagedBinding = { bindingId: 'b1', gen: 1, sock: '/s/b1.sock', bin: '/bin/codex', version: '0.178.0', scope: 'space:sp1', thread: null, server: 't5', tui: null, name: null, cwd: '/w/app', local: true };
	return { ...s, hc, runs, m, b };
}

describe('ManagedCodex.threadForCall', () => {
	it('starts the thread without a turn, and gives the same one while it has none', async () => {
		const t = setup();
		const th = await t.m.threadForCall(t.b);
		expect(th).toBe('th1');
		expect(await t.m.threadForCall(t.b)).toBe('th1');
		expect(t.rpc).toEqual(['thread/start']);
		expect(t.hc).toEqual(['label t5 {"gjetr.codex.first":"th1"}']);
	});

	it('labels the thread and starts the TUI, joined to the server, at its first turn', async () => {
		const t = setup();
		await t.m.threadForCall(t.b);
		t.notify('turn/started', { threadId: 'other' });
		await micro();
		expect(t.hc).toHaveLength(1);
		t.notify('turn/started', { threadId: 'th1' });
		await micro();
		expect(t.hc[1]).toBe('label t5 {"gjetr.codex.thread":"th1"}');
		const tui = JSON.parse(t.hc[2]!.slice('terminal.run '.length));
		expect(t.runs[0]).toBe('app-b1');
		expect(tui).toMatchObject({ 'gjetr.codex.role': 'tui', 'gjetr.codex.thread': 'th1', 'gjetr.codex.server': 't5', 'herdr.space': 'sp1' });
	});

	it('a first message typed before anyone spoke goes on the call\'s thread, not a new one', async () => {
		const t = setup();
		await t.m.threadForCall(t.b);
		const r = await t.m.first(t.b, 'hello', 'c1');
		expect(r).toEqual({ threadId: 'th1', tui: null });
		expect(t.rpc).toEqual(['thread/start', 'turn/start th1']);
	});

	it('says the next message in the thread that may have taken the first, not in another', async () => {
		const t = setup();
		const connect = async () => {
			const as = await t.connect();
			const request = as.request.bind(as);
			let fails = t.rpc.length === 0;
			return Object.assign(as, { request: async (m: string, p: never) => { const r = await request(m, p); if (m === 'turn/start') { if (fails) { fails = false; throw new Error('timeout: turn/start'); } queueMicrotask(() => t.notify('turn/started', { threadId: 'th1' })); } return r; } }) as never;
		};
		const m = new ManagedCodex({ request: (async () => ({ address: 't9' })) as never, connect, newId: () => 'x', now: () => 0 });
		await expect(m.first(t.b, 'one', 'c1')).rejects.toThrow('timeout');
		expect(await m.first(t.b, 'two', 'c2')).toMatchObject({ threadId: 'th1' });
		expect(t.rpc).toEqual(['thread/start', 'turn/start th1', 'turn/start th1']);
	});

	it('a session that has a thread is left as it is', async () => {
		const t = setup();
		expect(await t.m.threadForCall({ ...t.b, thread: 'old' })).toBe('old');
		expect(t.rpc).toEqual([]);
	});
});

describe('hcName', () => {
	it('gives a name hc takes, so the TUI is started', () => {
		expect(hcName('Gjetr chief', 32)).toBe('gjetr-chief');
		expect(hcName('Pernille Ødegård', 32)).toBe('pernille-degard');
		expect(hcName('  --  ', 32)).toBe('');
		expect(hcName('t7', 32)).toBe('a-t7');
		expect(hcName('a'.repeat(40), 32)).toHaveLength(32);
	});
});
