import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeClock, hostMessage } from '@gjetr-live/protocol';
import { expect, it } from 'vitest';
import { createCallClient } from '../src/index.ts';
import { localControl, serveLocalControl } from '../src/local-control.ts';
import { fakeConnector, fakeMediaPeer } from '../src/testing/index.ts';

it('toggle dials and hangs up over the control socket', async () => {
	const conn = fakeConnector();
	const client = createCallClient({
		endpoint: 'ws://x#t', device: { kind: 'local', name: 'desk' }, connect: conn.connect, media: fakeMediaPeer,
		clock: fakeClock(), app: { name: 't', version: '0' },
	});
	await new Promise((r) => setTimeout(r, 0));
	conn.deliver(hostMessage({ t: 'welcome', protocol: 1, host: { id: 'h', name: 'h', version: '0' }, mediaPlan: { kind: 'webrtc', dataChannels: [] }, limits: { linkGraceMs: 30000 }, snapshot: { lines: [], calls: [] } }));
	const sock = join(mkdtempSync(join(tmpdir(), 'gl-ctl-')), 'local.sock');
	const ctl = await serveLocalControl(client, sock);
	const r1 = await localControl(sock, { cmd: 'toggle' });
	expect(r1.ok && r1.state.call?.lineId).toBe('cos');
	expect(conn.sent.map((m) => m.t)).toEqual(['hello', 'call.start']);
	const r2 = await localControl(sock, { cmd: 'toggle' });
	expect(r2.ok && r2.state.call).toBeNull();
	expect(conn.sent.at(-1)?.t).toBe('call.end');
	await ctl.close();
	client.dispose();
});
