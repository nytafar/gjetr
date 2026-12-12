// Renderer: the TS CallClient with the browser's WebRTC, plus the local control socket.
// Node integration is on (local files only), so the socket is served from here.
import { createCallClient, handleLocalCommand } from '@gjetr-live/client';
import { browserMediaPeer, type BrowserMediaPeer } from '@gjetr-live/client/browser';
import { serveLocalControl } from '@gjetr-live/client/local-control';
import { wsConnect } from '@gjetr-live/transport';
import type { LocalOptions } from './options.ts';

const opts = JSON.parse(new URLSearchParams(location.search).get('opts') ?? '{}') as LocalOptions;
const { ipcRenderer } = require('electron') as typeof import('electron');

const clock = {
	now: () => Date.now(),
	after(ms: number, fn: () => void) {
		const t = setTimeout(fn, ms);
		return () => clearTimeout(t);
	},
};

let peer: BrowserMediaPeer | null = null;
let dataEvents = 0;
const connect = wsConnect({ after: clock.after });
const client = createCallClient({
	endpoint: opts.endpoint,
	device: { kind: opts.kind, name: opts.name },
	connect: (endpoint, device) => connect(endpoint, device),
	media: () => (peer = browserMediaPeer({ onDataMessage: () => dataEvents++ })),
	clock,
	app: { name: 'gjetr-live-local', version: '0.1.0' },
});

const view = document.getElementById('state');
client.subscribe((s) => {
	if (view) view.textContent = JSON.stringify(s, null, 2);
});

ipcRenderer.on('toggle', () => void handleLocalCommand(client, { cmd: 'toggle' }));

(window as unknown as { gjetr: unknown }).gjetr = { client, get peer() { return peer; } };

void serveLocalControl(client, opts.socket, async (cmd) => {
	if (cmd.cmd === 'levels') return { ok: true, ...(peer ? await peer.audioStats() : {}), dataEvents, pc: peer?.pc?.connectionState ?? null };
	if (cmd.cmd === 'quit') {
		await client.hangUp().catch(() => {});
		setTimeout(() => ipcRenderer.send('quit'), 50);
		return { ok: true };
	}
	return undefined;
}).then(
	() => {
		ipcRenderer.send('ready', opts.socket);
		if (opts.autodial) {
			const stop = client.subscribe((s) => {
				if (s.link === 'up') {
					stop();
					void client.dial(opts.autodial!);
				}
			});
		}
	},
	(e: unknown) => ipcRenderer.send('fatal', String(e)),
);
