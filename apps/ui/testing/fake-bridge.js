// The phone app's end of the bridge, in the page, for live.mjs: it replays a fixtures/session case as the
// app passes the host's frames on (renumbering revs as a replaying host does, fixtures/session/README.md),
// answers each request as the case's script says, and records everything the page posts in
// `window.__posted`. Injected before the page's own script, with the case as `__FIXTURE__`.
(function (fixture) {
	const speed = fixture.speed ?? 0.2;
	const posted = (window.__posted = []);
	let rev = fixture.open.rev;
	let key = fixture.open.sessionKey;
	let earlier = fixture.open.earlier;
	let oldest = fixture.open.turns[0] ?? null;
	const HOST_T = { prompt: 'session.prompt', answer: 'session.answer', interrupt: 'session.interrupt', queue: 'session.queue', setting: 'session.setting', earlier: 'session.earlier' };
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
	const frame = (msg) => send({ v: 1, t: 'frame', msg });
	window.__fake = {
		send,
		frame,
		term: (attention, link = true) => {
			send({ v: 1, t: 'term', attention, link });
			// The host's queue: at rest, the oldest held prompt goes, as the case's script sends a prompt.
			if ((attention === 'done' || attention === 'idle') && queued.length) sendQueued(queued[0].promptId);
		},
		patch: (body) => frame({ v: 1, t: 'session.patch', sessionKey: key, rev: ++rev, ...body }),
		/** Requests the page made, answered or not. */
		requests: () => posted.filter((m) => 'id' in m),
	};

	/** Prompts held in the host's queue (`prompt` with `when: queue`), oldest first. */
	const queued = [];
	const queuedRows = () => window.__fake.patch({ rows: queued.map((q) => ({ promptId: q.promptId, text: q.text, state: 'queued', by: 'Pixel', at: '2026-12-12T10:08:00.000Z' })) });
	function sendQueued(promptId) {
		const at = queued.findIndex((q) => q.promptId === promptId);
		if (at < 0) return false;
		const [q] = queued.splice(at, 1);
		play(fixture.script.filter((l) => l.on === 'session.prompt' && l.msg.t !== 'ack'), { reqId: 'r-queue', promptId: q.promptId, text: q.text, id: '' });
		return true;
	}

	function emit(msg, subst) {
		let s = JSON.stringify(msg);
		for (const [k, v] of Object.entries(subst)) s = s.split(`$${k}`).join(String(v).replace(/["\\]/g, '\\$&'));
		const m = JSON.parse(s);
		if (m.t === 'session.snapshot') {
			rev = m.rev;
			key = m.sessionKey;
			frame(m);
		} else if (m.t === 'session.patch') {
			frame({ ...m, rev: ++rev, sessionKey: key });
		} else if (m.t === 'session.answered') send({ v: 1, t: 'reply', id: subst.id, ok: true, answered: m });
		else if (m.t === 'ack') send({ v: 1, t: 'reply', id: subst.id, ok: true });
		else if (m.t === 'error') send({ v: 1, t: 'reply', id: subst.id, ok: false, code: m.code, message: m.message });
	}

	function play(lines, subst) {
		let at = 0;
		for (const l of lines) {
			at += l.after * speed;
			setTimeout(() => emit(l.msg, subst), at);
		}
	}

	function handle(m) {
		if (m.t === 'ready') {
			send({ v: 1, t: 'state', phase: 'live' });
			send({ v: 1, t: 'term', attention: fixture.attention ?? 'idle', link: true });
			frame(fixture.open);
			if (fixture.timed !== false) play(fixture.script.filter((l) => !l.on), {});
			return;
		}
		if (!('id' in m)) return;
		if (m.t === 'earlier') {
			const count = Math.min(20, typeof earlier === 'number' ? earlier : 20);
			const turns = Array.from({ length: count }, (_, i) => ({ ...oldest, id: `${oldest.id}-older-${i}`, n: oldest.n - count + i }));
			oldest = turns[0] ?? oldest;
			earlier = typeof earlier === 'number' ? earlier - count : earlier;
			frame({ v: 1, t: 'session.page', reqId: `r-${m.id}`, sessionKey: key, turns, earlier });
			send({ v: 1, t: 'reply', id: m.id, ok: true });
			return;
		}
		if (m.t === 'prompt' && m.when === 'queue') {
			queued.push({ promptId: m.promptId, text: m.text });
			send({ v: 1, t: 'reply', id: m.id, ok: true });
			queuedRows();
			return;
		}
		if (m.t === 'queue' && queued.some((q) => q.promptId === m.promptId)) {
			if (m.action === 'edit' || m.action === 'discard') {
				queued.splice(queued.findIndex((q) => q.promptId === m.promptId), 1);
				queuedRows();
			} else sendQueued(m.promptId);
			send({ v: 1, t: 'reply', id: m.id, ok: true });
			return;
		}
		const lines = fixture.script.filter((l) => l.on === HOST_T[m.t]);
		// The app answers a request once the host has: an ack, an answer or an error in the script; else at once.
		if (!lines.some((l) => ['ack', 'session.answered', 'error'].includes(l.msg.t))) send({ v: 1, t: 'reply', id: m.id, ok: true });
		play(lines, { reqId: `r-${m.id}`, promptId: m.promptId ?? '', text: m.text ?? '', id: m.id });
	}
})(__FIXTURE__);
