// The phone app's end of the shell bridge, in the page, for shell-live.mjs: on `ready` it sends the case's
// `world` and `prefs` (fixtures/bridge/shell), answers each `set` with the prefs changed as the app would and
// each `req` as the host would (a started terminal, an ack, Claude's hook, the host's settings in new prefs),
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
		} else if (m.t === 'req' && m.body.t === 'claude.hook') {
			// Claude's hook: missing on studio until installed, there everywhere else.
			const state = m.body.machine === 'studio' && m.body.action === 'check' ? 'missing' : 'installed';
			send({ v: 1, t: 'reply', id: m.id, ok: true, body: { machine: m.body.machine, state } });
		} else if (m.t === 'req' && m.body.t === 'host.setting') {
			// The host stores it and says so in host.settings, which comes to the page in the app's next prefs.
			send({ v: 1, t: 'reply', id: m.id, ok: true, body: {} });
			if ('requireTap' in m.body) prefs = { ...prefs, requireTap: m.body.requireTap };
			if ('parkAfterSec' in m.body) prefs = { ...prefs, parkAfter: m.body.parkAfterSec };
			send(prefs);
		} else if (m.t === 'req') {
			// The host's answer through the app: the started terminal, or an ack.
			send({ v: 1, t: 'reply', id: m.id, ok: true, body: m.body.t === 'term.start' ? { addr: 'studio/t4', lineId: 'hc:studio/t4' } : {} });
		} else if (m.t === 'set') {
			prefs = { ...prefs, [m.name]: m.value };
			// The axes as they apply, beside the reader's choice.
			if (m.name === 'readingSize') prefs.read = m.value;
			const axis = { densityAxis: 'dens', shapeAxis: 'shape' }[m.name];
			if (axis && m.value !== 'auto') prefs[axis] = m.value;
			if (m.name === 'theme') prefs.resolved = m.value === 'system' ? 'natt' : m.value;
			// The app resolves the appearance into the mode it sends back (auto is dark here: no phone to follow).
			if (m.name === 'appearance') {
				prefs.mode = m.value === 'light' ? 'light' : 'dark';
				prefs.resolved = prefs.mode === 'light' ? 'dag' : 'natt';
				prefs.theme = prefs.mode === 'light' ? prefs.lightTheme : prefs.darkTheme;
			}
			send(prefs);
		}
	}
})(__FIXTURE__);
