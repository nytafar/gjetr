// fixtures/session read for the page's tests: each case's snapshot and script, with the script's frames
// renumbered as a replaying host renumbers them (fixtures/session/README.md): one rev chain per session.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionPage, SessionPatch, SessionSnapshot } from '../bridge';

export const SESSION_DIR = join(import.meta.dirname, '../../../../../fixtures/session');

export interface ScriptLine {
	after: number;
	on?: string;
	msg: { t: string; rev?: number; sessionKey?: string; [k: string]: unknown };
}

export function sessionCases(): string[] {
	return readdirSync(SESSION_DIR).filter((n) => existsSync(join(SESSION_DIR, n, 'open.json'))).sort();
}

export function sessionCase(name: string): { open: SessionSnapshot; script: ScriptLine[] } {
	const open = JSON.parse(readFileSync(join(SESSION_DIR, name, 'open.json'), 'utf8')) as SessionSnapshot;
	const script = readFileSync(join(SESSION_DIR, name, 'script.jsonl'), 'utf8')
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l) as ScriptLine);
	return { open, script };
}

/** The frames of one group of the script (the timed lines, or one request's reactions), revs chained from `rev`. */
export function frames(script: ScriptLine[], on: string | undefined, start: { rev: number; key: string }): (SessionSnapshot | SessionPatch | SessionPage)[] {
	let { rev, key } = start;
	const out: (SessionSnapshot | SessionPatch | SessionPage)[] = [];
	for (const l of script.filter((x) => x.on === on)) {
		if (l.msg.t === 'session.snapshot') {
			const snap = l.msg as unknown as SessionSnapshot;
			rev = snap.rev;
			key = snap.sessionKey;
			out.push(snap);
		} else if (l.msg.t === 'session.patch') {
			out.push({ ...(l.msg as unknown as SessionPatch), rev: ++rev, sessionKey: key });
		}
	}
	return out;
}
