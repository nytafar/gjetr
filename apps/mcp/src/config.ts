// The `mcp` object of the host's config.json, checked whole before anything listens: whoever reaches the port
// can start agents, so a mistyped key or value is a reason not to start, never something to pass over.
import { z } from 'zod';

/** What config.json may hold under `mcp`. Only the first two are the host's own; the rest is checked here. */
export interface McpConfig {
	enabled: boolean;
	permissions: 'own' | 'auto' | 'skip';
	host?: string;
	port?: number;
	token?: string;
	trustNetwork?: boolean;
	allowedHosts?: string[];
	allowedOrigins?: string[];
	defaultAgent?: 'claude' | 'codex';
	maxMessageChars?: number;
}

export const DEFAULT_PORT = 7422;
/** A first message goes as one argument of the agent's command, which Linux caps at 128 KiB: this fits in any script. */
export const DEFAULT_MESSAGE_CHARS = 32_000;
/** The most a protocol 3 prompt may hold. */
const MOST_MESSAGE_CHARS = 100_000;

const hostname = z.string().regex(/^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/i, 'is a host name alone, without scheme, port or path');

const Schema = z.strictObject({
	enabled: z.boolean(),
	permissions: z.enum(['own', 'auto', 'skip']),
	host: z.string().min(1).default('127.0.0.1'),
	port: z.number().int().min(0).max(65535).default(DEFAULT_PORT),
	token: z.string().min(24, 'needs at least 24 characters').max(400).regex(/^[\x21-\x7e]+$/, 'may hold only printable ASCII, without spaces').optional(),
	trustNetwork: z.boolean().default(false),
	allowedHosts: z.array(hostname).default([]),
	allowedOrigins: z.array(hostname).default([]),
	defaultAgent: z.enum(['claude', 'codex']).default('claude'),
	maxMessageChars: z.number().int().min(100).max(MOST_MESSAGE_CHARS).default(DEFAULT_MESSAGE_CHARS),
});

export interface McpSettings {
	/** The address to listen on, never a name. */
	address: string;
	port: number;
	token?: string;
	/** What `Host` may say, without ports. */
	allowedHosts: string[];
	/** What `Origin` may say when there is one. */
	allowedOrigins: string[];
	defaultAgent: 'claude' | 'codex';
	maxMessageChars: number;
}

const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];
const isLoopback = (address: string): boolean => address === '::1' || /^127(?:\.\d{1,3}){3}$/.test(address);

/** The settings, or why the MCP server may not start with them. `resolve`: a configured address as one to listen on. */
export function checkConfig(raw: McpConfig, resolve: (host: string) => string | null = (h) => h): { ok: true; settings: McpSettings } | { ok: false; why: string; later?: true } {
	const r = Schema.safeParse(raw);
	if (!r.success) return { ok: false, why: `config.json: ${r.error.issues.map((i) => `${['mcp', ...i.path].join('.')}: ${i.message}`).join('; ')}` };
	const c = r.data;
	const address = c.host === 'localhost' ? '127.0.0.1' : resolve(c.host);
	if (!address) return { ok: false, why: `mcp.host "${c.host}" has no address on this machine now`, later: true };
	const loopback = isLoopback(address);
	if (!loopback && c.token === undefined && !c.trustNetwork) {
		return { ok: false, why: `mcp.host is ${address}, which other machines can reach, and whoever reaches it can start agents. Set mcp.token, or mcp.trustNetwork: true if the network itself is trusted` };
	}
	if ((address === '0.0.0.0' || address === '::') && !c.allowedHosts.length) return { ok: false, why: `mcp.host is ${address}, so mcp.allowedHosts must name the hosts clients call it by` };
	return {
		ok: true,
		settings: {
			address, port: c.port, defaultAgent: c.defaultAgent, maxMessageChars: c.maxMessageChars, allowedOrigins: c.allowedOrigins,
			...(c.token !== undefined ? { token: c.token } : {}),
			allowedHosts: [...(loopback ? LOOPBACK_NAMES : []), address.includes(':') ? new URL(`http://[${address}]`).hostname : address, ...c.allowedHosts],
		},
	};
}
