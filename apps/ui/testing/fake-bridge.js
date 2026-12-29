// The phone app's end of the bridge, in the page, for live.mjs: it passes on a session as protocol 3's
// subscription (`sub`: a `sub.snap`, then `sub.patch`es with the rev one past the last), answers the page's
// protocol 3 requests (`req`) as a host would, and records everything the page posts in `window.__posted`.
// Injected before the page's own script, with the case as `__FIXTURE__`:
//   { snap: <SessionSnap3 body>, epoch, rev, attention, timed?: [{ after, body }], earlier?: true }
(function (fixture) {
	const speed = fixture.speed ?? 0.2;
	const posted = (window.__posted = []);
	let epoch = fixture.epoch;
	let rev = fixture.rev;
	let key = fixture.snap.sessionKey;
	let turns = [...fixture.snap.turns];
	let earlier = fixture.snap.earlier;
	const bridge = {
		onmessage: null,
		postMessage(s) {
			const m = JSON.parse(s);
			posted.push(m);
			setTimeout(() => handle(m), 0);
		},
	};
	window.gjetrBridge = bridge;
	const send = (m) => setTimeout(() => bridge.onmessage?.({ data: JSON.stringify(m) }), 0);
	const sub = (m) => send({ v: 1, t: 'sub', m });
	const patch = (body) => {
		for (const p of body.turns ?? []) if (p.full) turns = [...turns.filter((t) => t.id !== p.full.id), p.full];
		sub({ t: 'sub.patch', epoch, rev: ++rev, body });
	};
	const reply = (id, body = {}) => send({ v: 1, t: 'reply', id, ok: true, body });
	window.__fake = {
		send,
		patch,
		/** The case's whole session, said again as a snapshot in another epoch. */
		whole: () => sub({ t: 'sub.snap', epoch: `${epoch}-whole`, rev: 3, body: { ...fixture.snap, turns: fixture.whole, earlier: 0 } }),
		term: (attention, link = true) => {
			send({ v: 1, t: 'term', attention, link });
			// The host's queue: at rest, the oldest held prompt goes.
			if ((attention === 'done' || attention === 'idle') && queued.length) sendQueued(queued[0].promptId);
		},
		/** Requests the page made, answered or not. */
		requests: () => posted.filter((m) => 'id' in m),
	};

	let made = 0;
	/** A prompt the agent takes: a live turn with it, and after a moment its answer. */
	function startTurn(text) {
		const n = turns.reduce((max, t) => Math.max(max, t.n), 0) + 1;
		const id = `u-fake-${++made}`;
		patch({ turns: [{ full: { id, n, live: true, prompt: text, headings: [], entries: [] } }] });
		setTimeout(() => patch({ turns: [{ id, head: { live: false, outcome: 'completed' }, set: [{ key: `x:${id}`, kind: 'text', messageId: id, text: `Done: ${text}` }] }] }), 1000 * speed);
	}

	/** Prompts held in the host's queue (`session.prompt` with `when: queue`), oldest first. */
	const queued = [];
	const queuedRows = () => patch({ rows: queued.map((q) => ({ promptId: q.promptId, text: q.text, state: 'queued', by: 'Pixel', at: '2026-12-12T10:08:00.000Z' })) });
	function sendQueued(promptId) {
		const at = queued.findIndex((q) => q.promptId === promptId);
		if (at < 0) return false;
		const [q] = queued.splice(at, 1);
		queuedRows();
		startTurn(q.text);
		return true;
	}

	function handle(m) {
		if (m.t === 'ready') {
			send({ v: 1, t: 'state', phase: 'live' });
			send({ v: 1, t: 'term', attention: fixture.attention ?? 'idle', link: true });
			sub({ t: 'sub.snap', epoch, rev, body: fixture.snap });
			let at = 0;
			for (const l of fixture.timed ?? []) {
				at += l.after * speed;
				setTimeout(() => patch(l.body), at);
			}
			return;
		}
		if (m.t !== 'req') return;
		const b = m.body;
		switch (b.t) {
			case 'session.prompt':
				if (b.when === 'queue') {
					queued.push({ promptId: b.promptId, text: b.text });
					reply(m.id);
					queuedRows();
					return;
				}
				reply(m.id, { ok: true, outcome: 'sent' });
				// `/context` opens no turn: what it printed comes with the session's facts.
				if (fixture.context && b.text === '/context') return void setTimeout(() => patch({ info: { ...fixture.snap.info, contextReport: fixture.context } }), 300 * speed);
				if (fixture.rotate && turns.length === 0) {
					// A managed agent's first prompt: its thread replaces the draft, on a subscription of its own.
					const replaces = key;
					key = `${key}-thread`;
					epoch = `${epoch}-thread`;
					rev = 1;
					turns = [{ id: 'u-thread-1', n: 1, live: true, prompt: b.text, headings: [], entries: [] }];
					sub({ t: 'sub.snap', epoch, rev, body: { ...fixture.snap, sessionKey: key, replaces, turns } });
					setTimeout(() => patch({ turns: [{ id: 'u-thread-1', head: { live: false }, set: [{ key: 'x:t1', kind: 'text', messageId: 't1', text: 'Wool on the hillside' }] }] }), 1000 * speed);
					return;
				}
				startTurn(b.text);
				return;
			case 'session.queue':
				if (queued.some((q) => q.promptId === b.promptId)) {
					if (b.action === 'edit' || b.action === 'discard') {
						queued.splice(queued.findIndex((q) => q.promptId === b.promptId), 1);
						queuedRows();
					} else sendQueued(b.promptId);
				}
				reply(m.id);
				return;
			case 'session.answer':
				reply(m.id, { ok: true, outcome: 'sent' });
				setTimeout(() => patch({ pending: null }), 500 * speed);
				return;
			case 'session.complete':
				if (!fixture.commands) return window.gjetrBridge.onmessage({ data: JSON.stringify({ v: 1, t: 'reply', id: m.id, ok: false, code: 'unsupported', message: 'Not supported yet' }) });
				setTimeout(() => reply(m.id, { items: fixture.commands }), 200 * speed);
				return;
			case 'session.job': {
				// Each ask takes the job's next answer, and keeps the last.
				const said = fixture.answers?.[b.callId] ?? [];
				return reply(m.id, said.length > 1 ? said.shift() : (said[0] ?? { running: false, problem: 'Nothing here' }));
			}
			case 'session.earlier': {
				const oldest = turns.reduce((a, t) => (a && a.n < t.n ? a : t), null);
				const count = Math.min(b.turns, typeof earlier === 'number' ? earlier : b.turns);
				const page = Array.from({ length: count }, (_, i) => ({ ...oldest, id: `${oldest.id}-older-${i}`, n: oldest.n - count + i, live: false }));
				turns = [...page, ...turns];
				earlier = typeof earlier === 'number' ? earlier - count : earlier;
				reply(m.id, { sessionKey: key, turns: page, earlier });
				return;
			}
			default:
				reply(m.id);
		}
	}
})(__FIXTURE__);
