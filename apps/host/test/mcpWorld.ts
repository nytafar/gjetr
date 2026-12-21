// The MCP server over a real host: the session service on a fake hc (agentHost.ts), served on a socket as
// protocol 3, and chats as real MCP clients over HTTP. The fake clock runs by itself here, some ten times as
// fast as the wall's, so the waits of both servers pass together.
import { mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { echoTargets, fakeVoiceProvider } from '@gjetr/engine/testing';
import { startMcp, type McpConfig } from '@gjetr/mcp';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { herdrFeatures } from '../src/herdr/front.ts';
import { serve, type RunningHost } from '../src/serve.ts';
import type { agentHost } from './agentHost.ts';

export type Era = '2025' | '2026';
export type Out = Record<string, any> & { summary: string };
export interface Said {
	out: Out;
	isError: boolean;
}

/** Folders of its own for a host, so that no test reads or writes the ones of a host that runs here. */
export function ownDirs(): string {
	const dir = mkdtempSync(join(tmpdir(), 'gjetr-mcp-'));
	process.env.GJETR_STATE_DIR = dir;
	process.env.GJETR_RUNTIME_DIR = join(dir, 'run');
	process.env.GJETR_CONFIG_DIR = join(dir, 'config');
	return dir;
}

const open: Array<() => Promise<void> | void> = [];
/** Call after each test. */
export async function closeAll(): Promise<void> {
	for (const f of open.splice(0).reverse()) {
		let t: NodeJS.Timeout | undefined;
		const late = new Promise<never>((_r, reject) => (t = setTimeout(() => reject(new Error(`does not close: ${f}`)), 4000)));
		await Promise.race([f(), late]).finally(() => clearTimeout(t));
	}
}
export const alsoClose = (f: () => Promise<void> | void): void => void open.push(f);

export async function chat(url: string, era: Era = '2026', headers: Record<string, string> = {}): Promise<{ client: Client; call(name: string, args?: Record<string, unknown>): Promise<Said> }> {
	const client = new Client({ name: 'test-chat', version: '1' }, era === '2026' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {});
	await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
	alsoClose(() => client.close());
	return {
		client,
		async call(name, args = {}) {
			const r = await client.callTool({ name, arguments: args }) as { content: Array<{ type: string; text: string }>; structuredContent?: Out; isError?: boolean };
			const out = JSON.parse(r.content[0]!.text) as Out;
			// Both forms are the same, summary first.
			if (JSON.stringify(r.structuredContent) !== r.content[0]!.text || Object.keys(out)[0] !== 'summary') throw new Error(`the two forms differ: ${r.content[0]!.text}`);
			return { out, isError: r.isError === true };
		},
	};
}

/** A bare POST with any header, for what a client library would not send. */
export function post(url: string, body: unknown, headers: Record<string, string> = {}, method = 'POST'): Promise<{ status: number; type: string; headers: Record<string, unknown>; body: string }> {
	return new Promise((resolve, reject) => {
		const req = request(url, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => {
			let text = '';
			res.setEncoding('utf8');
			res.on('data', (d: string) => (text += d));
			res.on('end', () => resolve({ status: res.statusCode!, type: String(res.headers['content-type'] ?? ''), headers: res.headers, body: text }));
		});
		req.on('error', reject);
		req.end(method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined);
	});
}
export const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

/** Serves `h` as a host called `box`, and an MCP server over it. */
export async function mcpOver(h: ReturnType<typeof agentHost>, o: { machines?: unknown[]; config?: Partial<McpConfig>; dir?: string } = {}) {
	const dir = o.dir ?? ownDirs();
	if (o.machines) h.herdr.apply({ kind: 'machines', machines: o.machines });
	const pump = setInterval(() => h.clock.advance(50), 5);
	open.push(() => clearInterval(pump));
	// One session service behind every start of the host, as hc and the ledger outlive one.
	const features = herdrFeatures({ hub: { state: h.herdr, hc: { request: async () => ({}) } as never, close: () => {} }, clock: h.clock, hostName: 'box', lineIdOf: () => null, session: h.svc });
	open.push(() => features.close());
	const start = async (): Promise<RunningHost> => {
		const host = await serve({
			hosts: ['127.0.0.1'], port: 0, config: structuredClone(DEFAULT_CONFIG), log: () => {},
			compose: async () => ({ voice: fakeVoiceProvider(), targets: echoTargets(), features, close: async () => {} }),
		});
		return host;
	};
	const state = { host: await start(), endpoint: '' };
	const point = () => (state.endpoint = `${state.host.endpoints[0]!}#${state.host.localToken}`);
	point();
	open.push(() => state.host.stop());
	const logs: string[] = [];
	const run = await startMcp({
		config: { enabled: true, skipPermissions: false, port: 0, ...o.config }, endpoint: () => state.endpoint, stateDir: dir, instructions: 'About it.', version: '1.2.3', clock: h.clock,
		log: (_l, m) => void logs.push(m),
	});
	if (!run.ok) throw new Error(run.why);
	open.push(() => run.stop());
	return {
		dir, url: run.url, logs, host: state,
		chat: (era?: Era) => chat(run.url, era),
		stopMcp: () => run.stop(),
		async stopHost() {
			await state.host.stop();
			await new Promise((r) => setTimeout(r, 50)); // the link's end reaches the MCP server
		},
		async startHost() {
			state.host = await start();
			point();
		},
	};
}
