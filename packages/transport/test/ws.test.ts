import { clientMessage, hostMessage, type ClientMessage, type Device, type ServerLink } from '@gjetr-live/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { formatEndpoint, parseEndpoint, wsConnect } from '../src/index.ts';
import { wsHostTransport, type HostTransport } from '../src/ws-host.ts';

let transport: HostTransport | null = null;
afterEach(async () => {
	await transport?.close();
	transport = null;
});

async function start(): Promise<{ endpoint: string; links: Array<{ link: ServerLink; device: Device }> }> {
	const links: Array<{ link: ServerLink; device: Device }> = [];
	transport = wsHostTransport({
		hosts: ['127.0.0.1'],
		port: 0,
		authorize: (token) => (token === 'secret token' ? { id: 'd1', kind: 'phone', name: 'Test phone' } : null),
	});
	const { endpoints } = await transport.listen((link, device) => links.push({ link, device }));
	return { endpoint: formatEndpoint(endpoints[0]!, 'secret token'), links };
}

describe('endpoint', () => {
	it('round-trips url and token', () => {
		const e = formatEndpoint('ws://100.1.2.3:7421/v1', 'a b#c');
		expect(parseEndpoint(e)).toEqual({ scheme: 'ws', url: 'ws://100.1.2.3:7421/v1', token: 'a b#c' });
	});
});

describe('ws transport', () => {
	it('authenticates and carries protocol messages both ways', async () => {
		const { endpoint, links } = await start();
		const link = await wsConnect()(endpoint, { kind: 'phone', name: 'x' });
		await new Promise((r) => setTimeout(r, 50));
		expect(links[0]!.device).toEqual({ id: 'd1', kind: 'phone', name: 'Test phone' });
		const got: ClientMessage[] = [];
		links[0]!.link.onMessage((m) => got.push(m));
		const replies: string[] = [];
		link.onMessage((m) => replies.push(m.t));
		link.send(clientMessage({ t: 'sync' }));
		await new Promise((r) => setTimeout(r, 50));
		expect(got.map((m) => m.t)).toEqual(['sync']);
		links[0]!.link.send(hostMessage({ t: 'error', code: 'x', message: 'y', fatal: false }));
		await new Promise((r) => setTimeout(r, 50));
		expect(replies).toEqual(['error']);
		const closed = new Promise<string>((r) => links[0]!.link.onClose((e) => r(e.reason)));
		link.close('bye');
		expect(await closed).toBe('bye');
	});

	it('refuses a wrong token', async () => {
		const { endpoint } = await start();
		const bad = endpoint.replace(/#.*$/, '#nope');
		await expect(wsConnect()(bad, { kind: 'phone', name: 'x' })).rejects.toThrow(/auth refused/);
	});

	it('answers invalid messages with a non-fatal error', async () => {
		const { endpoint, links } = await start();
		const link = await wsConnect()(endpoint, { kind: 'cli', name: 'x' });
		const errors: string[] = [];
		link.onMessage((m) => m.t === 'error' && errors.push(m.code));
		await new Promise((r) => setTimeout(r, 30));
		links[0]!.link.onMessage(() => {});
		link.send({ v: 1, t: 'call.start', callId: 'c' } as unknown as ClientMessage);
		await new Promise((r) => setTimeout(r, 50));
		expect(errors).toEqual(['bad-message']);
		link.close();
	});
});
