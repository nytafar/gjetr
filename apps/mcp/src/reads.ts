// find_agent_sessions and read_agent_session: what the host's workspace and sessions say, changing nothing (a
// read marks no turn as seen).
import { AgentPage, AgentScreen } from '@gjetr/protocol/v3';
import type { z } from 'zod';
import { gotNoAnswer, say, why, wordsOf, type Call, type Said, type ToolResult } from './call.ts';
import type { Workspace } from './link.ts';
import type { FindInput, ReadInput } from './schemas.ts';
import { byNeed, count, findSession, idOf, label, machineNames, machineState, matches, messageOf, oneLine, requestOf, sessionOf, sessionsOf, span, stateOf, stateWords, turnOf } from './view.ts';

const SCREEN_LINES = 80;
const SCREEN_CHARS = 16_000;
/** How often a waited-for session is read again when its row does not change: a prompt lands without one. */
const LOOK_AGAIN_MS = 2000;

const down = (e: unknown): ToolResult => say({ summary: `The Gjetr host is not answering. Nothing was read.`, reason: 'host_unavailable', detail: why(e) }, true);

export async function find(c: Call, a: z.infer<typeof FindInput>): Promise<ToolResult> {
	let ws: Workspace;
	try {
		ws = await c.d.link.workspace();
	} catch (e) {
		return down(e);
	}
	const machines = ws.machines.map((m) => ({ name: m.name, state: machineState(m), ...(m.why ? { why: m.why } : {}) }));
	const only = a.machine === undefined ? undefined : (machines.find((m) => m.name === a.machine) ?? machines.find((m) => m.name.toLowerCase() === a.machine!.toLowerCase()));
	if (a.machine !== undefined && !only) return say({ summary: `There is no machine "${oneLine(a.machine, 80)}". Machines: ${machineNames(ws)}.`, reason: 'unknown_machine', machines }, true);
	const all = sessionsOf(ws);
	const found = all
		.filter((t) => (!only || t.machine === only.name) && (!a.state || stateOf(t) === a.state) && (!a.origin || t.origin === 'mcp') && (!a.query || matches(t, a.query)))
		.sort(byNeed);
	const shown = found.slice(0, a.limit ?? 30);
	const away = machines.filter((m) => m.state === 'unreachable' && (!only || m === only)).map((m) => m.name);
	const waiting = found.filter((t) => stateOf(t) === 'blocked').length;
	const filtered = !!(a.query || a.state || a.origin || only);
	const summary = [
		found.length
			? `${count(found.length, 'session')} on ${count(new Set(found.map((t) => t.machine)).size, 'machine')}${waiting ? `; ${waiting} ${waiting === 1 ? 'waits' : 'wait'} on an answer` : ''}.`
			: filtered
				? `No session matches${a.query ? ` "${oneLine(a.query, 80)}"` : ''}. ${count(all.length, 'session')} in all on ${machines.filter((m) => m.state === 'connected').map((m) => m.name).join(', ') || 'no machine'}.`
				: 'No sessions are running.',
		...(away.length ? [`${away.join(', ')} ${away.length === 1 ? 'is' : 'are'} unreachable, so what runs there is unknown.`] : []),
	].join(' ');
	return say({
		summary, now: new Date(c.now).toISOString(), machines, sessions: shown.map((t) => sessionOf(ws, t, c.now)),
		...(found.length > shown.length ? { not_shown: found.length - shown.length } : {}),
	});
}

type Looked = { page: AgentPage } | { screen: string; limited?: string } | { error: Said };

/** One look at the session: its turns, or its screen when that is asked for or all there is. */
async function look(c: Call, addr: string, id: string, a: z.infer<typeof ReadInput>): Promise<Looked> {
	const gone = { error: { summary: `${id} is no longer running. Nothing was read.`, reason: 'session_gone' } };
	let limited: string | undefined;
	if (a.view !== 'screen') {
		const rep = await c.request({ t: 'agent.read', addr, turns: a.turns ?? 1, ...(a.before_turn ? { before: a.before_turn } : {}) });
		if (!rep.code) {
			const page = AgentPage.safeParse(rep.body);
			return page.success ? { page: page.data } : { error: { summary: 'The host answered in a form this server cannot read.', reason: 'host_mismatch' } };
		}
		if (rep.code === 'unknown-terminal' || rep.code === 'exited') return gone;
		if (rep.code === 'not-ready') return { error: { summary: `The history of ${id} is still loading. Nothing is wrong; it can be read again in a moment.`, reason: 'not_ready' } };
		if (rep.code === 'stale') return { error: { summary: `${id} has no turn with that id now. Nothing was read.`, reason: 'unknown_turn' } };
		if (rep.code !== 'no-session') return { error: { summary: `The host could not read ${id}.`, reason: rep.code === 'bad-message' ? 'host_mismatch' : 'unavailable', detail: wordsOf(rep.body) } };
		limited = wordsOf(rep.body);
	}
	const rep = await c.request({ t: 'agent.screen', addr });
	if (!rep.code) {
		const s = AgentScreen.safeParse(rep.body);
		if (s.success) return { screen: s.data.text.trimEnd().split('\n').slice(-SCREEN_LINES).join('\n').slice(-SCREEN_CHARS), ...(limited ? { limited } : {}) };
	}
	if (rep.code === 'unknown-terminal') return gone;
	if (rep.code === 'not-agent') return { error: { summary: `${id} runs no coding agent. Nothing was read.`, reason: 'not_an_agent' } };
	return { error: { summary: `The screen of ${id} could not be read.`, reason: 'unavailable', detail: wordsOf(rep.body) } };
}

/** How long a turn that shows nothing yet counts as just begun: hc says so a moment later than the conversation. */
const BEGINNING_MS = 10_000;
/** The newest turn has its message and nothing else, and hc still says the session rests. */
const justBegun = (t: AgentPage['turns'][number] | undefined, now: number): boolean =>
	!!t && !t.live && t.outcome === undefined && !t.entries.length && t.ts !== undefined && Math.abs(now - Date.parse(t.ts)) < BEGINNING_MS;

type Row = Parameters<typeof stateOf>[0] | undefined;
const LANDING_MS = 10_000;
/** hc says the session rests, and the turn's own end is not in the conversation yet: its last words may be missing. */
const landing = (t: AgentPage['turns'][number] | undefined, row: Row, now: number): boolean =>
	!!t && !t.live && t.outcome === undefined && !!row && stateOf(row) === 'idle' && row.statusAt !== undefined && Math.abs(now - Date.parse(row.statusAt)) < LANDING_MS;

/** What a wait is for: the turn is over and nothing is on its way in, or the session asks for something. */
function restsNow(row: Row, l: Looked, now: number): 'turn_ended' | 'needs_answer' | null {
	if ('error' in l) return 'turn_ended';
	const state = row && stateOf(row);
	const page = 'page' in l ? l.page : null;
	if (state === 'blocked' || page?.pending) return 'needs_answer';
	const last = page?.turns.at(-1);
	// hc goes on saying `working` while background agents run, though the turn has said how it ended.
	const working = last ? last.live || justBegun(last, now) || landing(last, row, now) || (state === 'working' && last.outcome === undefined) : state === 'working';
	return working || page?.messages.some((m) => m.state === 'queued' || m.state === 'handed-over') ? null : 'turn_ended';
}

export async function read(c: Call, a: z.infer<typeof ReadInput>): Promise<ToolResult> {
	try {
		const ws = await c.d.link.workspace();
		const found = findSession(ws, a.session);
		if (!found.ok) return say({ summary: `${found.summary} Nothing was read.`, reason: found.reason, ...c.candidates(ws, found) }, true);
		const asked = idOf(ws, found.addr);
		const row = async (addr: string) => (await c.d.link.workspace()).terms.get(addr);
		const addrOf = (l: Looked) => ('page' in l ? l.page.addr : found.addr);
		let l = await look(c, found.addr, asked, a);
		let waited: { seconds: number; ended_by: string } | undefined;
		if (a.wait_seconds && a.before_turn === undefined && !('error' in l)) {
			const began = c.now;
			const end = Math.min(began + a.wait_seconds * 1000, c.now + c.left - 1500);
			let rests = restsNow(await row(addrOf(l)), l, c.now);
			if (!rests) {
				while (!rests && c.now < end) {
					await c.d.link.changed(Math.min(LOOK_AGAIN_MS, end - c.now));
					const again = await look(c, found.addr, asked, a).catch((e: unknown) => {
						if (c.left > 2000) throw e;
						return null; // the time ran out in the middle of a look: the last one stands
					});
					if (!again) break;
					l = again;
					rests = restsNow(await row(addrOf(l)), l, c.now);
				}
				waited = { seconds: Math.round((c.now - began) / 100) / 10, ended_by: rests ?? 'timeout' };
			}
		}
		if ('error' in l) return say(l.error, true);
		return say(answer(c, await c.d.link.workspace(), asked, addrOf(l), l, waited));
	} catch (e) {
		return gotNoAnswer(e) ? say({ summary: 'The Gjetr host did not answer in time. Nothing was read.', reason: 'host_unavailable', detail: why(e) }, true) : down(e);
	}
}

function answer(c: Call, ws: Workspace, asked: string, addr: string, l: Exclude<Looked, { error: unknown }>, waited: { seconds: number; ended_by: string } | undefined): Said {
	const id = idOf(ws, addr);
	const page = 'page' in l ? l.page : null;
	const session = c.session(ws, addr);
	const request = page?.pending ? requestOf(page.pending, ws.requireTap) : undefined;
	const last = page?.turns.at(-1);
	if (session && request) {
		// The row follows a moment after the card.
		if (session.state !== 'blocked') {
			session.state = 'blocked';
			delete session.state_since;
			delete session.state_age_s;
		}
		session.request = { id: request.id, kind: request.kind, summary: request.summary, answerable: request.answerable };
	}
	const who = session ? label(session) : id;
	const background = session?.state === 'working' && last && !last.live && last.outcome !== undefined;
	const now = !session
		? 'was read, and is not in the list of sessions now'
		: background
			? 'has ended its last turn and is still marked as working, as when background agents run'
			: session.state === 'idle' && justBegun(last, c.now)
				? 'has just got a message and has not begun its answer'
				: landing(last, ws.terms.get(addr), c.now)
					? 'has just come to rest, and the end of its reply may not be here yet'
					: stateWords(session);
	const summary = [
		id === asked ? '' : `${asked} is now ${id}.`,
		waited?.ended_by === 'timeout' ? `Waited ${span(waited.seconds)}.` : '',
		`${who} ${now}.`,
		page ? '' : 'limited' in l ? 'It has no conversation view; this is its screen.' : 'This is its screen.',
	].filter(Boolean).join(' ');
	return {
		summary,
		...(session ? { session } : {}),
		...(id === asked ? {} : { moved_to: id }),
		...(waited ? { waited } : {}),
		view: page ? 'turns' : 'screen',
		...(page ? { turns: page.turns.map((t) => turnOf(t, page.agent)), earlier_turns: page.earlier } : { screen: (l as { screen: string }).screen }),
		...(request ? { request } : {}),
		...(page?.messages.length ? { messages: page.messages.map(messageOf) } : {}),
		...(page?.info.model.current ? { model: page.info.model.current.label } : {}),
		...(page?.problem ? { problem: page.problem } : {}),
	};
}
