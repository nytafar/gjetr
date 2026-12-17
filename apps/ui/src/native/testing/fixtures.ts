// Sessions for the page's tests, as protocol 3's subscription brings them (`sub` from the app):
// - `p3sub`: a fixture of fixtures/protocol3/valid, its header's fields and its body.
// - `caseSnap`: a scripted session of fixtures/session (the fake host's, v1) as a `sub.snap`. Its info, its
//   waiting request and its rows keep v1's shapes in protocol 3, so they are taken as they are; its turns are
//   v1's and are cut down to their heads (id, number, whether live, the prompt), with no entries.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PendingRequest, PromptRow, SessionInfo } from '@gjetr-live/conversation';
import type { SessionSnap3, Turn3 } from '@gjetr-live/protocol/v3';
import type { SubMessage } from '../hostSession3';

const P3 = join(import.meta.dirname, '../../../../../fixtures/protocol3/valid');
const SESSION_DIR = join(import.meta.dirname, '../../../../../fixtures/session');

/** A fixture of protocol 3's as the app passes it on: the header's fields and the body. */
export function p3sub(name: string, over: Partial<SubMessage> = {}): SubMessage {
	const f = JSON.parse(readFileSync(join(P3, `${name}.json`), 'utf8')) as { header: { t: SubMessage['t']; epoch?: string; rev?: number; code?: string }; body: unknown };
	const { t, epoch, rev, code } = f.header;
	return { t, ...(epoch !== undefined ? { epoch } : {}), ...(rev !== undefined ? { rev } : {}), ...(code ? { code } : {}), body: f.body, ...over };
}

interface CaseOpen {
	sessionKey: string;
	addr: string;
	agent: SessionSnap3['agent'];
	rev: number;
	info: SessionInfo;
	turns: { id: string; n: number; live: boolean; prompt?: { text: string } }[];
	earlier: number | 'unknown';
	pending: PendingRequest | null;
	rows: PromptRow[];
}

/** The epoch every `caseSnap` is in. */
export const CASE_EPOCH = 'e-test';

/** A fixtures/session case's snapshot as a `sub.snap`; `snap` is its body, `rev` its rev. */
export function caseSnap(name: string): { sub: SubMessage; snap: SessionSnap3; rev: number } {
	const open = JSON.parse(readFileSync(join(SESSION_DIR, name, 'open.json'), 'utf8')) as CaseOpen;
	const turns: Turn3[] = open.turns.map((t) => ({ id: t.id, n: t.n, live: t.live, prompt: t.prompt?.text ?? '', headings: [], entries: [] }));
	const snap: SessionSnap3 = { sessionKey: open.sessionKey, addr: open.addr, agent: open.agent, info: open.info, turns, earlier: open.earlier, pending: open.pending, rows: open.rows };
	return { sub: { t: 'sub.snap', epoch: CASE_EPOCH, rev: open.rev, body: snap }, snap, rev: open.rev };
}
