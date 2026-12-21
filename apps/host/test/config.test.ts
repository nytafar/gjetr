import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig, loadPrompt } from '../src/config.ts';

function dirs() {
	const root = mkdtempSync(join(tmpdir(), 'gjetr-config-'));
	const repo = join(root, 'repo');
	const config = join(root, 'config');
	mkdirSync(repo);
	mkdirSync(join(config, 'prompts'), { recursive: true });
	writeFileSync(join(repo, 'cos.md'), 'Shipped prompt.\n');
	return { repo, config };
}

describe('loadPrompt', () => {
	it('reads the shipped prompt when the user has nothing of their own', () => {
		const { repo, config } = dirs();
		expect(loadPrompt('cos.md', config, repo)).toBe('Shipped prompt.');
	});

	it('appends <name>.extra.md to the shipped prompt', () => {
		const { repo, config } = dirs();
		writeFileSync(join(config, 'prompts', 'cos.extra.md'), 'Commit and push without asking.\n');
		expect(loadPrompt('cos.md', config, repo)).toBe('Shipped prompt.\n\nCommit and push without asking.');
	});

	it('replaces the shipped prompt with a file of the same name, and still appends the extra', () => {
		const { repo, config } = dirs();
		writeFileSync(join(config, 'prompts', 'cos.md'), 'My own prompt.');
		writeFileSync(join(config, 'prompts', 'cos.extra.md'), 'And more.');
		expect(loadPrompt('cos.md', config, repo)).toBe('My own prompt.\n\nAnd more.');
	});
});

describe('loadConfig', () => {
	it('leaves the MCP settings off unless they are plainly turned on', () => {
		const config = mkdtempSync(join(tmpdir(), 'gjetr-config-'));
		const read = (mcp: unknown) => {
			writeFileSync(join(config, 'config.json'), JSON.stringify({ mcp }));
			return loadConfig(config).mcp;
		};
		expect(DEFAULT_CONFIG.mcp).toEqual({ enabled: false, skipPermissions: false });
		expect(read(undefined)).toEqual({ enabled: false, skipPermissions: false });
		expect(read({ skipPermissions: 'false', enabled: 1 })).toEqual({ enabled: false, skipPermissions: false });
		expect(read({ skipPermissions: true })).toEqual({ enabled: false, skipPermissions: true });
		// The rest is passed on as it is: the MCP server checks it, and does not start with what it cannot read.
		expect(read({ enabled: true, port: 'x', nope: 1 })).toEqual({ enabled: true, skipPermissions: false, port: 'x', nope: 1 });
	});

	it('defaults to English and no user name', () => {
		const { config } = dirs();
		expect(loadConfig(config)).toMatchObject({ user: {}, voice: { language: 'en' } });
		expect(DEFAULT_CONFIG.voice.language).toBe('en');
	});

	it('takes the user and the language from config.json', () => {
		const { config } = dirs();
		writeFileSync(join(config, 'config.json'), JSON.stringify({ user: { name: 'Kari' }, voice: { language: 'nb' } }));
		expect(loadConfig(config)).toMatchObject({ user: { name: 'Kari' }, voice: { language: 'nb' } });
	});
});
