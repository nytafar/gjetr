// The host with the MCP server in it, on the made-up workspace of `serve --fake`: turned on and off, what
// happens when it cannot start, the approval that workspace holds, and `gjetr mcp` beside it.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { wsConnect3 } from '@gjetr/transport';
import { DEFAULT_CONFIG, type HostConfig } from '../src/config.ts';
import { DeviceRegistry } from '../src/devices.ts';
import { keepMcp } from '../src/mcp.ts';
import { serve, type RunningHost } from '../src/serve.ts';
import { alsoClose, chat, closeAll, LIST, ownDirs, post } from './mcpWorld.ts';

afterEach(closeAll);

async function fakeHost(mcp: Partial<HostConfig['mcp']>, dir = ownDirs()): Promise<{ host: RunningHost; logs: string[]; dir: string }> {
	const logs: string[] = [];
	const host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: { ...structuredClone(DEFAULT_CONFIG), mcp: { enabled: true, skipPermissions: false, port: 0, ...mcp } }, log: (_l, m) => void logs.push(m) });
	alsoClose(() => host.stop());
	return { host, logs, dir };
}
const alive = async (url: string): Promise<boolean> => (await fetch(url.replace(/^ws/, 'http')).catch(() => null)) !== null;
const taken = async (): Promise<{ server: Server; port: number }> => {
	const server = createServer((c) => c.destroy()); // one left open would keep it from closing
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	alsoClose(() => new Promise<void>((r) => server.close(() => r())));
	return { server, port: (server.address() as { port: number }).port };
};

describe('the host with mcp.enabled', () => {
	it('answers a chat, and stops listening when the host stops', async () => {
		const { host, logs } = await fakeHost({});
		expect(host.mcp).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
		expect(logs).toContain(`mcp: listening on ${host.mcp}`);
		const { call, client } = await chat(host.mcp!);
		expect((await call('find_agent_sessions')).out.sessions.length).toBeGreaterThan(3);
		expect(client.getInstructions()).toMatch(/^Gjetr reaches the coding-agent sessions/);
		await host.stop();
		await expect(post(host.mcp!, LIST)).rejects.toThrow();
	});

	it('does not listen when it is off', async () => {
		const free = await taken();
		await new Promise<void>((r) => free.server.close(() => r()));
		const { host, logs } = await fakeHost({ enabled: false, port: free.port });
		expect(host.mcp).toBeUndefined();
		expect(logs.filter((l) => l.startsWith('mcp'))).toEqual([]);
		await expect(post(`http://127.0.0.1:${free.port}/mcp`, LIST)).rejects.toThrow('ECONNREFUSED');
	});

	it('leaves the host running when it cannot listen or may not, and says why', async () => {
		const { port } = await taken();
		for (const [mcp, why] of [[{ port }, 'EADDRINUSE'], [{ host: '0.0.0.0' }, 'mcp.trustNetwork'], [{ tokn: 'x' }, 'tokn']] as const) {
			const { host, logs } = await fakeHost(mcp as object);
			expect(host.mcp).toBeUndefined();
			expect(logs.find((l) => l.startsWith('mcp: not started: '))).toContain(why);
			expect(await alive(host.endpoints[0]!)).toBe(true);
			await host.stop();
		}
	});
});

describe('an address that is not there yet', () => {
	// 192.0.2.1 is for documentation: no machine has it.
	const config = () => ({ ...structuredClone(DEFAULT_CONFIG.mcp), enabled: true, port: 0, host: '192.0.2.1', trustNetwork: true });
	it('is tried again until it is, and the log says so once', async () => {
		const { host } = await fakeHost({ enabled: false });
		const logs: string[] = [];
		const c = config();
		const mcp = await keepMcp(c, () => `${host.endpoints[0]!}#${host.localToken}`, (_l, m) => void logs.push(m), 10);
		alsoClose(() => mcp.stop());
		expect(mcp.url()).toBeUndefined();
		await new Promise((r) => setTimeout(r, 100));
		expect(logs).toEqual([expect.stringContaining('EADDRNOTAVAIL'), 'mcp: tried again until the address is there']);
		c.host = '127.0.0.1'; // it is there now
		for (let i = 0; i < 200 && !mcp.url(); i++) await new Promise((r) => setTimeout(r, 10));
		expect((await (await chat(mcp.url()!)).call('find_agent_sessions')).isError).toBe(false);
	});
	it('is not tried after the stop', async () => {
		const logs: string[] = [];
		const c = config();
		const mcp = await keepMcp(c, () => 'ws://127.0.0.1:1#x', (_l, m) => void logs.push(m), 10);
		await mcp.stop();
		c.host = '127.0.0.1';
		await new Promise((r) => setTimeout(r, 60));
		expect(mcp.url()).toBeUndefined();
		expect(logs).toHaveLength(2);
	});
});

describe('its link to the host', () => {
	it('is its own: the command line and the MCP server do not cut each other off', async () => {
		const { host } = await fakeHost({});
		const { call } = await chat(host.mcp!);
		await call('find_agent_sessions');
		const cli = await wsConnect3(`${host.endpoints[0]!}#${host.localToken}`, { device: { kind: 'cli', name: 'gjetr cli' }, app: { name: 't', version: '1' }, caps: [] });
		let cut = '';
		void cli.closed.then((c) => (cut = c.reason || 'closed'));
		expect((await call('read_agent_session', { session: 'demo-ask' })).isError).toBe(false);
		const { client } = await chat(host.mcp!);
		await client.listTools();
		await new Promise((r) => setTimeout(r, 100));
		expect(cut).toBe('');
		cli.close();
	});
});

describe('answer_agent_request', () => {
	it('gives the lasting approval only when asked for it, and says what it allows', async () => {
		const { host, logs } = await fakeHost({});
		const { call } = await chat(host.mcp!);
		const { request } = (await call('read_agent_session', { session: 'api', wait_seconds: 5 })).out;
		const r = await call('answer_agent_request', { session: 'api', request_id: request.id, decision: 'approve_always' });
		expect(r.out).toMatchObject({ outcome: 'answered', allowed_from_now_on: request.approve_always_adds });
		expect(logs.join('\n')).toContain('acceptWithExecpolicyAmendment');
	});

	it('reads what a Codex asks, says no to what is not offered or not showing, and approves it once', async () => {
		const { host, logs } = await fakeHost({});
		const { call } = await chat(host.mcp!);
		const read = (await call('read_agent_session', { session: 'api', wait_seconds: 5 })).out;
		const codex = read.session;
		await new Promise((r) => setTimeout(r, 400)); // the row follows the card
		const { sessions } = (await call('find_agent_sessions', { state: 'blocked' })).out;
		expect(sessions.map((s: any) => s.id)).toContain(codex.id);
		expect(read.summary).toContain('is waiting on an answer');
		expect(read.request).toMatchObject({ kind: 'command', answerable: true, command: expect.any(String), decisions: expect.arrayContaining(['approve']) });
		expect(read.summary).not.toContain(read.request.command);
		expect(await call('send_to_agent_session', { session: codex.id, message: 'And lint', when: 'now' })).toMatchObject({ isError: true, out: { delivery: 'not_sent', reason: 'blocked', session: { request: { id: read.request.id } } } });
		const args = { session: codex.id, request_id: read.request.id };
		expect(await call('answer_agent_request', { ...args, request_id: 'old', decision: 'approve' })).toMatchObject({ isError: true, out: { outcome: 'not_answered', reason: 'request_gone', request: { id: read.request.id } } });
		const done = await call('answer_agent_request', { ...args, decision: 'approve' });
		expect(done).toMatchObject({ isError: false, out: { outcome: 'answered' } });
		expect(done.out.summary).toMatch(/^Approved once/);
		expect(done.out.session.request).toBeUndefined();
		expect(logs.join('\n')).toContain('(accept)');
		expect(await call('answer_agent_request', { ...args, decision: 'approve' })).toMatchObject({ isError: true, out: { outcome: 'not_answered', reason: 'request_gone' } });
		const its = (await call('read_agent_session', { session: 'demo-ask' })).out.request;
		expect(its).toMatchObject({ answerable: false });
		expect(await call('answer_agent_request', { session: 'demo-ask', request_id: its.id, decision: 'approve' })).toMatchObject({ isError: true, out: { reason: 'not_answerable' } });
	});
});

describe('a host that wants a tap', () => {
	it('is not answered for from a chat', async () => {
		const { host, dir } = await fakeHost({});
		const { token } = new DeviceRegistry(join(dir, 'devices.json')).add('phone', 'phone');
		const app = await wsConnect3(`${host.endpoints[0]!}#${token}`, { device: { kind: 'phone', name: 'test' }, app: { name: 't', version: '1' }, caps: [] });
		app.send('host.setting', { reqId: 's1', requireTap: true });
		await new Promise((r) => setTimeout(r, 100));
		app.close();
		const { call } = await chat(host.mcp!);
		const { request } = (await call('read_agent_session', { session: 'api', wait_seconds: 5 })).out;
		expect(request).toMatchObject({ answerable: false, not_answerable_because: expect.stringContaining('tap') });
		expect(await call('answer_agent_request', { session: 'api', request_id: request.id, decision: 'approve' })).toMatchObject({ isError: true, out: { outcome: 'not_answered', reason: 'tap_required' } });
		await new Promise((r) => setTimeout(r, 400)); // the row follows the card
		expect((await call('find_agent_sessions', { query: 'api' })).out.sessions.find((s: any) => s.request?.id === request.id).request.answerable).toBe(false);
	});
});

describe('gjetr mcp', () => {
	const run = (env: Record<string, string>, ...args: string[]) => {
		const p = spawn(process.execPath, [join(import.meta.dirname, '../bin/gjetr.mjs'), 'mcp', ...args], { env: { ...process.env, GJETR_RUNTIME: 'node', ...env } });
		alsoClose(() => void p.kill());
		let out = '';
		p.stdout.on('data', (d) => (out += d));
		p.stderr.on('data', (d) => (out += d));
		return { exit: new Promise<number | null>((r) => p.on('exit', r)), out: () => out, p };
	};
	it('serves the running host from its own process, whatever mcp.enabled says', async () => {
		const { dir } = await fakeHost({ enabled: false });
		const { out, p, exit } = run({ GJETR_STATE_DIR: dir }, '--port', '0');
		for (let i = 0; i < 400 && !/^mcp http/m.test(out()); i++) await new Promise((r) => setTimeout(r, 25));
		const url = /^mcp (http\S+)$/m.exec(out())![1]!;
		expect((await (await chat(url)).call('find_agent_sessions')).out.sessions.length).toBeGreaterThan(3);
		p.kill('SIGTERM');
		expect(await exit).toBe(0);
	});
	it('keeps to the same rule for the address', async () => {
		const dir = ownDirs();
		mkdirSync(join(dir, 'config'));
		writeFileSync(join(dir, 'config', 'config.json'), '{}');
		const { exit, out } = run({}, '--port', '0', '--host', '0.0.0.0');
		expect(await exit).toBe(78);
		expect(out()).toContain('mcp.token');
	});
});
