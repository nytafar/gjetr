// The phone app's end of the shell bridge, in the page, for shell-live.mjs: on `ready` it sends the case's
// `world` and `prefs` (fixtures/bridge/shell), answers each `set` with the prefs changed as the app would and
// each `req` as the host would (a started terminal, or an ack),
// and records everything the page posts in `window.__posted`. Injected before the page's own script, with
// the case as `__FIXTURE__`.
(function (fixture) {
	const posted = (window.__posted = []);
	let prefs = { ...fixture.prefs };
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
	window.__fake = { send, prefs: () => prefs };

	function handle(m) {
		if (m.t === 'ready') {
			send(fixture.world);
			send(prefs);
		} else if (m.t === 'req') {
			// The host's answer through the app: the started terminal, or an ack.
			send({ v: 1, t: 'reply', id: m.id, ok: true, body: m.body.t === 'term.start' ? { addr: 'studio/t4', lineId: 'hc:studio/t4' } : {} });
		} else if (m.t === 'set') {
			prefs = { ...prefs, [m.name]: m.value };
			if (m.name === 'theme') prefs.resolved = m.value === 'system' ? 'natt' : m.value;
			send(prefs);
		}
	}
})(__FIXTURE__);
