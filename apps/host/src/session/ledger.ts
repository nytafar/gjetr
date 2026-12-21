// What was sent to agents, by promptId, and how far each prompt got: what makes a repeat safe. It is on disk
// before a prompt is typed, so a host that stops in the middle of a send knows afterwards that the agent may
// have it, and never types it again by itself. The words themselves are kept only as far as finding them in
// the conversation needs; whether two prompts are the same is told by their hash.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Clock } from '@gjetr/protocol';
import { writeAtomic } from './queue.ts';
import type { Mark } from './since.ts';

export const LEDGER_FILE = 'sent-prompts.json';
/** How many prompts are remembered. */
export const LEDGER_KEPT = 500;
/** And for how long. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const KEPT_TEXT = 2000;

export const RESTARTED = 'The host restarted while it was being sent, so the agent may have it.';

/**
 * claimed: taken on, nothing typed. queued: held in the host's queue. sending: being handed over.
 * sent: the agent or its terminal took it. unconfirmed: it may have. refused: nothing was typed.
 * repeat: nothing was typed, because `repeatOf` is the same prompt.
 */
export type LedgerState = 'claimed' | 'queued' | 'sending' | 'sent' | 'unconfirmed' | 'refused' | 'repeat';

export interface LedgerEntry {
	promptId: string;
	/** What its queue is kept under: the agent, whatever session it is in. */
	agent: string;
	addr: string;
	hash: string;
	/** Its first characters. */
	text: string;
	/** When it was taken on, then when it was handed over. */
	at: string;
	state: LedgerState;
	/** hc's word on whether the agent began working on it. */
	started?: boolean;
	code?: string;
	error?: string;
	/** Where the conversation stood when it was handed over: only what came after can be it. */
	mark?: Mark;
	/** The prompt in the conversation that is this one. */
	landed?: string;
	repeatOf?: string;
}

export const promptHash = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex');

const IN_FLIGHT = new Set<LedgerState>(['claimed', 'queued', 'sending']);

export class SendLedger {
	readonly #path: string | null;
	readonly #clock: Clock;
	readonly #log: (level: 'info' | 'warn', msg: string) => void;
	/** By promptId, oldest first. */
	readonly #entries = new Map<string, LedgerEntry>();

	/** Without `dir` it lives as long as the host does. */
	constructor(o: { dir?: string; clock: Clock; log?: (level: 'info' | 'warn', msg: string) => void }) {
		this.#path = o.dir === undefined ? null : join(o.dir, LEDGER_FILE);
		this.#clock = o.clock;
		this.#log = o.log ?? (() => {});
		this.#load();
	}

	get(promptId: string): LedgerEntry | undefined {
		return this.#entries.get(promptId);
	}

	/** The agent's prompts, oldest first. */
	of(agent: string): LedgerEntry[] {
		return [...this.#entries.values()].filter((e) => e.agent === agent);
	}

	/** Takes a prompt on: as the newest one, or in its own place when it was taken on already and is not handed over yet. On disk when it returns. */
	take(p: { promptId: string; agent: string; addr: string; text: string; state: LedgerState; mark?: Mark }): LedgerEntry {
		const { text, ...rest } = p;
		const e: LedgerEntry = { ...rest, hash: promptHash(text), text: text.slice(0, KEPT_TEXT), at: this.#now() };
		const had = this.#entries.get(p.promptId)?.state;
		if (had !== 'claimed' && had !== 'queued') this.#entries.delete(p.promptId);
		this.#entries.set(p.promptId, e);
		this.#save();
		return e;
	}

	/** Puts an entry in the place of the one with its id. */
	put(e: LedgerEntry): void {
		this.#entries.set(e.promptId, e);
		this.#save();
	}

	#now(): string {
		return new Date(this.#clock.now()).toISOString();
	}

	#load(): void {
		if (!this.#path || !existsSync(this.#path)) return;
		try {
			const file = JSON.parse(readFileSync(this.#path, 'utf8')) as { v?: unknown; sent?: unknown };
			if (file.v !== 1 || !Array.isArray(file.sent)) throw new Error('not a ledger');
			for (const e of file.sent as LedgerEntry[]) {
				if (typeof e?.promptId !== 'string' || typeof e.agent !== 'string' || typeof e.hash !== 'string' || typeof e.text !== 'string') continue;
				if (e.state === 'claimed') this.#entries.set(e.promptId, { ...e, state: 'refused', code: 'unavailable', error: 'The host restarted before it was sent.' });
				else if (e.state === 'sending') this.#entries.set(e.promptId, { ...e, state: 'unconfirmed', error: RESTARTED });
				else this.#entries.set(e.promptId, e);
			}
		} catch (e) {
			// Unreadable: kept beside the new file, never overwritten in silence.
			this.#log('warn', `sent prompts: ${this.#path} is unreadable (${e instanceof Error ? e.message : String(e)}); kept as ${LEDGER_FILE}.bad`);
			try {
				renameSync(this.#path, `${this.#path}.bad`);
			} catch {
				/* the next save replaces it */
			}
		}
	}

	#save(): void {
		const old = this.#clock.now() - KEEP_MS;
		for (const e of this.#entries.values()) {
			if (IN_FLIGHT.has(e.state)) continue;
			if (this.#entries.size > LEDGER_KEPT || Date.parse(e.at) < old) this.#entries.delete(e.promptId);
		}
		if (!this.#path) return;
		try {
			writeAtomic(this.#path, { v: 1, sent: [...this.#entries.values()] });
		} catch (e) {
			this.#log('warn', `sent prompts: could not write ${this.#path}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
}
