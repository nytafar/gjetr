// The phone app's end of the bridge over a real protocol 3 link, for host-live.mjs, as the Android shell has it
// (SessionPageBridge.kt for a session, ShellPageBridge.kt for the panels and settings): the host's subscription
// messages go to the page unread, the page's requests to the host and their answers back, and the app adds what is
// its own: the link and terminal state, the world around the lists, and the prefs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wsConnect3 } from '../../../packages/transport/src/index.ts';

const PREFS = JSON.parse(readFileSync(join(import.meta.dirname, '../../../fixtures/bridge/shell/app.prefs.json'), 'utf8'));
/** What a shell page may ask the host itself; `host.setting` the app sends for it. */
const SHELL_REQUESTS = new Set(['term.start', 'term.stop', 'term.mark']);

/** The link as the app holds it: what the host has said, and a way to send one page its messages. */
export async function openApp(endpoint) {
	let settings = null;
	/** The workspace's terminals by address, for what the app says of a session's own. */
	const terms = new Map();
	const heard = new Set();
	const link = await wsConnect3(endpoint, {
		device: { kind: 'phone', name: 'host-live' }, app: { name: 'host-live', version: '0' }, caps: ['calls', 'subs', 'term', 'usage', 'park', 'session-markdown'],
		onMessage(m) {
			if (m.header.t === 'host.settings') settings = m.body;
			if (m.header.sub === 0) {
				if (m.header.t === 'sub.snap') terms.clear();
				for (const term of m.body.terms ?? []) terms.set(term.addr, term);
				for (const addr of m.body.removed ?? []) terms.delete(addr);
			}
			for (const h of heard) h(m);
		},
	});
	link.sub(0, { kind: 'workspace' });
	let subs = 0;
	let requests = 0;

	const answer = async (id, asking) => {
		const { code, body } = await asking.catch((e) => ({ code: 'link-lost', body: { message: e.message } }));
		return code ? { v: 1, t: 'reply', id, ok: false, code, message: body?.message ?? code } : { v: 1, t: 'reply', id, ok: true, body: body ?? null };
	};
	/** `host.setting`, which a page asks and the app sends as its own; the host's `host.settings` says what it is now. */
	const setHost = async ({ t, ...body }) => {
		const reqId = `app-${++requests}`;
		const said = link.next((m) => (m.header.t === 'ack' || m.header.t === 'error') && m.body?.reqId === reqId, 20_000);
		link.send(t, { ...body, reqId });
		const { header, body: got } = await said;
		return header.t === 'ack' ? { body: {} } : { code: got.code, body: got };
	};

	/**
	 * The app's end for one page: when the page is ready the app says its own (`greet`) and follows `what` for it,
	 * each message as the host sent it; `changed` picks what makes the app say its own again; `ask` takes a request.
	 * A page that lost its place (`resync`) is followed for again, and told the app's own only with `greetOnResync`.
	 */
	const bridge = ({ what, greet, greetOnResync = false, changed, ask }) => (post) => {
		let sub = 0;
		const hear = (m) => {
			if (sub && m.header.sub === sub) {
				const { t, epoch, rev, code } = m.header;
				post({ v: 1, t: 'sub', m: { t, epoch, rev, code, body: m.body ?? null } });
			} else if (sub && changed(m)) greet(post, false);
		};
		heard.add(hear);
		const letGo = () => sub && link.unsub(sub);
		return {
			async receive(m) {
				if (m.t === 'ready' || m.t === 'resync') {
					letGo();
					if (m.t === 'ready' || greetOnResync) greet(post, true);
					link.sub((sub = ++subs), what);
				} else if (m.t === 'req') post(await answer(m.id, ask(m.body)));
			},
			close() {
				heard.delete(hear);
				letGo();
			},
		};
	};

	return {
		terms, link,
		/** The host's settings as it last said them. */
		settings: () => settings,
		/** The app's end for the session page of `addr`: give it to the page's `app`. */
		session: (addr) => bridge({
			what: { kind: 'session', addr },
			greet(post, opening) {
				const { attention = null, name } = terms.get(addr) ?? {};
				post({ v: 1, t: 'term', attention, link: true, name });
				if (opening) post({ v: 1, t: 'state', phase: 'opening' });
			},
			greetOnResync: true,
			changed: (m) => m.header.sub === 0,
			ask: (body) => link.request(body, 20_000),
		}),
		/** The app's end for a shell page (agents, workspace, settings). */
		shell: (page) => bridge({
			what: { kind: 'workspace' },
			greet(post, opening) {
				if (opening) post({ v: 1, t: 'world', now: Date.now(), link: 'up', host: link.welcome.host.name, current: null, machines: [], spaces: [], cos: [], agents: [], shells: [] });
				post({ ...PREFS, preset: 'recent', machine: null, requireTap: settings?.requireTap ?? null, parkAfter: settings?.parkAfterSec ?? null, hostVersion: link.welcome.host.version });
			},
			changed: (m) => m.header.t === 'host.settings',
			ask(body) {
				if (page === 'settings' && body.t === 'host.setting') return setHost(body);
				return SHELL_REQUESTS.has(body.t) ? link.request(body, 35_000) : Promise.resolve({ code: 'unsupported' });
			},
		}),
		close: () => link.close(),
	};
}
