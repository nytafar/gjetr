// A page's link to the session service in-process, as protocol 3 has it (design 11): a session is followed
// by a subscription (`sub.snap`, `sub.patch`, `sub.end`), `session.earlier` is answered with a `rep`, and the
// rest of what the service says goes through `send` as v1's bodies (link3.ts turns those into `rep`s and
// shell messages on the wire). The session tests drive the service through it.
import { hostMessage, parseHostMessage, type HostBody, type HostMessage } from '@gjetr-live/protocol';
import type { FeatureMessage, FeatureSession } from '@gjetr-live/engine';
import { applyTurnPatch3, SessionPage3, SessionPatch3, SessionSnap3, type Turn3 } from '@gjetr-live/protocol/v3';
import type { SessionFeature } from '../src/herdr/front.ts';

type FeatureBody = FeatureMessage extends infer M ? (M extends unknown ? Omit<M, 'v'> : never) : never;

/** What the service sent a subscription or a page request, in order. */
export interface Out3 {
	t: 'sub.snap' | 'sub.patch' | 'sub.end' | 'rep';
	sub?: number;
	epoch?: string;
	rev?: number;
	code?: string;
	rid?: string;
	body: unknown;
}

export type Snap = SessionSnap3 & { sub: number; epoch: string; rev: number };
export type Patch = SessionPatch3 & { sub: number; epoch: string; rev: number };
export type Page = SessionPage3 & { reqId: string };

export interface Held {
	rev: number;
	epoch: string;
	sessionKey: string | null;
	turns: Turn3[];
	pending: { id: string; kind: string; decisions?: string[]; state?: string } | null;
	rows: Array<{ promptId: string; state: string }>;
	info: SessionSnap3['info'] | null;
}

export type DeviceKind = 'phone' | 'watch' | 'local' | 'mod' | 'cli';

export function pageLink(svc: Pick<SessionFeature, 'join'>, step: () => Promise<void>, kind: DeviceKind = 'phone', name: string = kind) {
	/** v1's bodies, as link3 receives them from the service. */
	const inbox: HostMessage[] = [];
	const out: Out3[] = [];
	/** Both, in the order they came. */
	const all: Array<HostMessage | Out3> = [];
	const copy = (b: unknown) => JSON.parse(JSON.stringify(b ?? null)) as unknown;
	const fs = svc.join({
		device: { id: name, kind, name },
		features: new Set(['workspace', 'term', 'session', 'ui']),
		send: (b: HostBody) => {
			const m = parseHostMessage(JSON.parse(JSON.stringify(hostMessage(b))))!;
			inbox.push(m);
			all.push(m);
		},
		sendBinary: () => {},
		v3: {
			sub: (sub, t, epoch, rev, body) => {
				const m = { t, sub, epoch, rev, body: copy(body) } as Out3;
				out.push(m);
				all.push(m);
			},
			end: (sub, code, message) => {
				const m = { t: 'sub.end', sub, code, body: message ? { message } : {} } as Out3;
				out.push(m);
				all.push(m);
			},
			rep: (rid, body, code) => {
				const m = { t: 'rep', rid, ...(code ? { code } : {}), body: copy(body) } as Out3;
				out.push(m);
				all.push(m);
			},
		},
	}) as ReturnType<SessionFeature['join']> & FeatureSession;
	let lastSub = 0;
	/** The subscription of each `open`, by addr. */
	const subOf = new Map<string, number>();

	/** Follows the session on `addr` (a new subscription each time, as a page that opens it). */
	const open = (addr: string, epoch?: string, rev?: number) => {
		const sub = ++lastSub;
		subOf.set(addr, sub);
		fs.sub!(sub, addr, epoch, rev);
		return sub;
	};
	const snaps = (): Snap[] => out.filter((m) => m.t === 'sub.snap').map((m) => ({ ...SessionSnap3.parse(m.body), sub: m.sub!, epoch: m.epoch!, rev: m.rev! }));
	const patches = (): Patch[] => out.filter((m) => m.t === 'sub.patch').map((m) => ({ ...SessionPatch3.parse(m.body), sub: m.sub!, epoch: m.epoch!, rev: m.rev! }));
	const ends = () => out.filter((m) => m.t === 'sub.end');
	/** `session.earlier`'s answers. */
	const pages = (): Page[] => out.filter((m) => m.t === 'rep' && !m.code).map((m) => ({ ...SessionPage3.parse(m.body), reqId: m.rid! }));
	/** The subscription following `key` now (the last one whose snapshot named it). */
	const subFor = (key: string) => {
		for (let i = out.length - 1; i >= 0; i--) {
			const m = out[i]!;
			if (m.t === 'sub.snap' && (m.body as { sessionKey?: string }).sessionKey === key) return m.sub;
		}
		return undefined;
	};

	/** A v1 request as the page sends it; `session.open`/`session.close` are a subscription and its end. */
	const deliver = (m: FeatureBody) => {
		if (m.t === 'session.open') return void open(m.addr);
		if (m.t === 'session.close') {
			const sub = subFor(m.sessionKey) ?? lastSub;
			return fs.unsub!(sub);
		}
		fs.message({ v: 1, ...m } as FeatureMessage);
	};
	const send = async (m: FeatureBody) => {
		deliver(m);
		await step();
	};
	const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);

	/** The session as the page holds it after every snapshot and patch of `sub` (the latest one's when left out); throws on a rev gap. */
	const held = (sub?: number): Held => {
		const s = sub ?? [...out].reverse().find((m) => m.t === 'sub.snap')?.sub;
		const h: Held = { rev: -1, epoch: '', sessionKey: null, turns: [], pending: null, rows: [], info: null };
		const turns = new Map<string, Turn3>();
		let order: string[] = [];
		for (const m of out) {
			if (m.t !== 'sub.snap' && m.t !== 'sub.patch') continue;
			if (m.sub !== s) continue;
			if (m.t === 'sub.snap') {
				const b = SessionSnap3.parse(m.body);
				h.rev = m.rev!;
				h.epoch = m.epoch!;
				h.sessionKey = b.sessionKey;
				turns.clear();
				for (const x of b.turns) turns.set(x.id, x);
				order = b.turns.map((x) => x.id);
				h.pending = b.pending as Held['pending'];
				h.rows = b.rows as Held['rows'];
				h.info = b.info;
			} else {
				if (m.epoch !== h.epoch || m.rev !== h.rev + 1) throw new Error(`rev gap ${h.epoch}.${h.rev} -> ${m.epoch}.${m.rev}`);
				h.rev = m.rev!;
				const p = SessionPatch3.parse(m.body);
				for (const tp of p.turns ?? []) {
					const id = 'full' in tp ? tp.full.id : tp.id;
					const next = applyTurnPatch3(turns.get(id), tp);
					if (!next) continue; // a turn this page does not hold
					if (!turns.has(id)) order.push(id);
					turns.set(id, next);
				}
				for (const id of p.removed ?? []) turns.delete(id);
				order = order.filter((id) => turns.has(id));
				if (p.pending !== undefined) h.pending = p.pending as Held['pending'];
				if (p.rows) h.rows = p.rows as Held['rows'];
				if (p.info) h.info = p.info;
			}
		}
		h.turns = order.map((id) => turns.get(id)!);
		return h;
	};
	return { inbox, out, all, fs, open, deliver, send, of, snaps, patches, ends, pages, held, subOf, subFor, close: () => fs.close() };
}

export type PageLink = ReturnType<typeof pageLink>;
