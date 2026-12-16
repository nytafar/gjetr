// What a source becomes on this host: the golden for fixtures/conversation/<agent>/<case>/turns.json. The
// plugin's reducers fold the source (a Claude transcript's lines, a Codex App Server recording), the host's
// projection (src/session/fromPlugin.ts) makes the draft, and project() the wire's turns.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { project, type ConversationState } from '@gjetr-live/conversation';
import { agentFormat } from '@gjetr-live/plugin/session';
import { claude, turnWindow } from '@gjetr-live/plugin/turns';
import { CodexThread, type ThreadChange } from '../src/session/codexThread.ts';
import { claudeFacts, Drafts, TitleReader } from '../src/session/fromPlugin.ts';
import { claudePending } from '../src/session/view.ts';

/** Something that folds a source piece by piece, as the host does while it is read. */
export interface Fold<I> {
	feed(batch: readonly I[]): ThreadChange;
	readonly state: ConversationState;
}

export function claudeLines(dir: string): string[] {
	return readFileSync(join(dir, 'transcript.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
}

/** A Claude transcript's lines, folded as the plugin's TranscriptConversation folds them (one page held). */
export class ClaudeFold implements Fold<string> {
	readonly transcript = claude.emptyTranscript();
	#drafts = new Drafts('claude-code');
	#titles = new TitleReader();

	constructor() {
		this.transcript.window = turnWindow();
	}

	feed(lines: readonly string[]): ThreadChange {
		const r = claude.reduce(this.transcript, [...lines]);
		this.#titles.feed(lines);
		this.#drafts.touch([...r.changedTurnIds, ...r.removedTurnIds]);
		return { changed: r.changedTurnIds, removed: r.removedTurnIds };
	}

	get state(): ConversationState {
		const s = this.#drafts.sync(this.transcript);
		s.facts = claudeFacts(agentFormat('claude')!.sessionInfo(this.transcript), this.#titles.title);
		return s;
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

	get state(): ConversationState {
		return this.thread.state;
	}
}

export function golden(agent: 'claude' | 'codex', dir: string): unknown {
	if (agent === 'claude') {
		const f = new ClaudeFold();
		f.feed(claudeLines(dir));
		const s = f.state;
		return { turns: project(s, 'all'), earlier: s.earlierIds.length, facts: s.facts, raw: s.raw, pending: claudePending(s), inAgent: [...(f.transcript.pendingQueue ?? [])] };
	}
	const f = new CodexFold();
	f.feed(codexRecording(dir));
	const s = f.state;
	return { turns: project(s, 'all'), earlier: s.earlierIds.length, facts: s.facts, raw: s.raw, pending: f.thread.pending(), landed: [...f.thread.landed] };
}
