// What one tool call runs with, and how its answer is made: the same object as JSON text and as structured
// content, its summary first, since some clients show the chat only the one and some only the other.
import type { Clock } from '@gjetr/protocol';
import type { PageRequest } from '@gjetr/protocol/v3';
import type { McpSettings } from './config.ts';
import { NoAnswer, type HostLink, type Workspace } from './link.ts';
import type { Starts } from './starts.ts';
import { sessionOf, type Found } from './view.ts';

export type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface Deps {
	link: HostLink;
	clock: Clock;
	starts: Starts;
	settings: McpSettings;
	log: Log;
}

/** Every call answers within this: a gateway in front gives up at 30 s, and a chat then does not know what it did. */
export const CALL_MS = 22_000;
/** Kept back for the answer itself. */
const SPARE_MS = 1000;

export class Call {
	readonly d: Deps;
	/** The chat's client, as it names itself. */
	readonly by: string;
	readonly #end: number;

	constructor(d: Deps, by: string) {
		this.d = d;
		this.by = by;
		this.#end = d.clock.now() + CALL_MS - SPARE_MS;
	}

	get now(): number {
		return this.d.clock.now();
	}
	/** What is left of the call, ms. */
	get left(): number {
		return Math.max(0, this.#end - this.now);
	}
	request(body: PageRequest) {
		return this.d.link.request(body, this.left);
	}
	sleep(ms: number): Promise<void> {
		return new Promise((r) => void this.d.clock.after(ms, r));
	}
	/** One line per thing a chat asked for: who, what, and how it went. The host logs its own, with the first words. */
	log(what: string): void {
		this.d.log('info', `mcp: ${this.by} ${what}`);
	}
	session(ws: Workspace, addr: string) {
		const t = ws.terms.get(addr);
		return t ? sessionOf(ws, t, this.now) : undefined;
	}
	/** The rows an argument could have meant, as `candidates`. */
	candidates(ws: Workspace, found: Extract<Found, { ok: false }>) {
		return found.candidates.length ? { candidates: found.candidates.slice(0, 10).map((t) => sessionOf(ws, t, this.now)) } : {};
	}
}

export type Said = { summary: string } & Record<string, unknown>;
export interface ToolResult {
	[key: string]: unknown;
	content: Array<{ type: 'text'; text: string }>;
	structuredContent: Record<string, unknown>;
	isError?: true;
}

export function say(body: Said, isError = false): ToolResult {
	const { summary, ...rest } = body;
	const text = JSON.stringify({ summary, ...rest });
	return { content: [{ type: 'text', text }], structuredContent: JSON.parse(text) as Record<string, unknown>, ...(isError ? { isError: true } : {}) };
}

export const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const gotNoAnswer = (e: unknown): boolean => e instanceof NoAnswer;
/** A failed request's words. */
export const wordsOf = (body: unknown): string => String((body as { message?: unknown } | undefined)?.message ?? '').slice(0, 400);
