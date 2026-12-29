// One session as its protocol 3 subscribers have it (design 11, section 4.2): the epoch of this session
// object, the rev, and what was last sent, so the next change goes as a patch.
//
// The rev is the state's version, not a count of patches sent: with no subscriber a change still moves it
// (`dirty`), so a page that resumes with an older epoch and rev gets the whole session again.
import { utf8Length, type PendingRequest, type PromptRow, type SessionInfo } from '@gjetr/conversation';
import { diffTurn3, type Job3, type SessionPatch3, type SessionSnap3, type Turn3, type TurnPatch3 } from '@gjetr/protocol/v3';

/** What the service knows of a session now, for protocol 3. */
export interface View3 {
	key: string;
	addr: string;
	agent: 'claude-code' | 'codex';
	info: SessionInfo;
	/** Every turn held, oldest first. */
	turns: Turn3[];
	/** Turns before `turns[firstIndex]`: counted, or unknown. */
	earlier(firstIndex: number): number | 'unknown';
	pending: PendingRequest | null;
	rows: PromptRow[];
	problem: string | null;
	/** Its own turn is over, whatever the terminal's status says. */
	resting: boolean;
	/** What it has at work beside its own turn. */
	jobs: Job3[];
}

let epochs = 0;
const boot = Date.now().toString(36);

export class Track3 {
	readonly epoch = `${boot}.${(++epochs).toString(36)}`;
	rev = 0;
	#sent = new Map<string, string>();
	#sentTurns = new Map<string, Turn3>();
	#info = '';
	#pending = 'null';
	#rows = '[]';
	#earlier = '0';
	#problem: string | null = null;
	#resting = false;
	#jobs = '[]';

	/** Something may have changed while nobody followed it: the next subscriber gets it whole. */
	dirty(): void {
		this.rev++;
		this.#sent.clear();
		this.#sentTurns.clear();
	}

	/** Same epoch and rev: the subscriber has it all. */
	holds(epoch: string | undefined, rev: number | undefined): boolean {
		return epoch === this.epoch && rev === this.rev;
	}

	/** Turns paged to (never patched): they count as sent, so a change to them later is a patch. */
	sentAlready(turns: readonly Turn3[]): void {
		for (const t of turns) if (!this.#sent.has(t.id)) this.#mark(t);
	}

	/**
	 * The count of turns before those held moved because a page was read in front of them: the pages have
	 * their own count from the `rep`, so no patch carries this one.
	 */
	earlierAlready(earlier: number | 'unknown'): void {
		this.#earlier = JSON.stringify(earlier);
	}

	#mark(t: Turn3): void {
		this.#sent.set(t.id, JSON.stringify(t));
		this.#sentTurns.set(t.id, t);
	}

	/** The newest turns up to `want` or `maxBytes` (at least one), and what it starts at. */
	static from(all: readonly Turn3[], want: number, maxBytes: number): number {
		let bytes = 0;
		let from = all.length;
		while (from > 0 && all.length - from < want) {
			const b = utf8Length(JSON.stringify(all[from - 1]));
			if (bytes + b > maxBytes && from < all.length) break;
			bytes += b;
			from--;
		}
		return from;
	}

	/** The whole session (the newest `want` turns); what it holds becomes the base of the next patch. */
	snapshot(v: View3, want: number, maxBytes: number, replaces?: string): SessionSnap3 {
		const from = Track3.from(v.turns, want, maxBytes);
		this.#sent.clear();
		this.#sentTurns.clear();
		for (const t of v.turns) this.#mark(t);
		this.#info = JSON.stringify(v.info);
		this.#pending = JSON.stringify(v.pending);
		this.#rows = JSON.stringify(v.rows);
		this.#earlier = JSON.stringify(v.earlier(0));
		this.#problem = v.problem;
		this.#resting = v.resting;
		this.#jobs = JSON.stringify(v.jobs);
		return {
			sessionKey: v.key,
			...(replaces ? { replaces } : {}),
			addr: v.addr,
			agent: v.agent,
			info: v.info,
			turns: v.turns.slice(from),
			earlier: v.earlier(from),
			pending: v.pending,
			rows: v.rows,
			...(v.problem ? { problem: v.problem.slice(0, 400) } : {}),
			...(v.resting ? { resting: true } : {}),
			...(v.jobs.length ? { jobs: v.jobs } : {}),
		};
	}

	/** What changed since the last snapshot or patch; null when nothing did. A patch moves the rev. */
	patch(v: View3): SessionPatch3 | null {
		const turns: TurnPatch3[] = [];
		const now = new Set<string>();
		for (const t of v.turns) {
			now.add(t.id);
			const json = JSON.stringify(t);
			if (this.#sent.get(t.id) === json) continue;
			const p = diffTurn3(this.#sentTurns.get(t.id), t);
			if (p) turns.push(p);
			this.#mark(t);
		}
		const removed = [...this.#sent.keys()].filter((id) => !now.has(id));
		for (const id of removed) {
			this.#sent.delete(id);
			this.#sentTurns.delete(id);
		}
		const body: SessionPatch3 = {};
		if (turns.length) body.turns = turns;
		if (removed.length) body.removed = removed;
		const info = JSON.stringify(v.info);
		if (info !== this.#info) body.info = v.info;
		const pending = JSON.stringify(v.pending);
		if (pending !== this.#pending) body.pending = v.pending;
		const rows = JSON.stringify(v.rows);
		if (rows !== this.#rows) body.rows = v.rows;
		const earlier = v.earlier(0);
		const earlierJson = JSON.stringify(earlier);
		if (earlierJson !== this.#earlier) body.earlier = earlier;
		if (v.problem !== this.#problem) body.problem = v.problem ? v.problem.slice(0, 400) : null;
		if (v.resting !== this.#resting) body.resting = v.resting;
		const jobs = JSON.stringify(v.jobs);
		if (jobs !== this.#jobs) body.jobs = v.jobs;
		this.#resting = v.resting;
		this.#jobs = jobs;
		this.#info = info;
		this.#pending = pending;
		this.#rows = rows;
		this.#earlier = earlierJson;
		this.#problem = v.problem;
		if (!Object.keys(body).length) return null;
		this.rev++;
		return body;
	}
}
