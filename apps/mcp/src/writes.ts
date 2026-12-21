// send_to_agent_session, start_agent_session and answer_agent_request. One rule holds them together: once a
// request has left for the host, only the host's own answer says what came of it. No answer is `unknown`, never
// a success and never "not sent", and nothing here asks a second time under a new id.
import { randomUUID } from 'node:crypto';
import { AgentPage, AgentReceipt, RepBodies, RepError } from '@gjetr/protocol/v3';
import type { z } from 'zod';
import { gotNoAnswer, say, why, wordsOf, type Call, type Said, type ToolResult } from './call.ts';
import type { Workspace } from './link.ts';
import type { AnswerInput, sendInput, Session, startInput } from './schemas.ts';
import { askedHash, type KnownStart, type StartTarget } from './starts.ts';
import { DELIVERY, decisionsOf, findSession, foldersLike, forLong, idOf, isFolderName, knownFolders, label, lastingOf, machineNames, nearFolders, oneLine, requestOf, span, stateOf, whyNot, type Card, type Folder } from './view.ts';

/** How long a message that was typed is watched for in the conversation. */
const LAND_MS = 8000;
const FIRST_LAND_MS = 6000;
const LOOK_AGAIN_MS = 700;
/** How long an answered request is given to go away. */
const GONE_MS = 3000;

const HOST_DOWN = 'The Gjetr host is not answering.';

const tooLong = (c: Call, message: string, nothing: string, more: Record<string, unknown>): ToolResult | null =>
	message.length <= c.d.settings.maxMessageChars
		? null
		: say({ summary: `The message is ${message.length.toLocaleString('en-US')} characters; the limit here is ${c.d.settings.maxMessageChars.toLocaleString('en-US')}. ${nothing}`, ...more, reason: 'message_too_long' }, true);

/** The host's codes as reasons a chat can act on. */
const REASONS: Record<string, string> = { 'no-session': 'no_conversation_view', 'unknown-terminal': 'session_gone', exited: 'session_gone', 'bad-message': 'host_mismatch', 'feature-off': 'host_mismatch' };
const reasonOf = (code: string | undefined): string => (code ? (REASONS[code] ?? code.replaceAll('-', '_')) : 'unavailable');

/** The receipt again until the message shows in the conversation, or the time is up. The last known one stands. */
async function untilLanded(c: Call, first: AgentReceipt, ms: number): Promise<AgentReceipt> {
	let r = first;
	const end = Math.min(c.now + ms, c.now + c.left - 1000);
	while (r.state === 'handed-over' && c.now < end) {
		await c.sleep(Math.min(LOOK_AGAIN_MS, end - c.now));
		try {
			const rep = await c.d.link.request({ t: 'agent.receipt', promptId: r.promptId }, Math.max(1, end - c.now));
			const next = rep.code ? null : AgentReceipt.safeParse(rep.body);
			if (next?.success) r = next.data;
		} catch {
			break;
		}
	}
	return r;
}

// ---------- send ----------

export async function send(c: Call, a: z.infer<ReturnType<typeof sendInput>>): Promise<ToolResult> {
	const no = (summary: string, reason: string, more: Record<string, unknown> = {}): ToolResult => say({ summary: `Not sent. ${summary}`, delivery: 'not_sent', reason, ...more }, true);
	const long = tooLong(c, a.message, 'Nothing was sent.', { delivery: 'not_sent' });
	if (long) return long;
	let ws: Workspace;
	try {
		ws = await c.d.link.workspace();
	} catch (e) {
		return no(HOST_DOWN, 'host_unavailable', { detail: why(e) });
	}
	const found = findSession(ws, a.session);
	if (!found.ok) return no(found.summary, found.reason, c.candidates(ws, found));
	const asked = idOf(ws, found.addr);
	// hc may go on saying that a Codex waiting on an approval works: a message steered in would wait unread.
	if (a.when === 'now' && found.term && stateOf(found.term) === 'blocked') return no(`${asked} is waiting on an answer (see session.request).`, 'blocked', { session: c.session(ws, found.addr) });
	const id = `mcp-${randomUUID()}`;
	const working = found.term?.status?.state === 'working';
	let when: 'now' | 'steer' | 'queue' = a.when === 'now' ? (working ? 'steer' : 'now') : 'queue';
	const ask = () => c.request({ t: 'agent.send', addr: found.addr, promptId: id, text: a.message, when, ...(a.allow_repeat ? { allowRepeat: true } : {}) });
	const done = (state: string) => c.log(`sends ${id} to ${asked}: ${state}`);

	let receipt: AgentReceipt;
	let posted = false;
	try {
		let rep = await ask();
		posted = true;
		// It began or ended a turn in between, and the host typed nothing: the other way in, under the same id.
		const refused = rep.code ? null : AgentReceipt.safeParse(rep.body);
		if (a.when === 'now' && refused?.success && refused.data.state === 'not-sent' && (refused.data.code === 'busy' || refused.data.code === 'not-working') && c.left > 2000) {
			when = refused.data.code === 'busy' ? 'steer' : 'now';
			rep = await ask();
		}
		if (rep.code) {
			done(`not_sent (${rep.code})`);
			return no('The host refused it.', reasonOf(rep.code), { message_id: id, detail: wordsOf(rep.body) });
		}
		receipt = AgentReceipt.parse(rep.body);
	} catch (e) {
		if (!posted && !gotNoAnswer(e)) {
			done('not_sent (host_unavailable)');
			return no(HOST_DOWN, 'host_unavailable', { detail: why(e) });
		}
		done('unknown');
		const now = c.session(await c.d.link.workspace().catch(() => ws), found.addr);
		return say({
			summary: `Not confirmed. The message was handed to the host for ${asked}, and no answer came in time. It may have arrived or may still arrive. Nothing more was sent; reading the session shows whether it landed.`,
			delivery: 'unknown', message_id: id, ...(now ? { session: now } : {}), reason: 'no_answer', detail: why(e),
		});
	}
	if (receipt.state === 'handed-over' && !receipt.repeatOf) receipt = await untilLanded(c, receipt, LAND_MS);
	done(`${DELIVERY[receipt.state]}${receipt.code ? ` (${receipt.code})` : ''}${receipt.repeatOf ? `, repeat of ${receipt.repeatOf}` : ''}`);
	return sent(c, await c.d.link.workspace().catch(() => ws), asked, receipt);
}

function sent(c: Call, ws: Workspace, asked: string, r: AgentReceipt): ToolResult {
	const id = idOf(ws, r.addr);
	const session = c.session(ws, r.addr);
	const who = session ? label(session) : id;
	const delivery = DELIVERY[r.state];
	const more = {
		delivery, message_id: r.repeatOf ?? r.promptId, ...(session ? { session } : {}), ...(id === asked ? {} : { moved_to: id }),
		...(r.repeatOf ? { repeat_of: { message_id: r.repeatOf, at: r.at, delivery } } : {}),
		...(r.reason ? { detail: r.reason } : {}),
	};
	if (r.repeatOf) {
		const ago = span(Math.max(0, (c.now - Date.parse(r.at)) / 1000));
		const how = { delivered: 'was delivered', sent: 'was typed, and has not shown up in the conversation yet', held: 'is held until its turn ends', not_sent: 'was not delivered', unknown: 'is not known to have arrived' }[delivery];
		return say({ summary: `The same message went to ${who} ${ago} ago and ${how}. It was not sent again.`, ...more, ...(delivery === 'not_sent' ? { reason: reasonOf(r.code) } : {}) });
	}
	switch (delivery) {
		case 'delivered':
			return say({ summary: `Delivered to ${who}${session?.state === 'working' ? '; it is working' : ''}.`, ...more });
		case 'sent':
			return say({ summary: `Typed into ${who}. It has not shown up in the conversation yet; reading the session shows when it does.`, ...more });
		case 'held':
			return say({
				summary: session?.state === 'blocked'
					? `Held for ${who}. It is waiting on an answer (see session.request), and will not read this until that is answered.`
					: session?.state === 'working'
						? `Held for ${who}, which is working${forLong(session)}. It is delivered when that turn ends.`
						: `Held for ${who}. It is delivered when the session is at rest.`,
				...more,
			});
		case 'unknown':
			return say({ summary: `Not confirmed. The message was handed over for ${who}, and it is not known whether it arrived. It may still arrive. Nothing more was sent; reading the session shows whether it landed.`, ...more });
		case 'not_sent': {
			const reason = reasonOf(r.code);
			const text: Record<string, string> = {
				blocked: `${who} is waiting on an answer (see session.request).`,
				session_gone: `${who} is no longer running.`,
				no_conversation_view: `${who} cannot take messages from here.`,
				removed: `It was taken out of the queue for ${who}.`,
			};
			return say({ summary: `Not sent. ${text[reason] ?? `${who} did not take it.`}`, ...more, reason }, true);
		}
	}
}

// ---------- start ----------

type StartArgs = z.infer<ReturnType<typeof startInput>>;
type Target = { ok: true; target: StartTarget } | { ok: false; summary: string; reason: string; candidates?: Folder[] };

/** Where it goes: the machine named, else for a folder's name the one machine that knows it, else the host's own. A path says nothing of its machine. */
function targetOf(c: Call, ws: Workspace, a: StartArgs): Target {
	const agent = a.agent ?? c.d.settings.defaultAgent;
	const cwd = a.folder.trim().replace(/(?<=.)\/+$/, '');
	const said = `"${oneLine(cwd, 120)}"`;
	const known = knownFolders(ws);
	if (!cwd.startsWith('/') && cwd !== '~' && !cwd.startsWith('~/') && !isFolderName(cwd)) return { ok: false, summary: `${said} is not a folder a machine can find.`, reason: 'folder_not_found', candidates: nearFolders(known, cwd) };
	let machine = ws.host;
	if (a.machine !== undefined) {
		const m = ws.machines.find((x) => x.name === a.machine) ?? ws.machines.find((x) => x.name.toLowerCase() === a.machine!.toLowerCase());
		if (!m) return { ok: false, summary: `There is no machine "${oneLine(a.machine, 80)}". Machines: ${machineNames(ws)}.`, reason: 'unknown_machine' };
		machine = m.name;
	} else if (isFolderName(cwd)) {
		const like = foldersLike(known, cwd);
		const on = [...new Set(like.map((f) => f.machine))];
		if (on.length > 1) return { ok: false, summary: `${said} is on ${on.length} machines: ${on.join(', ')}.`, reason: 'folder_ambiguous', candidates: like };
		machine = on[0] ?? ws.host;
	}
	if (ws.machines.find((m) => m.name === machine)?.state === 'unreachable') return { ok: false, summary: `${machine} is unreachable.`, reason: 'machine_unreachable' };
	return { ok: true, target: { machine, cwd, agent } };
}

/** Codes that say the request itself cannot be done as asked, so another like it is looked at afresh. */
const REFUSED = new Set(['no-folder', 'ambiguous-folder', 'unsupported']);

export async function start(c: Call, a: StartArgs): Promise<ToolResult> {
	const no = (summary: string, reason: string, more: Record<string, unknown> = {}): ToolResult => say({ summary: `${summary} Nothing was started.`, started: false, reason, ...more }, true);
	const long = tooLong(c, a.message, 'Nothing was started.', { started: false });
	if (long) return long;
	let ws: Workspace;
	try {
		ws = await c.d.link.workspace();
	} catch (e) {
		return no(HOST_DOWN, 'host_unavailable', { detail: why(e) });
	}
	// From here to the request nothing is waited for, so two calls alike cannot both take it for a new one.
	const rest = [a.message, a.name ?? null, a.model ?? null, a.effort ?? null];
	const { starts } = c.d;
	const raw = askedHash([a.folder, a.machine ?? null, a.agent ?? null, ...rest]);
	let known: KnownStart | undefined;
	let s: KnownStart;
	try {
		known = starts.find(raw);
		if (!known) {
			const t = targetOf(c, ws, a);
			if (!t.ok) return no(t.summary, t.reason, t.candidates?.length ? { candidates: t.candidates.slice(0, 20) } : {});
			const { machine, cwd, agent } = t.target;
			const resolved = askedHash([machine, cwd, agent, ...rest]);
			known = starts.find(resolved);
			s = known ?? { ...t.target, startId: `mcp-${randomUUID()}`, at: new Date(c.now).toISOString(), settled: false };
			starts.put([raw, resolved], s);
		} else s = known;
	} catch (e) {
		c.d.log('error', `mcp: the list of starts cannot be kept: ${why(e)}`);
		return no('This server cannot keep its list of starts, so a repeat could not be told from the first.', 'cannot_record');
	}
	const note = (f: () => void): void => {
		try {
			f();
		} catch (e) {
			c.d.log('error', `mcp: the list of starts cannot be kept: ${why(e)}`); // it stays as it was: the same start, for longer
		}
	};
	const what = `starts ${s.agent} on ${s.machine} (${s.startId})`;
	const maybe = (detail: string): ToolResult => {
		c.log(`${what}: start_unknown`);
		return say({
			summary: 'The start is not confirmed. A session may exist, and nothing more was done. The same call again looks for it and never starts a second one; find_agent_sessions with origin "chat" lists it once it shows. If it never does, a different name makes this a new start.',
			reason: 'start_unknown', first_message: { delivery: 'unknown', message_id: s.startId }, detail,
		}, true);
	};

	let rep;
	try {
		rep = await c.request({
			t: 'term.start', cwd: s.cwd, agent: s.agent, prompt: a.message, startId: s.startId, origin: 'mcp',
			...(s.machine === ws.host ? {} : { machine: s.machine }), ...(a.name ? { name: a.name } : {}), ...(a.model ? { model: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}),
		});
	} catch (e) {
		if (gotNoAnswer(e)) return maybe(why(e));
		if (known) return maybe(`${HOST_DOWN} An earlier call like this one may have started it.`);
		note(() => starts.forget(s.startId));
		c.log(`${what}: not started (host_unavailable)`);
		return no(HOST_DOWN, 'host_unavailable', { detail: why(e) });
	}
	if (rep.code) {
		// An id the host has for something else says nothing about the session it did start.
		if (rep.code === 'start-unknown' || rep.code === 'prompt-id-used' || (known && !REFUSED.has(rep.code))) return maybe(wordsOf(rep.body));
		note(() => starts.forget(s.startId));
		c.log(`${what}: not started (${rep.code})`);
		return refusedStart(ws, s, a.name, rep.code, rep.body, no);
	}
	const b = RepBodies['term.start'].safeParse(rep.body);
	if (!b.success) return maybe('The host answered in a form this server cannot read.');
	const { again, state, trust, message } = b.data;
	const ended = state === 'ended';
	note(() => (ended ? starts.forget(s.startId) : starts.settle(s.startId)));
	const watch = message?.state === 'handed-over' && !ended && (again || trust !== 'untrusted');
	const receipt = watch ? await untilLanded(c, message, FIRST_LAND_MS) : message;
	const addr = receipt?.addr ?? b.data.addr;
	let now = await c.d.link.workspace().catch(() => ws);
	for (const end = c.now + Math.min(1000, c.left); !now.terms.has(addr) && c.now < end; ) {
		if (!(await c.d.link.changed(end - c.now))) break;
		now = await c.d.link.workspace().catch(() => ws);
	}
	const session = c.session(now, addr);
	const id = idOf(now, addr);
	const delivery = receipt ? DELIVERY[receipt.state] : 'unknown';
	c.log(`${what}: ${again ? 'already ' : ''}started ${id}${ended ? ', ended' : ''}, first message ${delivery}`);
	const out: Omit<Said, 'summary'> = {
		started: true, session_id: id, ...(session ? { session } : {}), first_message: { delivery, message_id: s.startId },
		...(again ? { already_started: true } : {}), ...(receipt?.reason ? { detail: receipt.reason } : {}),
	};
	const first = {
		delivered: 'It has the first message.', sent: 'Its first message has not shown up in the conversation yet.', held: 'Its first message is held until it is at rest.',
		not_sent: 'The first message did not reach it.', unknown: 'Whether it has the first message is not confirmed; reading the session shows it.',
	}[delivery];
	if (again) {
		const ago = span(Math.max(0, (c.now - Date.parse(s.at)) / 1000));
		if (ended) return say({ summary: `This was already started ${ago} ago as ${id}, and that session has ended. Nothing was started now; the same call again starts a new one.`, ...out, reason: 'session_ended' });
		return say({ summary: `This was already started ${ago} ago as ${id}. No second session was started. ${state === 'unknown' ? 'Its machine does not say how it is now.' : first} For another one like it on purpose, give it a different name.`, ...out });
	}
	const began = `Started ${id} (${s.agent}) on ${s.machine}`;
	if (ended) return say({ summary: `${began}, but its agent ended at once. The same call again starts a new one.`, ...out, reason: 'ended_at_once' });
	if (trust === 'untrusted' && delivery === 'sent') {
		return say({ summary: `${began}, but Claude Code has not been trusted with that folder there, so it is showing its trust dialog and has not read the first message. Accepting the dialog in the terminal or the Gjetr app lets it begin.`, ...out, reason: 'folder_not_trusted' });
	}
	if (delivery === 'sent') return say({ summary: `${began}. Its first message went with the start and has not shown up in the conversation yet. If it stays so, the screen (read_agent_session, view "screen") shows what it waits on.`, ...out, reason: 'not_begun' });
	return say({ summary: `${began}. ${first}`, ...out, ...(delivery === 'not_sent' ? { reason: 'first_message_not_sent' } : {}) });
}

function refusedStart(ws: Workspace, s: KnownStart, name: string | undefined, code: string, body: unknown, no: (summary: string, reason: string, more?: Record<string, unknown>) => ToolResult): ToolResult {
	const said = `"${oneLine(s.cwd, 120)}"`;
	const detail = wordsOf(body);
	const folders = (RepError.safeParse(body).data?.folders ?? []).map((folder) => ({ machine: s.machine, folder }));
	const near = () => nearFolders(knownFolders(ws).filter((f) => f.machine === s.machine), s.cwd);
	/** The same path on other machines: it was looked for on this one only. */
	const elsewhere = () => foldersLike(knownFolders(ws), s.cwd).filter((f) => f.machine !== s.machine);
	const list = (candidates: Folder[]) => (candidates.length ? { candidates: candidates.slice(0, 20) } : {});
	switch (code) {
		case 'ambiguous-folder':
			return no(`${said} names ${folders.length} folders on ${s.machine}.`, 'folder_ambiguous', list(folders));
		case 'no-folder':
			return isFolderName(s.cwd)
				? no(`No folder named ${said} is known on ${s.machine}.`, 'folder_not_found', list(near()))
				: no(`${said} does not exist on ${s.machine}.`, 'folder_missing', list([...elsewhere(), ...near()]));
		default:
			return no(`${s.machine} could not start ${s.agent}; detail says why.${name ? ` A name that another session has is refused.` : ''}`, code === 'unavailable' && s.agent === 'codex' && s.machine !== ws.host ? 'agent_unavailable' : reasonOf(code), { detail });
	}
}

// ---------- answer ----------

export async function answer(c: Call, a: z.infer<typeof AnswerInput>): Promise<ToolResult> {
	const no = (summary: string, reason: string, more: Record<string, unknown> = {}): ToolResult => say({ summary: `Not answered. ${summary}`, outcome: 'not_answered', reason, ...more }, true);
	const brief = (r: ReturnType<typeof requestOf>) => ({ id: r.id, kind: r.kind, summary: r.summary });
	let ws: Workspace;
	let card: Card | null;
	let addr: string;
	let id: string;
	try {
		ws = await c.d.link.workspace();
		const found = findSession(ws, a.session);
		if (!found.ok) return no(found.summary, found.reason, c.candidates(ws, found));
		id = idOf(ws, found.addr);
		const rep = await c.request({ t: 'agent.read', addr: found.addr, turns: 1 });
		const page = rep.code ? null : AgentPage.safeParse(rep.body);
		if (rep.code === 'no-session' && found.term?.request) return no('This kind of request cannot be answered from here; it is answered in the terminal or the Gjetr app.', 'not_answerable', { session: c.session(ws, found.addr) });
		if (!page?.success) return no(rep.code === 'unknown-terminal' || rep.code === 'exited' ? `${id} is no longer running.` : `${id} could not be read, so what it asks is not known.`, rep.code ? reasonOf(rep.code) : 'host_mismatch', { detail: wordsOf(rep.body) });
		card = page.data.pending;
		addr = page.data.addr;
		id = idOf(ws, addr);
	} catch (e) {
		return no(HOST_DOWN, 'host_unavailable', { detail: why(e) });
	}
	const session = () => {
		const s = c.session(ws, addr);
		return s ? { session: s } : {};
	};
	if (!card || card.id !== a.request_id) {
		return no(`That request is no longer waiting on ${id}; it was answered elsewhere, or the agent moved on.${card ? ' Another one is showing now.' : ''}`, 'request_gone', { ...session(), ...(card ? { request: brief(requestOf(card, ws.requireTap)) } : {}) });
	}
	const request = brief(requestOf(card, ws.requireTap));
	const not = whyNot(card, ws.requireTap);
	if (not) return no(not.why, not.reason, { ...session(), request });
	const offered = decisionsOf(card);
	if (!offered.includes(a.decision)) return no(`This request offers: ${offered.join(', ') || 'nothing that can be chosen here'}.`, 'not_offered', { ...session(), request });

	const done = (how: string) => c.log(`answers ${a.request_id} on ${id} with ${a.decision}: ${how}`);
	const unsure = async (detail: string): Promise<ToolResult> => {
		done('unknown');
		ws = await c.d.link.workspace().catch(() => ws);
		return say({ summary: `Not confirmed. The answer was handed over for ${id}, and it is not known whether the agent took it. Nothing more was sent; read_agent_session shows whether the session moved on.`, outcome: 'unknown', reason: 'no_answer', request, ...session(), detail });
	};
	let rep;
	try {
		rep = await c.request({ t: 'term.answer', addr, requestId: a.request_id, answer: a.decision === 'deny' ? 'deny' : 'approve', ...(a.decision === 'approve' ? { once: true } : {}) });
	} catch (e) {
		if (gotNoAnswer(e)) return unsure(why(e));
		done('not_answered (host_unavailable)');
		return no(HOST_DOWN, 'host_unavailable', { detail: why(e), request });
	}
	if (rep.code) {
		done(`not_answered (${rep.code})`);
		ws = await c.d.link.workspace().catch(() => ws);
		return no(rep.code === 'tap-required' ? 'This host is set to require a tap in the Gjetr app for approvals.' : 'The host did not send it.', reasonOf(rep.code), { detail: wordsOf(rep.body), request, ...session() });
	}
	const b = RepBodies['term.answer'].safeParse(rep.body);
	if (!b.success || b.data.outcome === 'uncertain') return unsure(b.data?.error ?? 'The host answered in a form this server cannot read.');
	if (!b.data.ok) {
		done(`not_answered (${b.data.outcome ?? 'refused'})`);
		return b.data.outcome === 'gone'
			? no(`That request is no longer waiting on ${id}; it was answered elsewhere, or the agent moved on.`, 'request_gone', { request, ...session() })
			: no('The host did not send it.', 'unavailable', { detail: b.data.error ?? '', request, ...session() });
	}
	if (!(await wentAway(c, addr, a.request_id))) return unsure('The request was still showing when it was last looked at.');
	done(`answered${b.data.sent ? ` (${b.data.sent})` : ''}`);
	ws = await c.d.link.workspace().catch(() => ws);
	// Its row follows a moment later.
	for (const end = c.now + Math.min(1000, c.left); ws.terms.get(addr)?.request?.id === a.request_id && c.now < end; ) if (!(await c.d.link.changed(end - c.now))) break;
	const lasting = a.decision === 'approve_always' ? (b.data.sent?.includes('acceptForSession') ? 'The same request for the rest of this session' : lastingOf(card)) : undefined;
	const s = c.session(ws, addr);
	const did = a.decision === 'deny' ? 'Denied' : a.decision === 'approve' ? 'Approved once' : 'Approved, and what allowed_from_now_on says is allowed without asking';
	return say({ summary: `${did}: request ${oneLine(a.request_id, 80)} on ${s ? label(s) : id}.${s?.state === 'working' ? ' It is working again.' : ''}`, outcome: 'answered', request, ...(lasting ? { allowed_from_now_on: lasting } : {}), ...session() });
}

/** The answered request is no longer the one showing. */
async function wentAway(c: Call, addr: string, requestId: string): Promise<boolean> {
	const end = c.now + Math.min(GONE_MS, c.left - 500);
	for (;;) {
		try {
			const rep = await c.d.link.request({ t: 'agent.read', addr, turns: 1 }, Math.max(1, end - c.now));
			const page = rep.code ? null : AgentPage.safeParse(rep.body);
			if (page?.success && page.data.pending?.id !== requestId) return true;
		} catch {
			return false;
		}
		if (c.now >= end) return false;
		await c.sleep(Math.min(LOOK_AGAIN_MS, Math.max(1, end - c.now)));
	}
}
