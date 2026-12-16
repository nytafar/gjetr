// Protocol 3 (design 11): fixtures/protocol3 is what the builder writes, every valid sample passes its
// header and body schemas and round-trips through the framing byte for byte, and every invalid one fails.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
	bodyJson,
	decodeTransport,
	encodeControlParts,
	FLAG_MORE,
	MAX_MESSAGE,
	PageRequest,
	Parts,
	PatchHeader,
	RepBodies,
	RepError,
	RepOk,
	RepHeader,
	ReqHeader,
	shellBodyFromClient,
	shellBodyFromHost,
	SnapHeader,
	subBody,
	SubEndBody,
	SubEndHeader,
	SubEventHeader,
	SubHeader,
	UnsubHeader,
	What,
	whatText,
	WireError,
	type Transport,
} from '../src/v3/index.ts';
import { buildV3Fixtures, type V3Fixture, type V3Invalid } from './v3-fixtures.ts';

const root = join(import.meta.dirname, '../../../fixtures');
const v1 = (name: string) => JSON.parse(readFileSync(join(root, 'protocol/valid', name), 'utf8')) as Record<string, unknown>;
const built = buildV3Fixtures(v1);
const onDisk = (dir: string) =>
	Object.fromEntries(readdirSync(join(root, 'protocol3', dir)).map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(root, 'protocol3', dir, f), 'utf8')) as unknown]));
const unhex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));

const HEADERS: Record<string, z.ZodType> = {
	sub: SubHeader,
	unsub: UnsubHeader,
	'sub.snap': SnapHeader,
	'sub.patch': PatchHeader,
	'sub.event': SubEventHeader,
	'sub.end': SubEndHeader,
	req: ReqHeader,
	rep: RepHeader,
};

/** Checks a sample as a page or the shell would; throws on what it must reject. */
function check(f: V3Fixture | V3Invalid): void {
	const t = String(f.header.t);
	HEADERS[t]?.parse(f.header);
	if ('passthrough' in f && f.passthrough) return;
	const body = f.body;
	switch (t) {
		case 'sub': {
			What.parse(body);
			return;
		}
		case 'unsub':
		case 'sub.event':
			return;
		case 'sub.end':
			SubEndBody.parse(body);
			return;
		case 'sub.snap':
		case 'sub.patch':
			subBody(What.parse(f.what), t).parse(body);
			return;
		case 'req':
			PageRequest.parse(body);
			return;
		case 'rep':
			if ('code' in f.header && f.header.code) RepError.parse(body);
			else if ('answers' in f && f.answers) (RepBodies as Record<string, z.ZodType>)[f.answers]!.parse(body);
			else RepOk.parse(body);
			return;
		default: {
			const schema = f.dir === 'host' ? shellBodyFromHost(t) : shellBodyFromClient(t);
			if (t === 'ping' || t === 'pong') return;
			if (!schema) throw new Error(`no schema for ${t}`);
			schema.parse(body);
		}
	}
}

describe('protocol 3 fixtures on disk', () => {
	it('are what the builder writes (node packages/protocol/scripts/write-v3-fixtures.ts)', () => {
		expect(onDisk('valid')).toEqual(JSON.parse(JSON.stringify(built.valid)));
		expect(onDisk('invalid')).toEqual(JSON.parse(JSON.stringify(built.invalid)));
		expect(JSON.parse(readFileSync(join(root, 'protocol3/binary.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(built.binary)));
	});
});

describe('protocol 3 valid samples', () => {
	for (const [name, f] of Object.entries(built.valid)) {
		it(`accepts ${name}`, () => check(f));
	}
	it('writes each subscription body canonically', () => {
		for (const f of Object.values(built.valid).filter((f) => f.header.t === 'sub')) expect(JSON.stringify(f.body)).toBe(whatText(What.parse(f.body)));
	});
});

describe('protocol 3 invalid samples', () => {
	for (const [name, f] of Object.entries(built.invalid)) {
		it(`rejects ${name} (${f.why})`, () => expect(() => check(f)).toThrow());
	}
});

describe('protocol 3 framing', () => {
	for (const m of built.binary.messages) {
		it(`reads ${m.name} back from its bytes`, () => {
			const f = built.valid[m.name]!;
			const parts = new Parts();
			let whole: Extract<Transport, { kind: 'control' }> | null = null;
			m.parts.forEach((h, i) => {
				const bytes = unhex(h);
				expect(bytes.length).toBeLessThanOrEqual(MAX_MESSAGE);
				const d = decodeTransport(bytes);
				if (d.kind !== 'control') throw new Error('not control');
				expect((d.flags & FLAG_MORE) !== 0).toBe(i < m.parts.length - 1);
				whole = parts.add(d);
				expect(whole === null).toBe(i < m.parts.length - 1);
			});
			const w = whole as Extract<Transport, { kind: 'control' }> | null;
			expect(w?.header).toEqual(f.header);
			if (f.bodyText !== undefined) expect(new TextDecoder().decode(w!.body)).toBe(f.bodyText);
			else expect(bodyJson(w!.body)).toEqual(f.body);
		});
	}
	it('cuts a long body into parts of at most 60 KiB', () => {
		const long = built.binary.messages.find((m) => m.name === 'host.sub.snap.session.long')!;
		expect(long.parts.length).toBeGreaterThan(1);
	});
	it('puts interleaved parts of two bodies back together', () => {
		const a = encodeControlParts({ t: 'sub.snap', sub: 1, epoch: 'e', rev: 1 }, new Uint8Array(70_000).fill(97));
		const b = encodeControlParts({ t: 'sub.snap', sub: 2, epoch: 'e', rev: 1 }, new Uint8Array(70_000).fill(98));
		const parts = new Parts();
		const out = [a[0]!, b[0]!, a[1]!, b[1]!].map((x) => parts.add(decodeTransport(x) as Extract<Transport, { kind: 'control' }>));
		expect(out[2]?.header.sub).toBe(1);
		expect(out[3]?.header.sub).toBe(2);
		expect(out[3]?.body.every((x) => x === 98)).toBe(true);
	});
	for (const fr of built.binary.frames) {
		it(`reads ${fr.name}`, () => {
			const d = decodeTransport(unhex(fr.hex));
			if (d.kind === 'term') expect([d.streamId, d.termKind, Buffer.from(d.payload).toString('hex')]).toEqual([fr.streamId, fr.kind, fr.payloadHex]);
			else if (d.kind === 'pipe') expect([d.pipe, Buffer.from(d.data).toString('hex')]).toEqual([fr.pipe, fr.payloadHex]);
			else throw new Error('control');
		});
	}
	for (const b of built.binary.invalid) {
		it(`rejects ${b.name} (${b.why})`, () => expect(() => decodeTransport(unhex(b.hex))).toThrow(WireError));
	}
});
