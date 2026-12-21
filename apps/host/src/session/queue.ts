// The prompt queue on the host (ADR-0010; plan step 1.6): the plugin's `PromptQueues`, one queue per
// agent, shared by every device, kept on disk so a row outlives the host. A prompt queued while the
// agent works waits here and goes when the turn ends, whether or not any device is connected.
//
// The plugin's queue decides when rows go (oldest first, one per turn, at rest; a failed row waits for
// the user). This module gives it what it asks of its surroundings: the agent's status, a sender, a
// store; and keeps what protocol v1 names a row by, which the plugin's queue does not: the client's
// promptId, who queued it and when.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Clock } from '@gjetr/protocol';
import { WIRE_LIMITS, type PromptRow } from '@gjetr/conversation';
import { PromptQueues, type PaneQueue, type PromptQueuesOptions, type PromptSendOptions, type QueuedPrompt, type QueueStore, type StoredPrompt } from '@gjetr/plugin/queue';

export type AgentStatus = 'working' | 'idle' | 'done' | 'blocked' | 'unknown';
export type QueueAction = 'edit' | 'discard' | 'send-now' | 'retry' | 'send-anyway';

/** What a row that was on its way when the host stopped says: nothing sends it again by itself. */
export const RESTORED_IN_FLIGHT = 'It was being sent when the host restarted, so the agent may have it already. Check the conversation, then send it now or discard it.';
/** Rows nobody acted on for this long are not restored: their agent is most likely gone. */
export const KEEP_MS = 7 * 24 * 60 * 60_000;
export const QUEUE_FILE = 'prompt-queue.json';

/** The one runtime the host's queues live on. */
const ENDPOINT = 'host';

export interface HostQueueDeps {
	/** The host's state dir; the queues are in `prompt-queue.json` there. */
	dir: string;
	clock: Clock;
	/** The agent's status now. `unknown`: no agent, or nothing known yet; nothing is sent then. */
	status(agent: string): AgentStatus;
	/**
	 * Hands one prompt to the agent. Rejects with the plugin's `PromptHeldBack` when a held row found the
	 * agent busy again, with `PromptUnconfirmed` when nothing confirmed it arrived, with an Error otherwise.
	 */
	send(agent: string, row: { promptId: string; text: string; by?: string }, options: PromptSendOptions): Promise<void>;
	/** Whether a prompt not confirmed as sent is now known to have arrived. */
	delivered(agent: string, row: { promptId: string; text: string }): boolean;
	/** Keeps the agent's session read while its queue holds rows; the returned function lets it go. */
	hold(agent: string): () => void;
	/** The agent's rows changed. */
	changed(agent: string): void;
	log?: (level: 'info' | 'warn', msg: string) => void;
	turnGraceMs?: number;
}

interface Meta {
	promptId: string;
	by?: string;
	at: string;
}

/** A row as the file keeps it. */
interface Written extends Meta {
	text: string;
	error: string | null;
	unconfirmed?: string;
	sending: boolean;
}

interface QueueFile {
	v: 1;
	queues: Record<string, Written[]>;
}

function readFile(path: string, log?: HostQueueDeps['log']): QueueFile {
	if (!existsSync(path)) return { v: 1, queues: {} };
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<QueueFile>;
		if (parsed.v !== 1 || typeof parsed.queues !== 'object' || parsed.queues === null) throw new Error('not a queue file');
		const queues: Record<string, Written[]> = {};
		for (const [agent, rows] of Object.entries(parsed.queues)) {
			if (!Array.isArray(rows)) continue;
			const kept = rows.filter((r): r is Written => typeof r === 'object' && r !== null && typeof r.promptId === 'string' && typeof r.text === 'string' && typeof r.at === 'string');
			if (kept.length) queues[agent] = kept;
		}
		return { v: 1, queues };
	} catch (e) {
		// Unreadable: kept beside the new file, never overwritten in silence.
		log?.('warn', `prompt queue: ${path} is unreadable (${e instanceof Error ? e.message : String(e)}); kept as ${QUEUE_FILE}.bad`);
		try {
			renameSync(path, `${path}.bad`);
		} catch {
			/* the next save replaces it */
		}
		return { v: 1, queues: {} };
	}
}

/** Writes a state file whole or not at all, readable by its owner only. */
export function writeAtomic(path: string, file: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
	renameSync(tmp, path);
}

export class HostQueues {
	readonly #d: HostQueueDeps;
	readonly #path: string;
	readonly #file: QueueFile;
	readonly #queues: PromptQueues;
	/** Per agent: what v1 knows each of the plugin's rows by. */
	readonly #meta = new Map<string, Map<string, Meta>>();
	/** Per agent: the rows the file held, waiting to be matched with the rows the queue restores from them. */
	readonly #restoring = new Map<string, Meta[]>();
	/** Per agent: who hears its status (the plugin's queue, while it holds rows). */
	readonly #listeners = new Map<string, Set<() => void>>();
	/** What the next `add` is for, read by the store when the queue saves within it. */
	#adding: Meta | null = null;

	constructor(d: HostQueueDeps) {
		this.#d = d;
		this.#path = join(d.dir, QUEUE_FILE);
		this.#file = readFile(this.#path, d.log);
		const store: QueueStore = {
			load: (_endpoint, agent) => this.#load(agent),
			save: (_endpoint, agent, rows) => this.#save(agent, rows),
		};
		const options: PromptQueuesOptions = {
			// The plugin's queue reads two things of a session model: its agent's status, and when it may have changed.
			models: {
				acquire: (_endpoint: string, agent: string) => {
					const release = d.hold(agent);
					const listeners = this.#listeners.get(agent) ?? new Set<() => void>();
					this.#listeners.set(agent, listeners);
					const model = {
						get agentStatus() {
							return d.status(agent);
						},
						on: (listener: () => void) => {
							listeners.add(listener);
							return () => listeners.delete(listener);
						},
					};
					return { model, release };
				},
			} as unknown as PromptQueuesOptions['models'],
			sender: () => ({
				send: (agent, text, _images, options) => this.#send(agent, text, options ?? {}),
				delivered: (agent, intentId) => {
					const row = this.#rowOf(agent, intentId);
					return row && d.delivered(agent, { promptId: intentId, text: row.text }) ? { text: row.text } : null;
				},
			}),
			notify: (message) => d.log?.('warn', message),
			timers: { set: (callback, ms) => d.clock.after(ms, callback), clear: (handle) => (handle as () => void)() },
			...(d.turnGraceMs !== undefined ? { turnGraceMs: d.turnGraceMs } : {}),
			// The pane gate is for Claude's pickers driven from a view; the host drives none.
			gateChanges: () => () => {},
			store,
		};
		this.#queues = new PromptQueues(options);
	}

	/** Brings back what the file holds, so rows go out with no device connected. Call once the agents are known. */
	restore(): void {
		for (const agent of Object.keys(this.#file.queues)) this.#queue(agent);
	}

	/** The agent's queued rows as protocol v1 shows them, oldest first. */
	rows(agent: string): PromptRow[] {
		if (!this.#meta.has(agent) && !this.#file.queues[agent]) return [];
		const meta = this.#meta.get(agent);
		return this.#queue(agent).rows.flatMap((row): PromptRow[] => {
			const m = meta?.get(row.id);
			if (!m) return [];
			const cut = row.text.length > WIRE_LIMITS.text;
			return [{
				promptId: m.promptId,
				text: cut ? row.text.slice(0, WIRE_LIMITS.text) : row.text,
				...(cut ? { cut: { omitted: row.text.length - WIRE_LIMITS.text } } : {}),
				// A row not confirmed as sent keeps the word v1 has for it; any other failure is `failed`.
				state: row.unconfirmed !== undefined ? 'unconfirmed' : row.error !== null ? 'failed' : row.sending ? 'sending' : 'queued',
				...(row.error !== null ? { error: row.error.slice(0, 400) } : {}),
				...(m.by ? { by: m.by } : {}),
				at: m.at,
			}];
		});
	}

	/** Whether the agent's queue holds this prompt. */
	has(agent: string, promptId: string): boolean {
		return this.#find(agent, promptId) !== null;
	}

	/** Holds a prompt as the newest row; it goes when the agent is at rest. False when the id is already queued. */
	add(agent: string, promptId: string, text: string, by: string | undefined): boolean {
		if (this.has(agent, promptId)) return false;
		const queue = this.#queue(agent);
		this.#adding = { promptId, ...(by ? { by } : {}), at: new Date(this.#d.clock.now()).toISOString() };
		try {
			queue.add(text);
		} finally {
			this.#adding = null;
		}
		return true;
	}

	/**
	 * One of v1's actions on a queued row. `edit` and `discard` take the row out (the client that edits has
	 * its text); `send-now` and `send-anyway` hand it over whatever the turn is doing; `retry` asks whether a
	 * row not confirmed has arrived since, and sends a failed one again.
	 */
	async act(agent: string, promptId: string, action: QueueAction): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
		const found = this.#find(agent, promptId);
		if (!found) return { ok: false, code: 'stale', error: 'That prompt is no longer queued.' };
		const { queue, row } = found;
		if (action === 'edit' || action === 'discard') {
			return queue.discard(row.id) ? { ok: true } : { ok: false, code: 'busy', error: 'It is being sent now.' };
		}
		if (action === 'retry' && row.unconfirmed !== undefined) {
			queue.recheck();
			return { ok: true };
		}
		if (row.sending) return { ok: false, code: 'busy', error: 'It is being sent now.' };
		// The queue hears the status only on a change; an answer here must rest on what it is now.
		queue.setStatus(this.#d.status(agent));
		if (!queue.canSendNow(queue.status)) {
			return queue.status === 'blocked'
				? { ok: false, code: 'blocked', error: 'The agent is waiting on an answer.' }
				: { ok: false, code: 'unavailable', error: 'The agent cannot take a prompt now.' };
		}
		await queue.sendNow(row.id);
		const after = queue.rows.find((r) => r.id === row.id);
		if (after && after.error !== null) return { ok: false, code: after.unconfirmed !== undefined ? 'unconfirmed' : 'unavailable', error: after.error };
		return { ok: true };
	}

	/** The agent's status, or what its session shows, may have changed. */
	poke(agent: string): void {
		for (const listener of [...(this.#listeners.get(agent) ?? [])]) listener();
	}

	close(): void {
		this.#queues.dispose();
	}

	#queue(agent: string): PaneQueue {
		return this.#queues.queue(ENDPOINT, agent);
	}

	#find(agent: string, promptId: string): { queue: PaneQueue; row: QueuedPrompt } | null {
		if (!this.#meta.has(agent) && !this.#file.queues[agent]) return null;
		const queue = this.#queue(agent);
		const meta = this.#meta.get(agent);
		const row = queue.rows.find((r) => meta?.get(r.id)?.promptId === promptId);
		return row ? { queue, row } : null;
	}

	#rowOf(agent: string, promptId: string): QueuedPrompt | null {
		return this.#find(agent, promptId)?.row ?? null;
	}

	async #send(agent: string, text: string, options: PromptSendOptions): Promise<void> {
		// The queue hands over the row it marked `sending` just before; "Send anyway" names it by its intent.
		const meta = this.#meta.get(agent);
		const row = this.#queue(agent).rows.find((r) => r.sending && r.text === text && (options.sendAnyway === undefined || r.unconfirmed === options.sendAnyway));
		const m = row ? meta?.get(row.id) : undefined;
		if (!m) throw new Error('The queued prompt is gone.');
		await this.#d.send(agent, { promptId: m.promptId, text, ...(m.by ? { by: m.by } : {}) }, options);
	}

	#load(agent: string): StoredPrompt[] {
		const now = this.#d.clock.now();
		const rows = (this.#file.queues[agent] ?? []).filter((r) => !(now - Date.parse(r.at) > KEEP_MS));
		this.#restoring.set(agent, rows.map((r) => ({ promptId: r.promptId, ...(r.by ? { by: r.by } : {}), at: r.at })));
		return rows.map((r) => ({
			text: r.text,
			images: [],
			error: r.sending ? RESTORED_IN_FLIGHT : r.error,
			...(r.unconfirmed !== undefined && !r.sending ? { unconfirmed: r.unconfirmed } : {}),
		}));
	}

	#save(agent: string, rows: readonly QueuedPrompt[]): void {
		const meta = this.#meta.get(agent) ?? new Map<string, Meta>();
		this.#meta.set(agent, meta);
		// Rows the queue just made: restored ones take what the file said of them, in order; a new one is the `add` under way.
		const restoring = this.#restoring.get(agent);
		for (const row of rows) {
			if (meta.has(row.id)) continue;
			const m = restoring?.shift() ?? this.#adding;
			if (m) meta.set(row.id, m);
		}
		if (restoring && !restoring.length) this.#restoring.delete(agent);
		const live = new Set(rows.map((r) => r.id));
		for (const id of [...meta.keys()]) if (!live.has(id)) meta.delete(id);
		const written = rows.flatMap((row): Written[] => {
			const m = meta.get(row.id);
			return m ? [{ ...m, text: row.text, error: row.error, ...(row.unconfirmed !== undefined ? { unconfirmed: row.unconfirmed } : {}), sending: row.sending }] : [];
		});
		const before = JSON.stringify(this.#file.queues[agent] ?? []);
		if (written.length) this.#file.queues[agent] = written;
		else delete this.#file.queues[agent];
		if (JSON.stringify(written) !== before) {
			try {
				writeAtomic(this.#path, this.#file);
			} catch (e) {
				this.#d.log?.('warn', `prompt queue: could not write ${this.#path}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		this.#d.changed(agent);
	}
}
