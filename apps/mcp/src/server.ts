// The MCP server itself: the five tools in a fixed order, made anew for each request (no session is kept).
import { CLIENT_INFO_META_KEY, McpServer, type ServerContext, type ToolAnnotations } from '@modelcontextprotocol/server';
import { Call, say, why, type Deps, type Said, type ToolResult } from './call.ts';
import { find, read } from './reads.ts';
import { AnswerInput, AnswerOutput, DESCRIPTIONS, FindInput, FindOutput, ReadInput, ReadOutput, sendInput, SendOutput, startInput, StartOutput } from './schemas.ts';
import { oneLine } from './view.ts';
import { answer, send, start } from './writes.ts';

export interface About {
	version: string;
	instructions: string;
}

const READS: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const GIVES: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Approving lets an agent run what it asked for, which may delete. */
const DECIDES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

/** `agent`: the request's User-Agent, for a client that does not name itself in it. */
export function mcpServer(d: Deps, about: About, agent: string): McpServer {
	const server = new McpServer(
		{ name: 'gjetr', title: 'Gjetr', version: about.version },
		{
			instructions: about.instructions,
			capabilities: { tools: { listChanged: false } },
			cacheHints: { 'tools/list': { ttlMs: 60 * 60_000, cacheScope: 'private' }, 'server/discover': { ttlMs: 60 * 60_000, cacheScope: 'private' } },
		},
	);
	/** Runs a tool. A fault here is not the host's word on anything, so it is told as `fault`: for a write, not known. */
	const run = async (name: string, ctx: ServerContext, fault: Said, tool: (c: Call) => Promise<ToolResult>): Promise<ToolResult> => {
		try {
			return await tool(new Call(d, clientOf(ctx, agent)));
		} catch (e) {
			d.log('error', `mcp: ${name} failed: ${why(e)}`);
			return say({ ...fault, reason: fault.reason ?? 'internal_error' }, true);
		}
	};
	const { maxMessageChars: max, defaultAgent } = d.settings;
	server.registerTool('find_agent_sessions', { title: 'Find agent sessions', description: DESCRIPTIONS.find, inputSchema: FindInput, outputSchema: FindOutput, annotations: READS }, (a, ctx) =>
		run('find_agent_sessions', ctx, { summary: 'Gjetr failed on this. Nothing was read.' }, (c) => find(c, a)));
	server.registerTool('read_agent_session', { title: 'Read an agent session', description: DESCRIPTIONS.read, inputSchema: ReadInput, outputSchema: ReadOutput, annotations: READS }, (a, ctx) =>
		run('read_agent_session', ctx, { summary: 'Gjetr failed on this. Nothing was read.' }, (c) => read(c, a)));
	server.registerTool('start_agent_session', { title: 'Start an agent session', description: DESCRIPTIONS.start, inputSchema: startInput(max, defaultAgent), outputSchema: StartOutput, annotations: GIVES }, (a, ctx) =>
		run('start_agent_session', ctx, { summary: 'Gjetr failed on this. A session may exist; the same call again looks for it and never starts a second one.', reason: 'start_unknown' }, (c) => start(c, a)));
	server.registerTool('send_to_agent_session', { title: 'Send a message to an agent session', description: DESCRIPTIONS.send, inputSchema: sendInput(max), outputSchema: SendOutput, annotations: GIVES }, (a, ctx) =>
		run('send_to_agent_session', ctx, { summary: 'Gjetr failed on this. The message may or may not have arrived; reading the session shows it.', delivery: 'unknown' }, (c) => send(c, a)));
	server.registerTool('answer_agent_request', { title: "Answer an agent's request", description: DESCRIPTIONS.answer, inputSchema: AnswerInput, outputSchema: AnswerOutput, annotations: DECIDES }, (a, ctx) =>
		run('answer_agent_request', ctx, { summary: 'Gjetr failed on this. The answer may or may not have been given; reading the session shows it.', outcome: 'unknown' }, (c) => answer(c, a)));
	return server;
}

/** Who asks, for the log: a 2026 client says so in each request, an older one only at its handshake. */
function clientOf(ctx: ServerContext, agent: string): string {
	const info = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_INFO_META_KEY] as { name?: unknown } | undefined;
	return oneLine(typeof info?.name === 'string' && info.name ? info.name : agent, 60) || 'a client';
}
