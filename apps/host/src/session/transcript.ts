// TranscriptConversation (plan samling, step 1.5): a Claude Code transcript, read and folded by the plugin's
// own TranscriptConversation (its tail, its reducer, its turn model) from one of the plugin's sources
// (./sources.ts).
//
// Tail first, then the whole: the plugin opens a long file near its end, so the newest turns are there in
// one read and the view opens on them with `earlier: 'unknown'`. As soon as they are, the file is read
// once from its start beside the tail (the plugin's load of earlier turns); when that read has caught up
// it takes the tail's place and the state is said `replaced`, now with every turn counted and canonical
// ids. A file that is replaced under its path starts over the same way; one that grew continues.
//
// What the plugin's model does not hold is kept here: the session's title (read off the lines as they
// pass), and when each prompt in Claude's own queue was first seen.
import '@gjetr/plugin/transcripts-node';
import type { Clock } from '@gjetr/protocol';
import { agentFormat, TranscriptConversation as PluginConversation } from '@gjetr/plugin/session';
import type { TranscriptSource } from '@gjetr/plugin/transcripts';
import { earlierTurnCount, earlierUnread, type SessionInfo as PluginInfo, type SubagentFacts, type Turn as PluginTurn } from '@gjetr/plugin/turns';
import { claudeFacts, TitleReader, type Facts } from './facts.ts';
import type { Changed } from './thread.ts';

export interface TranscriptOptions {
	/** Where the file is read from (./sources.ts). */
	source: TranscriptSource;
	/** Whether the file is missing or has no line yet: before its first prompt Claude has no file (U6). */
	empty: () => Promise<boolean>;
	/** Why the source gets no answer for the file right now, when it knows (./sources.ts). */
	trouble?: { get(): string | null; watch(fn: () => void): () => void };
	path: string;
	clock: Clock;
	changed: Changed;
	/** One line per cold open: how long the tail and the whole took. */
	opened?: (t: OpenTiming) => void;
}

/** A cold open, measured: to the tail's first turns, and from there to the whole file read. */
export interface OpenTiming {
	tailMs: number;
	/** Null when the tail was the whole file. */
	settleMs: number | null;
	bytes: number;
	/** Every turn of the session, and how many of them are held (a page: 100 turns or 16 MiB of transcript). */
	turns: number;
	held: number;
}

type PluginChange = Parameters<ConstructorParameters<typeof PluginConversation>[1]>[0];

/** How long the first ask for a subagent's conversation waits for its file to be read. */
const SUBAGENT_READ_MS = 4000;
/** How long it goes on being read after the last ask: longer than a page waits between two. */
const SUBAGENT_KEEP_MS = 15_000;

export class TranscriptConversation {
	#o: TranscriptOptions;
	#conv: PluginConversation;
	#titles: TitleReader[] = [];
	#inAgent: Array<{ text: string; at: string }> = [];
	#loaded = false;
	#empty = false;
	#closed = false;
	/** The read of the whole file, while it runs; one per file. */
	#settle: { done: Promise<void>; resolve: () => void; from: number } | null = null;
	#settleTried = false;
	/** A read that holds one more page of earlier turns, while it runs. */
	#more: { done: Promise<void>; resolve: () => void } | null = null;
	#unwatch: (() => void) | undefined;
	#started: number;
	#tailMs: number | null = null;
	#bytes = 0;
	/** Subagents' transcripts asked for, by call, each until nobody has asked for a while. */
	#subagents = new Map<string, { transcript: NonNullable<ReturnType<PluginConversation['subagentTranscript']>>; end: () => void }>();

	constructor(o: TranscriptOptions) {
		this.#o = o;
		this.#started = o.clock.now();
		const source = this.#tee(o.source);
		this.#conv = new PluginConversation(
			{
				format: agentFormat('claude') ?? null,
				path: o.path,
				source,
				current: () => source,
				// Followed for as long as the session is held, viewers or not: a blocked agent's card and a
				// queued prompt's landing are read from it too.
				live: true,
				showingSubagents: false,
				stopped: false,
				pane: { status: 'unknown', block: null, request: null },
			},
			(c) => this.#said(c),
		);
		this.#unwatch = o.trouble?.watch(() => {
			if (!this.#closed) this.#o.changed({ type: 'facts' });
		});
		this.#conv.start();
		void o.empty().then((empty) => {
			if (!empty || this.#closed || this.#loaded) return;
			this.#empty = true;
			this.#loaded = true;
			this.#o.changed({ type: 'replaced' });
		}, () => {});
	}

	/**
	 * An image's bytes from the transcript (ADR-0018): the record that carries it and its place among
	 * that record's images, as the turns' image entries say. Null when it is not there.
	 */
	readImage(record: string, index: number): Promise<{ mediaType: string; data: string } | null> {
		return this.#conv.readImage({ kind: 'image', id: `${record}#${index}`, record, index, mediaType: '' });
	}

	/** The turns held, as the plugin folded them. */
	get turns(): readonly PluginTurn[] {
		return this.#conv.state.turns;
	}

	/**
	 * What the transcript says the session runs with. The effort is left out between a `/model` and the next reply:
	 * each model has its own (Claude 2.1.348), and what the plugin still holds is the last model's.
	 */
	get info(): PluginInfo {
		const info = this.#conv.sessionInfo;
		for (const turn of [...this.turns].reverse()) {
			if (turn.entries.length || turn.prompt?.startsWith('/effort')) break;
			if (!turn.prompt?.startsWith('/model')) continue;
			const { effort: _last, ...rest } = info;
			return rest;
		}
		return info;
	}
	/** The session's facts, with `start` where the transcript has not said (./facts.ts). */
	facts(start: PluginInfo | null): Facts {
		return claudeFacts(this.info, this.#titles.find((t) => t.title)?.title ?? null, start);
	}
	/** Records nothing reads, by type (U29). */
	get raw(): Record<string, number> {
		return this.#conv.state.raw;
	}

	/** Prompts waiting in Claude's own queue (U111): the words, and when each was first seen here. */
	get inAgent(): ReadonlyArray<{ text: string; at: string }> {
		const queue = this.#conv.state.pendingQueue ?? [];
		const had = [...this.#inAgent];
		this.#inAgent = queue.map((text) => {
			const i = had.findIndex((q) => q.text === text);
			return i >= 0 ? had.splice(i, 1)[0]! : { text, at: new Date(this.#o.clock.now()).toISOString() };
		});
		return this.#inAgent;
	}

	/** Claude's own turn is over and nothing has set it working since, whatever it left running. */
	get resting(): boolean {
		return this.#loaded && this.#conv.state.resting === true;
	}

	/** Whether somebody looks: only then are the subagents at work followed, for what each does now. */
	shown(on: boolean): void {
		if (!this.#closed) this.#conv.showSubagents(on);
	}

	/**
	 * A subagent's own conversation, by a call that started or resumed it; null when the transcript names none
	 * there. It goes on being read for a while after the last time it was asked for.
	 */
	async subagent(callId: string): Promise<{ running: boolean; turns: readonly PluginTurn[]; calls: number; facts?: SubagentFacts } | null> {
		let held = this.#subagents.get(callId);
		if (!held) {
			const transcript = this.#conv.subagentTranscript(callId);
			if (!transcript) return null;
			this.#subagents.set(callId, (held = { transcript, end: () => {} }));
			if (!transcript.state.turns.length) {
				await new Promise<void>((resolve) => {
					const stop = this.#o.clock.after(SUBAGENT_READ_MS, resolve);
					transcript.on(() => {
						if (!transcript.state.turns.length) return;
						stop();
						resolve();
					});
				});
			}
		}
		held.end();
		const { transcript } = held;
		held.end = this.#o.clock.after(SUBAGENT_KEEP_MS, () => {
			this.#subagents.delete(callId);
			transcript.release();
		});
		return { running: transcript.running, turns: transcript.state.turns, calls: transcript.progress?.calls ?? 0, ...(transcript.progress?.facts ? { facts: transcript.progress.facts } : {}) };
	}

	/** The newest turns are read (or there is no file yet). */
	get loaded(): boolean {
		return this.#loaded;
	}
	get problem(): string | null {
		const trouble = this.#o.trouble?.get();
		return this.#conv.problem ?? (trouble ? `Cannot read the transcript: ${trouble}` : null);
	}
	/** How many turns are known to come before the held ones. */
	get earlierCount(): number {
		return earlierTurnCount(this.#conv.state);
	}
	/** Turns before the held ones have not been read yet: their number is not known. */
	get earlierUnknown(): boolean {
		return earlierUnread(this.#conv.state);
	}

	/** Resolves when the whole file has been read (at once when it has, or when that read failed). */
	settled(): Promise<void> {
		if (this.earlierUnknown && !this.#settle && this.#loaded) {
			// An earlier try failed (the file from its start could not be read): somebody asks, so once more.
			this.#settleTried = false;
			this.#settleSoon();
		}
		return this.#settle?.done ?? Promise.resolve();
	}

	/**
	 * Holds one more page of the turns before the held ones (the plugin's load of earlier turns: the file read
	 * again from its start into a wider window). Resolves when they are held, or when there are none or the
	 * read failed. The held turns stay as they were, so nothing is said: the caller pages into what is new.
	 */
	async more(): Promise<void> {
		await this.settled();
		if (this.#closed || this.earlierUnknown || !this.#conv.state.window?.earlier.length) return;
		if (!this.#more) {
			let resolve = (): void => {};
			const done = new Promise<void>((r) => (resolve = r));
			this.#more = { done, resolve };
			this.#conv.loadEarlier();
			if (!this.#conv.loadingEarlier) this.#moreDone();
		}
		return this.#more?.done;
	}

	#moreDone(): void {
		const m = this.#more;
		this.#more = null;
		m?.resolve();
	}

	/** Somebody is looking. */
	setLive(live: boolean): void {
		if (live) this.#conv.look();
	}

	/** hc said something changed for the terminal (status, turn): read now. */
	poke(): void {
		if (!this.#closed) this.#conv.look();
	}

	/** Lines as they pass on their way to the plugin, for the title and the byte count. */
	#tee(source: TranscriptSource): TranscriptSource {
		const self = this;
		return {
			read: (path) => source.read(path),
			...(source.list ? { list: (folder: string) => source.list!(folder) } : {}),
			...(source.readLine ? { readLine: (path: string, line: number) => source.readLine!(path, line) } : {}),
			open(path, onLines, options) {
				if (path !== self.#o.path) return source.open(path, onLines, options);
				// The newest read's title leads: a read from the file's start knows more than the tail did.
				const titles = new TitleReader();
				self.#titles.unshift(titles);
				return source.open(path, (lines, restart, tail, skipped) => {
					if (restart) for (const t of self.#titles) t.reset();
					const before = titles.title;
					titles.feed(lines);
					for (const l of lines) self.#bytes += Buffer.byteLength(l) + 1;
					onLines(lines, restart, tail, skipped);
					if (titles.title !== before && !self.#closed) self.#o.changed({ type: 'facts' });
				}, options);
			},
		};
	}

	#said(c: PluginChange): void {
		if (this.#closed) return;
		if (c.type === 'facts') {
			// A read of the whole that ended without taking over (it could not be read) is over.
			if (this.#settle && !this.#conv.loadingEarlier) this.#settled(false);
			if (this.#more && !this.#conv.loadingEarlier) this.#moreDone();
			this.#o.changed({ type: 'facts' });
			return;
		}
		// Before the tail's first lines there is nothing to show (the plugin says its empty start `replaced`).
		if (!this.#conv.loaded) return;
		const first = !this.#loaded || this.#empty;
		this.#loaded = true;
		this.#empty = false;
		if (first) {
			this.#tailMs = this.#o.clock.now() - this.#started;
			if (!this.earlierUnknown) this.#timed(null);
		}
		if (c.type === 'replaced' && c.earlier && this.#more) {
			// More of the same session is held; what was held is as it was. Nothing to say.
			this.#moreDone();
			return;
		}
		if (c.type === 'replaced' && c.earlier) this.#settled(true);
		else if (c.type === 'replaced' && !first) {
			// Another file under the same path: it is read from its tail again, and then whole.
			this.#settled(false);
			this.#moreDone();
			this.#settleTried = false;
		}
		if (first || c.type === 'replaced') this.#o.changed({ type: 'replaced' });
		else this.#o.changed({ type: 'turns', changed: c.changed, removed: c.removed });
		this.#settleSoon();
	}

	/** Reads the file from its start once its tail is shown, so every turn is counted and held by its own id. */
	#settleSoon(): void {
		if (this.#closed || !this.#loaded || this.#settle || this.#settleTried || !this.earlierUnknown) return;
		this.#settleTried = true;
		let resolve = (): void => {};
		const done = new Promise<void>((r) => (resolve = r));
		this.#settle = { done, resolve, from: this.#o.clock.now() };
		// Not from inside the plugin's own delivery.
		queueMicrotask(() => {
			if (this.#closed) return;
			this.#conv.loadEarlier();
			if (!this.#conv.loadingEarlier && this.earlierUnknown) this.#settled(false);
		});
	}

	#settled(whole: boolean): void {
		const s = this.#settle;
		if (!s) return;
		this.#settle = null;
		if (whole) this.#timed(this.#o.clock.now() - s.from);
		s.resolve();
	}

	#timed(settleMs: number | null): void {
		if (this.#tailMs === null) return;
		const st = this.#conv.state;
		this.#o.opened?.({ tailMs: this.#tailMs, settleMs, bytes: this.#bytes, turns: st.turns.length + (st.window?.earlier.length ?? 0), held: st.turns.length });
		this.#tailMs = null;
	}

	close(): void {
		this.#closed = true;
		this.#unwatch?.();
		for (const { end } of this.#subagents.values()) end();
		this.#subagents.clear();
		this.#settled(false);
		this.#moreDone();
		this.#conv.close();
	}
}
