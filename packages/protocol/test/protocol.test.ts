import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	clientMessage,
	creditPayload,
	decodeTermFrame,
	encodeTermFrame,
	fakeClock,
	linkPair,
	negotiate,
	parseClientMessage,
	parseHostMessage,
	ProtocolError,
	readCredit,
	readResize,
	resizePayload,
} from '../src/index.ts';

const dir = join(import.meta.dirname, '../../../fixtures/protocol');
const load = (kind: string) =>
	readdirSync(join(dir, kind)).map((f) => ({ f, json: JSON.parse(readFileSync(join(dir, kind, f), 'utf8')) as unknown }));
const parse = (f: string, json: unknown) => (f.startsWith('client.') ? parseClientMessage(json) : parseHostMessage(json));

describe('fixtures', () => {
	for (const { f, json } of load('valid')) {
		it(`accepts ${f} and round-trips it`, () => {
			const m = parse(f, json);
			expect(m).not.toBeNull();
			expect(JSON.parse(JSON.stringify(m))).toEqual(json);
		});
	}
	for (const { f, json } of load('invalid')) {
		it(`rejects ${f}`, () => {
			expect(() => parse(f, json)).toThrow(ProtocolError);
		});
	}
	it('covers every message type in both directions', () => {
		const ts = new Set(load('valid').map(({ json }) => (json as { t: string }).t));
		expect([...ts].sort()).toEqual(
			[
				'call.accepted', 'call.end', 'call.ended', 'call.rejected', 'call.start', 'call.state', 'error', 'event', 'hello', 'line.heard',
				'line.history', 'line.read', 'line.screen', 'line.send', 'lines', 'snapshot', 'sync', 'welcome',
				'ack', 'workspace', 'workspace.patch', 'workspace.sync', 'term.looking', 'term.mark', 'term.attach', 'term.attached', 'term.detach', 'term.closed',
			].sort(),
		);
	});
});

describe('binary frame samples', () => {
	const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
	const unhex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
	const samples = JSON.parse(readFileSync(join(dir, 'binary/frames.json'), 'utf8')) as Array<{
		name: string; streamId: number; kind: number; hex: string; payloadHex?: string; credit?: number; cols?: number; rows?: number;
	}>;
	for (const s of samples) {
		it(`encodes and decodes ${s.name}`, () => {
			const payload = s.credit !== undefined ? creditPayload(s.credit) : s.cols !== undefined ? resizePayload(s.cols, s.rows!) : unhex(s.payloadHex ?? '');
			expect(hex(encodeTermFrame(s.streamId, s.kind, payload))).toBe(s.hex);
			const f = decodeTermFrame(unhex(s.hex))!;
			expect(f.streamId).toBe(s.streamId);
			expect(f.kind).toBe(s.kind);
			if (s.credit !== undefined) expect(readCredit(f.payload)).toBe(s.credit);
			if (s.cols !== undefined) expect(readResize(f.payload)).toEqual({ cols: s.cols, rows: s.rows });
			if (s.payloadHex !== undefined) expect(hex(f.payload)).toBe(s.payloadHex);
		});
	}
	it('refuses a frame shorter than its header', () => {
		expect(decodeTermFrame(new Uint8Array(4))).toBeNull();
	});
});

describe('parsing rules', () => {
	it('ignores unknown message types', () => {
		expect(parseClientMessage({ v: 1, t: 'call.future', x: 1 })).toBeNull();
	});
	it('ignores unknown fields', () => {
		const m = parseClientMessage({ v: 1, t: 'sync', extra: true });
		expect(m).toEqual({ v: 1, t: 'sync' });
	});
	it('negotiates version 1', () => {
		expect(negotiate([1, 2])).toBe(1);
		expect(negotiate([2])).toBeNull();
	});
});

describe('linkPair', () => {
	it('delivers in order, asynchronously, and closes both ends once', async () => {
		const { server, client } = linkPair();
		const got: string[] = [];
		server.onMessage((m) => got.push(m.t));
		client.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 't', version: '0' } }));
		client.send(clientMessage({ t: 'sync' }));
		expect(got).toEqual([]);
		await Promise.resolve();
		await Promise.resolve();
		expect(got).toEqual(['hello', 'sync']);
		const ends: string[] = [];
		server.onClose((e) => ends.push(`s:${e.reason}`));
		client.onClose((e) => ends.push(`c:${e.reason}`));
		client.close('bye');
		client.close('again');
		await new Promise((r) => setTimeout(r, 0));
		expect(ends.sort()).toEqual(['c:bye', 's:bye']);
		client.send(clientMessage({ t: 'sync' }));
	});
	it('carries binary frames both ways, as copies', async () => {
		const { server, client } = linkPair();
		const got: number[][] = [];
		client.onBinary((d) => got.push([...d]));
		const frame = new Uint8Array([1, 0, 0, 0, 0, 65]);
		server.sendBinary(frame);
		frame[5] = 66;
		await Promise.resolve();
		expect(got).toEqual([[1, 0, 0, 0, 0, 65]]);
	});
});

describe('fakeClock', () => {
	it('fires timers in order and supports cancel', () => {
		const c = fakeClock();
		const fired: string[] = [];
		c.after(100, () => fired.push('a'));
		const cancel = c.after(50, () => fired.push('b'));
		c.after(50, () => { fired.push('c'); c.after(10, () => fired.push('d')); });
		cancel();
		c.advance(70);
		expect(fired).toEqual(['c', 'd']);
		c.advance(30);
		expect(fired).toEqual(['c', 'd', 'a']);
		expect(c.now()).toBe(100);
	});
});
