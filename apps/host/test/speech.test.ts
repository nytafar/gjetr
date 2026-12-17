import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { speechConfig } from '../src/voice/speech.ts';

describe("the host's speech services", () => {
	it('reads the setup and the keys, and is empty without them', () => {
		const dir = mkdtempSync(join(tmpdir(), 'speech-'));
		expect(speechConfig(dir)).toEqual({ speech: null, secrets: {} });
		writeFileSync(join(dir, 'speech.json'), JSON.stringify({ providers: [{ id: 'p' }], profiles: [] }));
		writeFileSync(join(dir, 'speech-secrets.json'), JSON.stringify({ opper: 'k1', empty: '', bad: 3 }));
		expect(speechConfig(dir)).toEqual({ speech: { providers: [{ id: 'p' }], profiles: [] }, secrets: { opper: 'k1' } });
		writeFileSync(join(dir, 'speech.json'), '{ nope');
		expect(() => speechConfig(dir)).toThrow(/speech.json/);
	});
});
