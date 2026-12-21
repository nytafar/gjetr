// Streamable HTTP without sessions, on node:http: who may ask (Host, Origin, token) is settled before a body is
// read, then the SDK answers. Both protocol eras get plain JSON, never an event stream: the gateways in front
// filter and time JSON answers. The SDK's own fallback for 2025 clients streams, so that leg is made here.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createMcpHandler, isLegacyRequest, validateHostHeader, validateOriginHeader, WebStandardStreamableHTTPServerTransport, type McpServer } from '@modelcontextprotocol/server';
import type { Log } from './call.ts';
import type { McpSettings } from './config.ts';

export const MCP_PATH = '/mcp';
const MAX_BODY_BYTES = 1024 * 1024;

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();
const refusal = (status: number, message: string, headers: Record<string, string> = {}): Response =>
	Response.json({ jsonrpc: '2.0', error: { code: -32_000, message }, id: null }, { status, headers });

/** Why the request is turned away, or null. */
function turnedAway(req: IncomingMessage, s: McpSettings): Response | null {
	if ((req.url ?? '').split('?')[0] !== MCP_PATH) return refusal(404, 'Not found');
	const host = validateHostHeader(req.headers.host, s.allowedHosts);
	if (!host.ok) return refusal(403, 'This Host is not allowed (mcp.allowedHosts)');
	const origin = validateOriginHeader(req.headers.origin, s.allowedOrigins);
	if (!origin.ok) return refusal(403, 'This Origin is not allowed (mcp.allowedOrigins)');
	if (s.token !== undefined) {
		const given = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
		if (given === undefined || !timingSafeEqual(digest(given), digest(s.token))) return refusal(401, 'A bearer token is needed', { 'www-authenticate': 'Bearer' });
	}
	if (req.method !== 'POST') return refusal(405, 'Only POST: there are no sessions and no streams here', { allow: 'POST' });
	return null;
}

function bodyOf(req: IncomingMessage): Promise<Buffer<ArrayBuffer> | null> {
	return new Promise((resolve, reject) => {
		const parts: Buffer[] = [];
		let size = 0;
		req.on('data', (b: Buffer) => {
			size += b.length;
			if (size > MAX_BODY_BYTES) {
				resolve(null);
				parts.length = 0;
			} else parts.push(b);
		});
		req.on('end', () => resolve(Buffer.concat(parts)));
		req.on('error', reject);
		req.on('close', () => reject(new Error('the client went away')));
	});
}

async function give(res: ServerResponse, r: Response): Promise<void> {
	const body = Buffer.from(await r.arrayBuffer());
	if (res.destroyed) return;
	res.writeHead(r.status, { ...Object.fromEntries(r.headers), 'content-length': body.length, 'cache-control': 'no-store' });
	res.end(body);
}

export interface Listening {
	port: number;
	stop(): Promise<void>;
}

/** Listens, or rejects when it cannot. `make`: a server for one request. */
export function listen(s: McpSettings, make: (agent: string) => McpServer, log: Log): Promise<Listening> {
	const agentOf = (r: Request | undefined): string => r?.headers.get('user-agent') ?? '';
	const modern = createMcpHandler((ctx) => make(agentOf(ctx.requestInfo)), {
		legacy: 'reject', responseMode: 'json', maxRequestBodySize: MAX_BODY_BYTES, maxSubscriptions: 0,
		onerror: (e) => log('warn', `mcp: ${e.message}`),
		logger: {}, // it would warn that JSON answers drop notifications, of which there are none
	});
	const legacy = async (request: Request): Promise<Response> => {
		const server = make(agentOf(request));
		try {
			const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: MAX_BODY_BYTES });
			await server.connect(transport);
			const r = await transport.handleRequest(request);
			// Read before the server is closed: closing ends what is still under way.
			return new Response(r.status === 202 || r.status === 204 ? null : await r.arrayBuffer(), { status: r.status, headers: r.headers });
		} finally {
			await server.close();
		}
	};
	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const no = turnedAway(req, s);
		if (no) {
			req.resume();
			return give(res, no);
		}
		const body = await bodyOf(req);
		if (!body) return give(res, refusal(413, 'The request is too large', { connection: 'close' }));
		const headers = new Headers();
		for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== 'authorization') headers.set(k, Array.isArray(v) ? v.join(', ') : v);
		const request = new Request(`http://${req.headers.host}${MCP_PATH}`, { method: 'POST', headers, body });
		await give(res, (await isLegacyRequest(request, undefined, { maxRequestBodySize: MAX_BODY_BYTES })) ? await legacy(request) : await modern.fetch(request));
	};
	const http: Server = createServer((req, res) => {
		handle(req, res).catch((e: unknown) => {
			if (!res.destroyed && !req.destroyed) log('error', `mcp: ${e instanceof Error ? e.message : String(e)}`);
			if (res.headersSent || res.destroyed) return void res.destroy();
			void give(res, refusal(500, 'Internal error')).catch(() => res.destroy());
		});
	});
	http.headersTimeout = 10_000;
	http.requestTimeout = 20_000;
	return new Promise((resolve, reject) => {
		http.once('error', reject);
		http.listen(s.port, s.address, () => {
			http.off('error', reject);
			http.on('error', (e) => log('error', `mcp: ${e.message}`));
			const at = http.address();
			resolve({
				port: typeof at === 'object' && at ? at.port : s.port,
				stop: async () => {
					const closed = new Promise<void>((r) => http.close(() => r()));
					http.closeAllConnections();
					await Promise.all([closed, modern.close().catch(() => {})]);
				},
			});
		});
	});
}
