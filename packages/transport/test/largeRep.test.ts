// A screenshot's bytes as one `rep` (ADR-0018): far over v1's 256 KB, cut into parts by the host and put back
// together by the client, over a real socket.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { formatEndpoint, wsConnect3, type WebSocket3Ctor } from '../src/index.ts';
import { wsHostTransport } from '../src/ws-host.ts';

const WELCOME = JSON.parse(readFileSync(join(import.meta.dirname, '../../../fixtures/protocol3/valid/host.welcome.json'), 'utf8')).body;

describe('a long rep over protocol 3', () => {
	it('carries an image of 700 KB of base64 whole', async () => {
		const data = Buffer.alloc(525_000, 7).toString('base64');
		expect(data.length).toBeGreaterThan(690_000);
		const transport = wsHostTransport({
			hosts: ['127.0.0.1'],
			port: 0,
			authorize: (token) => (token === 't' ? { id: 'd1', name: 'phone', kind: 'phone' } as never : null),
		});
		const { endpoints } = await transport.listen((link) => {
			link.on({
				control(header) {
					if (header.t === 'req') link.send({ t: 'rep', rid: header.rid as string }, { mediaType: 'image/png', data });
				},
				term() {},
				ended() {},
			});
			link.send({ t: 'welcome' }, { ...WELCOME, caps: [] });
		});
		try {
			const client = await wsConnect3(formatEndpoint(endpoints[0]!, 't'), {
				device: { kind: 'phone', name: 'p' },
				app: { name: 'test', version: '0' },
				caps: [],
				WebSocket: WebSocket as unknown as WebSocket3Ctor,
			});
			const rep = await client.request({ t: 'session.readImage', sessionKey: 'k', record: 'r', index: 0 }, 5000);
			expect(rep.body).toEqual({ mediaType: 'image/png', data });
			client.close?.();
		} finally {
			await transport.close();
		}
	});
});
