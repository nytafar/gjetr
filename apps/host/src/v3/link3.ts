// One protocol 3 link on the host (design 11), the only kind since v1 was retired (#37): the engine and the
// features behind it still speak v1's vocabulary, so calls, lines, terminals and the pages' requests are
// served by v1's handlers.
//
// - The engine gets an ordinary v1 link: the shell's messages are v1's with `v` and `t` put back, and its
//   answers go out as v1's bodies without them. It is told of no feature but `park`: the features are
//   opened here, right after the welcome, so the subscriptions can be routed.
// - The workspace is always followed (the alert set is made from it) and goes to the link only while it
//   is subscribed. Its epoch is this host process: a page that resumes with the rev it holds gets nothing.
// - Sessions are the session service's (its own epoch and rev per session, Track3).
// - A page's `req` is v1's request with `rid` as its reqId; whatever answers that reqId goes back as `rep`.
import {
	LinkCore,
	parseClientMessage,
	ProtocolError,
	TermFrameKind,
	type Clock,
	type ClientMessage,
	type HostMessage,
	type Machine,
	type Space,
	type Term,
} from '@gjetr-live/protocol';
import {
	bodyJson,
	CLOSE,
	MAX_SUBS,
	MAX_TERM_DATA_V3,
	PageRequest,
	SHELL_FROM_CLIENT,
	TermWatch,
	VoiceRequest,
	What,
	type AlertsBody,
	type Header,
	type What as WhatT,
} from '@gjetr-live/protocol/v3';
import { FEATURE_MESSAGES, type FeatureMessage, type Features, type FeatureSession } from '@gjetr-live/engine';
import type { ServerLink3 } from '@gjetr-live/transport/ws-host';
import type { Dictations } from '../voice/dictation.ts';
import { alertSet } from './alerts.ts';

/** The caps the host serves; the welcome names those the client asked for too. */
export const HOST_CAPS = ['calls', 'alerts', 'subs', 'term', 'usage', 'park', 'session-markdown'] as const;

const BOOT = Date.now().toString(36);
/** The workspace feed's rev counts from this process's start. */
export const WORKSPACE_EPOCH = `w.${BOOT}`;
let linkSeq = 0;

export interface Link3Deps {
	engine: { attach(link: LinkCore<ClientMessage, HostMessage>, device: ServerLink3['device']): void };
	features?: Features;
	clock: Clock;
	log: (level: 'info' | 'warn' | 'error', msg: string) => void;
	/** The first line of the last answer in a terminal's session: a done alert's `last`. */
	answerLine?: (addr: string) => Promise<string | null>;
	/** Dictation through the host (design 12); served as the `voice` cap when set. */
	dictation?: Dictations;
}

/** A page request for dictation (`voice.*`), told apart before the v1 vocabulary is tried. */
function isVoice(body: unknown): boolean {
	const t = (body as { t?: unknown } | null)?.t;
	return typeof t === 'string' && t.startsWith('voice.');
}

/** Done alerts' `last`, by alert id, shared by the links: each answer is read once. */
const LAST = new Map<string, string | null>();
const ASKING = new Map<string, { since: number; done: Promise<void> }>();
const LAST_KEPT = 300;

/** How long a new done alert waits for its line before it goes without one. */
export const LAST_WAIT_MS = 3000;
/** A done alert this much older than now is not new: it is sent at once, its line following when read. */
export const FRESH_MS = 15_000;

/**
 * Fills in done alerts' `last` from what is read already, and starts reading what is not. A done alert
 * whose line is being read is held back for up to LAST_WAIT_MS (so the phone does not notify twice), then
 * goes without it. [again] runs when a read is in; the answer is how long until a held alert goes anyway.
 */
export function fillLast(body: AlertsBody, read: (addr: string) => Promise<string | null>, again: () => void, now: number): number | null {
	let wait: number | null = null;
	const out: AlertsBody['alerts'] = [];
	for (const a of body.alerts) {
		if (a.kind !== 'done') {
			out.push(a);
			continue;
		}
		const known = LAST.get(a.id);
		if (known) {
			out.push({ ...a, last: known });
			continue;
		}
		if (known === null) {
			out.push(a);
			continue;
		}
		let asking = ASKING.get(a.id);
		if (!asking) {
			const p = read(a.addr)
				.catch(() => null)
				.then((line) => {
					LAST.set(a.id, line);
					while (LAST.size > LAST_KEPT) LAST.delete(LAST.keys().next().value!);
				})
				.finally(() => ASKING.delete(a.id));
			asking = { since: now, done: p };
			ASKING.set(a.id, asking);
		}
		void asking.done.then(again);
		// Only a turn that just ended waits: one this host first sees long after (a restart, a new link's
		// first set) goes at once, so a phone that already shows it does not see it leave and come back.
		const ended = Date.parse(a.at);
		const fresh = Number.isNaN(ended) || now - ended < FRESH_MS;
		const left = asking.since + LAST_WAIT_MS - now;
		if (fresh && left > 0) wait = wait === null ? left : Math.min(wait, left);
		else out.push(a);
	}
	body.alerts = out;
	return wait;
}

type Body = { t: string } & Record<string, unknown>;
interface WorkspaceCopy {
	rev: number;
	content: { machines: Machine[]; spaces: Space[]; terms: Term[] } & Record<string, unknown>;
}

/**
 * A page's `rid` as the reqId v1's handlers answer: its own namespace, so a shell's reqId (a terminal
 * attach) can never be taken for a page's request. A shell reqId that starts with it is refused.
 */
const RID = '~p:';

/** A folder's last part, as the phone names a terminal without a name or title. */
function folderName(cwd: string | undefined): string {
	const f = (cwd ?? '').replace(/\/+$/, '');
	return f.slice(f.lastIndexOf('/') + 1).trim();
}

const CLOSE_FOR: Record<string, number> = { replaced: CLOSE.replaced, 'shutting-down': CLOSE.shuttingDown, 'no-common-protocol': CLOSE.protocolError };

export function serveLink3(link: ServerLink3, d: Link3Deps): void {
	const caps = new Set(link.hello.caps);
	const alertsEpoch = `a.${BOOT}.${(++linkSeq).toString(36)}`;
	const subs = new Map<number, WhatT>();
	const pageRids = new Set<string>();
	const watched = new Map<string, { json: string; last: Term | null }>();
	const firstSeen = new Map<string, number>();
	let ws: WorkspaceCopy | null = null;
	let wsSub: number | null = null;
	let alertsSub: number | null = null;
	let alerts: { json: string; rev: number; body: AlertsBody | null } = { json: '', rev: 0, body: null };
	let alertTimer: (() => void) | null = null;
	let fs: FeatureSession | null = null;
	let opened = false;
	let ended = false;
	const early: Array<[Header, Uint8Array]> = [];
	/** This link, as the owner of its dictation takes. */
	const owner = {};

	const send = (header: Header, body?: unknown) => {
		if (!ended) link.send(header, body);
	};
	const error = (code: string, message: string) => send({ t: 'error' }, { code, message: message.slice(0, 400), fatal: false });

	// ---------- the engine's side: a v1 link ----------

	const core = new LinkCore<ClientMessage, HostMessage>(
		(m) => out(m as unknown as Body),
		(reason) => link.close(CLOSE_FOR[reason] ?? CLOSE.normal, reason),
	);

	/** A v1 message from the engine or a feature, as protocol 3 has it. */
	function out(m: Body): void {
		const { v: _v, t, ...rest } = m;
		if (t === 'welcome') return welcome(rest);
		if (t === 'workspace' || t === 'workspace.patch') return workspace(t, rest);
		const reqId = rest.reqId;
		if (typeof reqId === 'string' && reqId.startsWith(RID) && pageRids.delete(reqId.slice(RID.length))) {
			const rid = reqId.slice(RID.length);
			const { reqId: _r, ...answer } = rest;
			if (t === 'error') return send({ t: 'rep', rid, code: String(rest.code ?? 'error').slice(0, 60) }, { message: String(rest.message ?? '') });
			return send({ t: 'rep', rid }, t === 'ack' ? {} : answer);
		}
		send({ t }, Object.keys(rest).length ? rest : undefined);
	}

	function welcome(rest: Record<string, unknown>): void {
		const { features: _f, protocol: _p, ...body } = rest;
		send({ t: 'welcome' }, { ...body, caps: [...HOST_CAPS, ...(d.dictation ? ['voice'] : [])].filter((c) => caps.has(c)) });
		if (d.features) {
			const offered = d.features.offered();
			fs = d.features.open({
				device: link.device,
				features: new Set(offered),
				send: (b) => out(b as Body),
				sendBinary: termOut,
				v3: {
					sub(sub, t, epoch, rev, body) {
						if (subs.has(sub)) send({ t, sub, epoch, rev }, body);
					},
					end(sub, code, message) {
						if (!subs.delete(sub)) return;
						send({ t: 'sub.end', sub, code }, message ? { message } : undefined);
					},
					rep(reqId, body, code) {
						const rid = reqId.startsWith(RID) ? reqId.slice(RID.length) : reqId;
						pageRids.delete(rid);
						send({ t: 'rep', rid, ...(code ? { code } : {}) }, body);
					},
				},
			});
		}
		opened = true;
		for (const s of link.hello.subs ?? []) subscribe(s.sub, s.what, s.epoch, s.rev);
		for (const [h, b] of early.splice(0)) control(h, b);
	}

	// ---------- the workspace and the alert set ----------

	function workspace(t: 'workspace' | 'workspace.patch', rest: Record<string, unknown>): void {
		const { rev, ...body } = rest as { rev: number } & Record<string, unknown>;
		if (t === 'workspace') {
			ws = { rev, content: body as WorkspaceCopy['content'] };
			if (wsSub !== null) send({ t: 'sub.snap', sub: wsSub, epoch: WORKSPACE_EPOCH, rev }, ws.content);
		} else if (ws) {
			const p = body as { terms?: Term[]; removed?: string[]; spaces?: Space[]; machines?: Machine[] };
			const c = ws.content;
			if (p.terms?.length || p.removed?.length) {
				const changed = new Map((p.terms ?? []).map((x) => [x.addr, x] as const));
				const gone = new Set(p.removed ?? []);
				const terms = c.terms.filter((x) => !gone.has(x.addr)).map((x) => changed.get(x.addr) ?? x);
				for (const [addr, x] of changed) if (!c.terms.some((y) => y.addr === addr)) terms.push(x);
				c.terms = terms;
			}
			if (p.spaces) c.spaces = p.spaces;
			if (p.machines) c.machines = p.machines;
			ws.rev = rev;
			if (wsSub !== null) send({ t: 'sub.patch', sub: wsSub, epoch: WORKSPACE_EPOCH, rev }, body);
		}
		refreshAlerts();
		refreshWatches();
	}

	function refreshAlerts(): void {
		alertTimer?.();
		alertTimer = null;
		if (!ws || ended) return;
		const now = d.clock.now();
		const { body, nextChange } = alertSet({ terms: ws.content.terms, machines: ws.content.machines }, now, firstSeen);
		const held = d.answerLine ? fillLast(body, d.answerLine, refreshAlerts, now) : null;
		const json = JSON.stringify(body);
		if (json !== alerts.json) {
			alerts = { json, rev: alerts.rev + 1, body };
			if (alertsSub !== null) send({ t: 'sub.snap', sub: alertsSub, epoch: alertsEpoch, rev: alerts.rev }, body);
		}
		const next = [nextChange === null ? null : nextChange - now, held].filter((x): x is number => x !== null);
		if (next.length) alertTimer = d.clock.after(Math.max(0, Math.min(...next)) + 1, refreshAlerts);
	}

	/**
	 * A terminal gone whose line lives on in another (a Codex started from the phone: its server terminal,
	 * then its TUI on the same line once the first turn starts): where the line went.
	 */
	function movedTo(t: Term | null, k: Term | null): { movedTo: string } | null {
		if (t || !k?.lineId) return null;
		const next = ws?.content.terms.find((x) => x.lineId === k.lineId && x.addr !== k.addr);
		return next ? { movedTo: next.addr } : null;
	}

	/** `term.info` for each watched terminal whose facts changed. */
	function refreshWatches(): void {
		for (const [addr, w] of watched) {
			const t = ws?.content.terms.find((x) => x.addr === addr) ?? null;
			if (t) w.last = t;
			const k = t ?? w.last;
			const info = {
				addr,
				live: t !== null,
				name: (k?.name || k?.title || folderName(k?.cwd) || addr).slice(0, 300),
				machine: k?.machine ?? '',
				...(k?.where ? { where: k.where.slice(0, 300) } : {}),
				...(k?.agent ? { agent: k.agent } : {}),
				attention: t?.attention ?? 'idle',
				...(k?.size && k.size.cols > 0 && k.size.rows > 0 ? { cols: k.size.cols, rows: k.size.rows } : {}),
				...(k ? { isAgent: k.isAgent } : {}),
				...(k?.session ? { session: k.session } : {}),
				...(k?.sessionWhy ? { sessionWhy: k.sessionWhy.slice(0, 300) } : {}),
				...(k?.lineId ? { lineId: k.lineId } : {}),
				...(k?.cwd ? { cwd: k.cwd.slice(0, 1000) } : {}),
				...(t?.status?.state === 'error' ? { error: true as const } : {}),
				...(movedTo(t, k) ?? {}),
			};
			const json = JSON.stringify(info);
			if (json === w.json) continue;
			w.json = json;
			send({ t: 'term.info' }, info);
		}
	}

	// ---------- subscriptions ----------

	function subscribe(sub: number, what: WhatT, epoch?: string, rev?: number): void {
		if (!subs.has(sub) && subs.size >= MAX_SUBS) return send({ t: 'sub.end', sub, code: 'too-many' }, { message: `At most ${MAX_SUBS} subscriptions per link.` });
		const had = subs.get(sub);
		if (had) unsubscribe(sub);
		subs.set(sub, what);
		switch (what.kind) {
			case 'workspace':
				if (!ws) return void (subs.delete(sub), send({ t: 'sub.end', sub, code: 'unsupported' }));
				wsSub = sub;
				if (epoch !== WORKSPACE_EPOCH || rev !== ws.rev) send({ t: 'sub.snap', sub, epoch: WORKSPACE_EPOCH, rev: ws.rev }, ws.content);
				return;
			case 'alerts':
				if (!ws || !alerts.body) return void (subs.delete(sub), send({ t: 'sub.end', sub, code: 'unsupported' }));
				alertsSub = sub;
				if (epoch !== alertsEpoch || rev !== alerts.rev) send({ t: 'sub.snap', sub, epoch: alertsEpoch, rev: alerts.rev }, alerts.body);
				return;
			case 'session':
				if (!fs?.sub) return void (subs.delete(sub), send({ t: 'sub.end', sub, code: 'unsupported' }));
				return fs.sub(sub, what.addr, epoch, rev);
		}
	}

	function unsubscribe(sub: number): void {
		const what = subs.get(sub);
		if (!what) return;
		subs.delete(sub);
		if (what.kind === 'workspace' && wsSub === sub) wsSub = null;
		if (what.kind === 'alerts' && alertsSub === sub) alertsSub = null;
		if (what.kind === 'session') fs?.unsub?.(sub);
	}

	// ---------- from the client ----------

	/** A v1 client message to whoever serves it. */
	function route(m: ClientMessage): void {
		if (FEATURE_MESSAGES.has(m.t)) {
			if (fs) return fs.message(m as FeatureMessage);
			const reqId = 'reqId' in m ? (m.reqId as string) : undefined;
			if (reqId?.startsWith(RID) && pageRids.delete(reqId.slice(RID.length))) return send({ t: 'rep', rid: reqId.slice(RID.length), code: 'feature-off' }, { message: `${m.t} is not served here` });
			return error('feature-off', `${m.t} is not served here`);
		}
		core.deliver(m);
	}

	function v1(t: string, body: unknown): ClientMessage | null {
		const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
		return parseClientMessage({ ...obj, v: 1, t });
	}

	function control(header: Header, raw: Uint8Array): void {
		if (!opened) return void early.push([header, raw]);
		const t = header.t;
		try {
			switch (t) {
				case 'hello':
				case 'pong':
					return;
				case 'ping':
					return send({ t: 'pong' }, bodyJson(raw));
				case 'sub': {
					const w = What.safeParse(bodyJson(raw));
					if (!w.success || typeof header.sub !== 'number') return error('bad-message', 'a sub without a subscription id or a known what');
					return subscribe(header.sub, w.data, typeof header.epoch === 'string' ? header.epoch : undefined, typeof header.rev === 'number' ? header.rev : undefined);
				}
				case 'unsub':
					if (typeof header.sub === 'number') unsubscribe(header.sub);
					return;
				case 'req': {
					const rid = header.rid;
					if (typeof rid !== 'string' || !rid) return error('bad-message', 'a req without its rid');
					const reqBody = bodyJson(raw);
					if (isVoice(reqBody)) return voice(rid, reqBody);
					const p = PageRequest.safeParse(reqBody);
					if (!p.success) return send({ t: 'rep', rid, code: 'bad-message' }, { message: 'Not a request this host knows.' });
					const m = v1(p.data.t, { ...p.data, reqId: `${RID}${rid}` });
					if (!m) return send({ t: 'rep', rid, code: 'bad-message' }, { message: 'Not a request this host knows.' });
					pageRids.add(rid);
					return route(m);
				}
				case 'term.watch': {
					const w = TermWatch.safeParse(bodyJson(raw));
					if (!w.success) return error('bad-message', 'a term.watch without addr and on');
					if (!w.data.on) return void watched.delete(w.data.addr);
					watched.set(w.data.addr, { json: '', last: null });
					return refreshWatches();
				}
			}
			if (!(t in SHELL_FROM_CLIENT)) return error('bad-message', `${t} is not a message a shell sends`);
			const body = bodyJson(raw) as { reqId?: unknown } | undefined;
			if (typeof body?.reqId === 'string' && body.reqId.startsWith(RID)) return error('bad-message', `a shell's reqId may not start with ${RID}`);
			const m = v1(t, body);
			if (m) route(m);
		} catch (e) {
			error('bad-message', e instanceof ProtocolError ? e.message : `${t}: ${String(e)}`);
		}
	}

	// ---------- terminal frames ----------

	/** v1's frame to protocol 3's: DATA in pieces of at most 60 KiB. */
	function termOut(frame: Uint8Array): void {
		if (frame.length <= 5 + MAX_TERM_DATA_V3 || frame[4] !== TermFrameKind.Data) return link.sendTerm(frame);
		for (let at = 5; at < frame.length; at += MAX_TERM_DATA_V3) {
			const piece = frame.subarray(at, Math.min(frame.length, at + MAX_TERM_DATA_V3));
			const out = new Uint8Array(5 + piece.length);
			out.set(frame.subarray(0, 5));
			out.set(piece, 5);
			link.sendTerm(out);
		}
	}

	/** A dictation request: outside the v1 vocabulary, answered by the host's dictation. */
	function voice(rid: string, body: unknown): void {
		const v = VoiceRequest.safeParse(body);
		if (!v.success) return send({ t: 'rep', rid, code: 'bad-message' }, { message: 'Not a voice request this host knows.' });
		if (!d.dictation || !caps.has('voice')) return send({ t: 'rep', rid, code: 'feature-off' }, { message: 'Dictation is not served here.' });
		d.dictation.answer(owner, v.data).then(
			(a) => send({ t: 'rep', rid, ...(a.code ? { code: a.code } : {}) }, a.body),
			(e: unknown) => send({ t: 'rep', rid, code: 'internal' }, { message: String(e).slice(0, 400) }),
		);
	}

	link.on({
		control,
		term: (frame) => fs?.binary(frame),
		ended(reason) {
			ended = true;
			alertTimer?.();
			fs?.close();
			fs = null;
			d.dictation?.drop(owner);
			core.ended({ reason });
		},
	});
	d.engine.attach(core, link.device);
	core.deliver({ v: 1, t: 'hello', protocols: [1], app: link.hello.app, ...(caps.has('park') ? { features: ['park'] } : {}) } as ClientMessage);
}
