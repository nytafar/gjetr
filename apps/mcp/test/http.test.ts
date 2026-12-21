// What the port lets in, with no host behind it: the address it may listen on, the Host, Origin and token of a
// request, and plain JSON for clients of both protocol eras.
import { mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkConfig, type McpConfig } from '../src/config.ts';
import { startMcp } from '../src/index.ts';

const TOKEN = 'a-token-of-some-length-0123';
const base: McpConfig = { enabled: true, skipPermissions: false };
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
const LIST_2026 = { ...LIST, params: { _meta: META } };
const HEADERS_2026 = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' };

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const s of stops.splice(0)) await s();
});
async function up(config: Partial<McpConfig> = {}) {
	const logs: string[] = [];
	const run = await startMcp({
		config: { ...base, port: 0, ...config }, stateDir: mkdtempSync(join(tmpdir(), 'gjetr-mcp-')), instructions: 'x', version: '1', log: (_l, m) => void logs.push(m),
		endpoint: () => {
			throw new Error('no host running here');
		},
	});
	if (!run.ok) throw new Error(run.why);
	stops.push(run.stop);
	const send = (body: unknown, headers: Record<string, string> = {}, o: { method?: string; path?: string } = {}) =>
		new Promise<{ status: number; type: string; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
			const req = request(run.url.replace('/mcp', o.path ?? '/mcp'), { method: o.method ?? 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => {
				let text = '';
				res.on('data', (d) => (text += d));
				res.on('end', () => resolve({ status: res.statusCode!, type: String(res.headers['content-type'] ?? ''), body: text, headers: res.headers }));
			});
			req.on('error', reject);
			req.end(o.method && o.method !== 'POST' ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
		});
	return { run, send, logs };
}

describe('the address', () => {
	const no = (c: object, resolve?: (h: string) => string | null) => {
		const r = checkConfig({ ...base, ...c } as McpConfig, resolve);
		return r.ok ? null : r.why;
	};
	it('is loopback unless the config says otherwise', () => {
		expect(checkConfig(base)).toMatchObject({ ok: true, settings: { address: '127.0.0.1', port: 7422, defaultAgent: 'claude', maxMessageChars: 32_000, allowedOrigins: [], allowedHosts: ['localhost', '127.0.0.1', '[::1]', '127.0.0.1'] } });
	});
	it('needs a token or a trusted network when other machines reach it', () => {
		for (const host of ['0.0.0.0', '::', '192.0.2.4', 'fd00::1', 'box', '128.0.0.1']) expect(no({ host })).toContain('mcp.token');
		expect(no({ host: 'tailscale' }, () => '100.64.0.1')).toContain('mcp.trustNetwork');
		expect(no({ host: 'tailscale' }, () => null)).toContain('no address');
		for (const host of ['127.0.0.1', 'localhost', '::1', '127.0.0.2']) expect(no({ host })).toBeNull();
		expect(no({ host: '192.0.2.4', token: TOKEN })).toBeNull();
		expect(no({ host: '192.0.2.4', trustNetwork: true })).toBeNull();
		expect(no({ host: '0.0.0.0', token: TOKEN })).toContain('mcp.allowedHosts');
	});
	it('is not listened on with a key or value it does not know', () => {
		for (const c of [{ port: '7422' }, { trustNetwork: 'true', host: '192.0.2.4' }, { token: 'short' }, { token: '' }, { allowedHosts: ['https://mcp.example.com'] }, { allowedHosts: 'mcp.example.com' }, { alowedHosts: [] }, { maxMessageChars: 200_000 }]) expect(no(c)).toMatch(/^config\.json: mcp/);
	});
	it('never puts the token in the reason', () => expect(no({ token: 'secret word' })).not.toContain('secret word'));
});

describe('a request', () => {
	it('is answered as plain JSON in both eras', async () => {
		const { send } = await up();
		for (const r of [await send(LIST), await send(LIST_2026, HEADERS_2026)]) {
			expect(r).toMatchObject({ status: 200, type: expect.stringMatching(/^application\/json/) });
			expect(JSON.parse(r.body).result.tools).toHaveLength(5);
		}
		const hello = await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } });
		expect(hello).toMatchObject({ status: 200, type: expect.stringMatching(/^application\/json/) });
		expect(JSON.parse(hello.body).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'gjetr' }, instructions: 'x' });
		expect(hello.headers['mcp-session-id']).toBeUndefined();
		expect((await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
	});

	it('needs the token when there is one, also on loopback', async () => {
		const { send } = await up({ token: TOKEN });
		for (const authorization of [undefined, 'Bearer nope', `Basic ${TOKEN}`, `Bearer ${TOKEN}x`, 'Bearer']) {
			const r = await send(LIST, authorization ? { authorization } : {});
			expect(r).toMatchObject({ status: 401, headers: { 'www-authenticate': 'Bearer' } });
			expect(r.body).not.toContain(TOKEN);
		}
		expect((await send(LIST, { authorization: `Bearer ${TOKEN}` })).status).toBe(200);
	});

	it('is turned away with a Host or an Origin that is not allowed', async () => {
		const { send } = await up({ allowedHosts: ['mcp.example.com'], allowedOrigins: ['chat.example.com'] });
		expect((await send(LIST, { host: 'evil.example.com' })).status).toBe(403);
		expect((await send(LIST, { host: 'mcp.example.com.evil.example.com' })).status).toBe(403);
		expect((await send(LIST, { host: 'mcp.example.com' })).status).toBe(200);
		expect((await send(LIST, { host: 'MCP.example.com:443' })).status).toBe(200);
		expect((await send(LIST, { origin: 'https://evil.example.com' })).status).toBe(403);
		expect((await send(LIST, { origin: 'null' })).status).toBe(403);
		expect((await send(LIST, { origin: 'http://localhost:3000' })).status).toBe(403);
		expect((await send(LIST, { origin: 'https://chat.example.com' })).status).toBe(200);
	});

	it('is told what is wrong with it otherwise', async () => {
		const { send } = await up();
		expect((await send(null, {}, { path: '/' })).status).toBe(404);
		expect((await send(null, {}, { method: 'GET' })).status).toBe(405);
		expect((await send(null, {}, { method: 'DELETE' })).status).toBe(405);
		expect((await send('{')).status).toBe(400);
		expect((await send('x'.repeat(1024 * 1024 + 1))).status).toBe(413);
		expect((await send(LIST)).status).toBe(200);
	});

	it('that calls a tool wrongly, or while no host runs, gets a tool error', async () => {
		const { send } = await up();
		const call = async (name: string, args: object) => JSON.parse((await send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body).result;
		const r = await call('send_to_agent_session', { session: 'box/t3', message: 'go' });
		expect(r).toMatchObject({ isError: true, structuredContent: { delivery: 'not_sent', reason: 'host_unavailable' } });
		expect(JSON.parse(r.content[0].text)).toEqual(r.structuredContent);
		expect(await call('start_agent_session', { folder: '/w', message: 'go', skip_permissions: true })).toMatchObject({ isError: true });
		expect(await call('send_to_agent_session', { session: 'box/t3', message: '  ' })).toMatchObject({ isError: true });
	});
});
