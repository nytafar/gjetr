import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assetPath, assetRoot, readPack, selfCommand, useAssetPack } from '../src/assets.ts';
// @ts-expect-error: a plain .mjs build script without declarations
import { buildPack } from '../../../scripts/pack-assets.mjs';

describe('assets', () => {
	const sourceRoot = assetRoot();
	const cache = mkdtempSync(join(tmpdir(), 'gjetr-assets-'));
	afterAll(() => rmSync(cache, { recursive: true, force: true }));

	it('reads from the repo when run from source', () => {
		expect(readFileSync(assetPath('prompts/voice.md'), 'utf8').length).toBeGreaterThan(0);
		expect(selfCommand()[1]).toMatch(/apps\/host\/bin\/gjetr-live\.mjs$/);
	});

	it('unpacks the pack once and reads the same files from it', () => {
		const pack = buildPack() as Buffer;
		const entries = readPack(pack);
		expect(entries.map((e) => e.path)).toContain('fixtures/terminal/codex.bin');
		const dir = useAssetPack(pack, cache);
		expect(useAssetPack(pack, cache)).toBe(dir);
		for (const rel of ['prompts/voice.md', 'fixtures/terminal/codex.bin', 'apps/host/src/session/claude-session-hook.sh']) {
			expect(readFileSync(assetPath(rel))).toEqual(readFileSync(join(sourceRoot, rel)));
		}
		expect(selfCommand()).toEqual([process.execPath]);
	});
});
