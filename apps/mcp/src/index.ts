// Gjetr's MCP server (design 14): chats reach the coding-agent sessions on the user's machines through it. It
// runs inside the host or as a process of its own, and in both it is a client of the host like any other, over
// protocol 3. It never throws at whoever starts it.
import { join } from 'node:path';
import type { Clock } from '@gjetr/protocol';
import { why, type Log } from './call.ts';
import { checkConfig, type McpConfig } from './config.ts';
import { listen, MCP_PATH } from './http.ts';
import { HostLink } from './link.ts';
import { mcpServer } from './server.ts';
import { Starts } from './starts.ts';

export type { McpConfig } from './config.ts';
export { DEFAULT_MESSAGE_CHARS, DEFAULT_PORT } from './config.ts';

export interface McpOptions {
	config: McpConfig;
	/** A configured address as one to listen on, or null when this machine has none for it. */
	resolve?: (host: string) => string | null;
	/** The host's own endpoint with its token, asked for at each connection: a restarted host has a new one. */
	endpoint: () => string;
	/** Where the list of starts is kept. */
	stateDir: string;
	/** What the server says of itself to a client that asks. */
	instructions: string;
	version: string;
	/** Its name to the host. Two servers of one host need two. */
	device?: string;
	log: Log;
	clock?: Clock;
}

export type McpRun = { ok: true; url: string; port: number; stop(): Promise<void> } | {
	ok: false;
	why: string;
	/** The address is not on this machine yet (a network that comes up after the host): worth another try. */
	later?: true;
};

const realClock: Clock = {
	now: () => Date.now(),
	after(ms, fn) {
		const t = setTimeout(fn, ms);
		return () => clearTimeout(t);
	},
};

/** Starts the server, or says why not. */
export async function startMcp(o: McpOptions): Promise<McpRun> {
	try {
		const c = checkConfig(o.config, o.resolve);
		if (!c.ok) return c;
		const { settings } = c;
		const clock = o.clock ?? realClock;
		const link = new HostLink({ endpoint: o.endpoint, device: o.device ?? 'mcp', clock, version: o.version });
		const deps = { link, clock, settings, log: o.log, starts: new Starts(join(o.stateDir, 'mcp-starts.json'), clock, (msg) => o.log('warn', `mcp: ${msg}`)) };
		const about = { version: o.version, instructions: o.instructions };
		const http = await listen(settings, (agent) => mcpServer(deps, about, agent), o.log);
		return {
			ok: true, port: http.port,
			url: `http://${settings.address.includes(':') ? `[${settings.address}]` : settings.address}:${http.port}${MCP_PATH}`,
			stop: async () => {
				link.close();
				await http.stop();
			},
		};
	} catch (e) {
		return { ok: false, why: why(e), ...((e as { code?: unknown } | null)?.code === 'EADDRNOTAVAIL' ? { later: true as const } : {}) };
	}
}
