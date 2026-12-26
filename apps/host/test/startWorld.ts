// What a start needs and a host restart leaves alone: a fake hc that keeps its terminals and runs the folder
// look for real, in a home of the test's own, and Codex's App Servers.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppServer } from '@gjetr/codex';
import type { HostMessage } from '@gjetr/protocol';
import { ManagedCodex } from '../src/session/managed.ts';
import type { SessionDeps } from '../src/session/service.ts';
import { agentHost } from './agentHost.ts';

export type Started = Extract<HostMessage, { t: 'term.started' }>;
export type Term = Record<string, unknown> & { address: string; argv: string[]; state: string; labels: Record<string, string> };


/** What outlives a host: hc with its terminals, a home folder, and Codex's App Servers. */
export function world() {
	const home = realpathSync(mkdtempSync(join(tmpdir(), 'gjetr-home-')));
	mkdirSync(join(home, 'code/demo/src'), { recursive: true });
	const terms: Term[] = [];
	let hosts: Array<ReturnType<typeof agentHost>> = [];
	const dir = mkdtempSync(join(tmpdir(), 'gjetr-agent-'));
	const codex: Array<{ method: string; params: Record<string, unknown> }> = [];
	const o = { runWaits: null as null | (() => Promise<void>), refuseConnects: 0, turnFails: null as null | Error, preflight: true, runFails: null as null | Error, runs: true, neverRuns: false, listFails: null as null | Error, slow: false, dies: false, threadFails: false, labelFails: 0 };
	const tell = (type: string, terminal: string, data: unknown): void => {
		for (const h of hosts) h.herdr.apply({ kind: 'event', event: { seq: 0, type, terminal, data } });
	};
	const hc = async (method: string, p: Record<string, unknown>): Promise<unknown> => {
		if (method === 'machine.exec') {
			const [cmd, ...args] = p.argv as string[];
			// ManagedCodex's own look at the machine asks for codex, which is not there: answered as if it were.
			if (args[2] === 'sh' && args[3] === 'codex') return { stdout: Buffer.from('os=Linux\nbin=/bin/codex\nver=codex-cli 0.178.0\nlisten=1\nremote=1\ndir=/run/x\nok\n').toString('base64') };
			if (p.on === 'mac') throw new Error('unreachable');
			const r = spawnSync(cmd!, args, { env: { PATH: process.env.PATH, HOME: home }, cwd: home });
			return { code: r.status, stdout: r.stdout.toString('base64') };
		}
		if (method === 'terminal.run') {
			if (o.neverRuns) return new Promise(() => {});
			if (!o.runs) throw o.runFails!;
			const address = `${p.on ? `${String(p.on)}/` : ''}t${terms.length + 1}`;
			const t = { address, argv: p.argv, cwd: p.cwd, state: 'live', labels: p.labels ?? {}, status: null, turn: 0, title: '', pid: 1, foreground: null, name: p.name ?? null } as unknown as Term;
			terms.push(t);
			await o.runWaits?.();
			tell('created', address, t);
			if (o.runFails) throw o.runFails;
			if (o.dies) queueMicrotask(() => ((t.state = 'finished'), tell('finished', address, {})));
			return t;
		}
		if (method === 'terminal.list' && o.listFails) throw o.listFails;
		if (method === 'terminal.list') return { terminals: terms.filter((t) => !(o.slow && t.address.includes('/')) && (p.all || t.state === 'live') && Object.entries((p.labels ?? {}) as Record<string, string>).every(([k, v]) => t.labels[k] === v)) };
		if (method === 'terminal.label') {
			if ((p.labels as object)['gjetr.codex.thread' as never] && o.labelFails-- > 0) throw Object.assign(new Error('no answer'), { kind: 'timeout' });
			const t = terms.find((x) => x.address === p.terminal)!;
			t.labels = { ...t.labels, ...(p.labels as Record<string, string>) };
			tell('labels', t.address, { labels: t.labels });
		}
		if (method === 'terminal.kill') {
			const t = terms.find((x) => x.address === p.terminal)!;
			t.state = 'finished';
			tell('finished', t.address, {});
		}
		return {};
	};
	const connect = async (): Promise<AppServer> => {
		if (o.refuseConnects-- > 0) throw new Error('connect ENOENT');
		const on = new Map<string, (p: unknown) => void>();
		return {
			ended: null,
			on: (m: string, fn: (p: unknown) => void) => (on.set(m, fn), () => void on.delete(m)),
			onServerRequest: () => () => {},
			onEnd: () => () => {},
			close: () => {},
			request: async (method: string, params: Record<string, unknown>) => {
				codex.push({ method, params });
				if (method === 'thread/start' && o.threadFails) throw new Error('no thread');
				if (method === 'thread/start') return { thread: { id: 'th' } };
				if (method === 'turn/start') {
					if (o.turnFails) throw o.turnFails;
					queueMicrotask(() => on.get('turn/started')?.({ threadId: 'th' }));
				}
				if (method === 'thread/resume') return { thread: { id: 'th', turns: [], cwd: '/w', status: { type: 'idle' } }, initialTurnsPage: { data: [], nextCursor: null } };
				return {};
			},
		} as unknown as AppServer;
	};
	let ids = 0;
	const host = (deps: Partial<SessionDeps> = {}) => {
		const h: ReturnType<typeof agentHost> = agentHost({
			dir, terms: terms.filter((t) => t.state === 'live'), hc,
			deps: { connectCodex: connect, managed: new ManagedCodex({ request: (async (m: string, p: Record<string, unknown> = {}) => hc(m, p)) as never, connect, newId: () => `b${++ids}`, now: () => 0, ...(deps.permissions ? { permissions: deps.permissions } : {}) }), ...deps },
		});
		hosts = [h];
		const c = h.link();
		const start = (more: Record<string, unknown> = {}) => c.ask<Started & { code?: string; message?: unknown }>({ t: 'term.start', cwd: join(home, 'code/demo'), agent: 'claude', ...more });
		return { h, c, start };
	};
	const trust = (projects: Record<string, unknown>) => writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects }));
	return { home, dir, terms, codex, o, host, trust };
}
