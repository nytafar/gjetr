// What a source becomes on this host: the plugin's reducers fold it (a Claude transcript's lines, a Codex App
// Server recording), turns3 makes the turns a page gets, and what the host reads beside them is the golden for
// fixtures/conversation/<agent>/<case>/golden.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentFormat } from '@gjetr/plugin/session';
import { claude, earlierTurnCount, turnWindow } from '@gjetr/plugin/turns';
import type { Turn3 } from '@gjetr/protocol/v3';
import { CodexThread, type ThreadChange } from '../src/session/codexThread.ts';
import { claudeFacts, TitleReader, type Facts } from '../src/session/facts.ts';
import { turns3 } from '../src/session/turns3.ts';
import { claudeWaiting } from '../src/session/view.ts';

/** Something that folds a source piece by piece, as the host does while it is read. */
export interface Fold<I> {
	feed(batch: readonly I[]): ThreadChange;
	/** The turns as protocol 3 carries them. */
	turns(): Turn3[];
	readonly facts: Facts;
	readonly raw: Record<string, number>;
}

export function claudeLines(dir: string): string[] {
	return readFileSync(join(dir, 'transcript.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
}

/** A Claude transcript's lines, folded as the plugin's TranscriptConversation folds them (one page held). */
export class ClaudeFold implements Fold<string> {
	readonly transcript = claude.emptyTranscript();
	#titles = new TitleReader();

	constructor() {
		this.transcript.window = turnWindow();
	}

	feed(lines: readonly string[]): ThreadChange {
		const r = claude.reduce(this.transcript, [...lines]);
		this.#titles.feed(lines);
		return { changed: r.changedTurnIds, removed: r.removedTurnIds };
	}

	turns(): Turn3[] {
		return turns3(this.transcript.turns, { agent: 'claude-code', before: earlierTurnCount(this.transcript) });
	}
	get facts(): Facts {
		return claudeFacts(agentFormat('claude')!.sessionInfo(this.transcript), this.#titles.title);
	}
	get raw(): Record<string, number> {
		return this.transcript.raw;
	}
}

/** One line of an App Server recording, as Gjetr Obsidian's: `{ dir, msg, epoch?, client? }`. */
export interface RecordedLine {
	dir: string;
	msg: { id?: string | number; method?: string; params?: unknown; result?: unknown };
	epoch?: number;
	client?: string;
}

export function codexRecording(dir: string): RecordedLine[] {
	return readFileSync(join(dir, 'messages.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as RecordedLine);
}

/**
 * An App Server recording played in file order into the host's thread, as thread.ts feeds a live one: per
 * connection, its `thread/resume` or `thread/start` answer is the snapshot, what came before it on that
 * connection follows it, a `thread/read` answer brings older turns, and notifications, server requests
 * and `serverRequest/resolved` are folded as they come. Our own requests and other answers are left out.
 */
export class CodexFold implements Fold<RecordedLine> {
	readonly thread = new CodexThread();
	#gen: number;
	#conns = new Map<string, { asked: Map<unknown, string>; in: boolean; before: Array<() => ThreadChange> }>();

	constructor(gen = 1) {
		this.#gen = gen;
	}

	feed(lines: readonly RecordedLine[]): ThreadChange {
		const changed = new Set<string>();
		const removed = new Set<string>();
		const fold = (f: () => ThreadChange): void => {
			let c: ThreadChange;
			try {
				c = f();
			} catch {
				return; // a message the plugin's parser refuses changes nothing
			}
			for (const id of c.changed) changed.add(id);
			for (const id of c.removed) removed.add(id);
		};
		for (const line of lines) {
			const epoch = line.epoch ?? 1;
			const gen = this.#gen;
			const key = `${line.client ?? ''}:${epoch}`;
			let c = this.#conns.get(key);
			if (!c) this.#conns.set(key, (c = { asked: new Map(), in: false, before: [] }));
			const m = line.msg;
			if (line.dir === 'out') {
				if (typeof m.method === 'string' && m.id !== undefined) c.asked.set(m.id, m.method);
				continue;
			}
			if (line.dir !== 'in') continue;
			let f: (() => ThreadChange) | null = null;
			if (typeof m.method !== 'string') {
				const method = c.asked.get(m.id);
				const result = m.result;
				if (typeof result !== 'object' || result === null) continue;
				if (!c.in && (method === 'thread/resume' || method === 'thread/start')) {
					fold(() => this.thread.snapshot(epoch, gen, result));
					c.in = true;
					for (const b of c.before.splice(0)) fold(b);
				} else if (c.in && method === 'thread/read' && (result as { thread?: { id?: unknown } }).thread?.id === this.thread.threadId) {
					fold(() => this.thread.earlier(result));
				}
				continue;
			}
			const method = m.method;
			if (m.id !== undefined) {
				const id = m.id;
				f = () => this.thread.request(epoch, gen, { id, method, params: m.params });
			} else f = () => this.thread.notification(epoch, gen, method, m.params);
			if (c.in) fold(f);
			else c.before.push(f);
		}
		for (const id of removed) changed.delete(id);
		return { changed: [...changed], removed: [...removed] };
	}

	turns(): Turn3[] {
		return turns3(this.thread.thread.turns, { agent: 'codex', before: 0, promptImages: (id) => this.thread.promptImages(id) });
	}
	get facts(): Facts {
		return this.thread.facts;
	}
	get raw(): Record<string, number> {
		return this.thread.raw;
	}
}

/** What the host reads in a source beside its turns, whose rules are tested in the plugin and in turns3.test.ts. */
export function golden(agent: 'claude' | 'codex', dir: string): unknown {
	if (agent === 'claude') {
		const f = new ClaudeFold();
		f.feed(claudeLines(dir));
		const call = claudeWaiting(f.transcript.turns);
		const pending = call && { ...call, input: {}, turn: f.transcript.turns.at(-1)!.id };
		return { earlier: earlierTurnCount(f.transcript), facts: f.facts, raw: f.raw, pending, inAgent: [...(f.transcript.pendingQueue ?? [])] };
	}
	const f = new CodexFold();
	f.feed(codexRecording(dir));
	return { earlier: 0, facts: f.facts, raw: f.raw, pending: f.thread.pending(), landed: [...f.thread.landed.keys()] };
}
