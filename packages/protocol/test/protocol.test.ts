import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClock, linkPair, negotiate, parseClientMessage, parseHostMessage, ProtocolError, clientMessage } from '../src/index.ts';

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
			['call.accepted', 'call.end', 'call.ended', 'call.rejected', 'call.start', 'call.state', 'error', 'event', 'hello', 'line.heard', 'line.history', 'line.read', 'line.screen', 'line.send', 'lines', 'snapshot', 'sync', 'welcome'].sort(),
		);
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
