// `/` in the prompt box (#45): Claude's list read on its machine by the real script, Codex's from its App Server.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RepBodies } from '@gjetr/protocol/v3';
import type { CatalogEntry } from '@gjetr/plugin/commands';
import { claudeCommands, codexCommands, codexInput, completions, configDirOf } from '../src/session/commands.ts';

const root = mkdtempSync(join(tmpdir(), 'gjetr-commands-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const skill = (path: string, description: string) => {
	const file = join(root, path, 'SKILL.md');
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `---\ndescription: ${description}\n---\n`);
};

describe('Claude’s commands', () => {
	it('are read under the configuration folder the session’s transcript lies in', async () => {
		skill('account/skills/mine', 'the account’s own');
		skill('home/.claude/skills/other', 'another account’s');
		skill('work/.claude/skills/here', 'the project’s');
		const asked: Array<Record<string, unknown>> = [];
		const request = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
			asked.push({ method, ...params });
			const [cmd, ...args] = params!.argv as string[];
			return { code: 0, stdout: execFileSync(cmd!, args, { env: { PATH: process.env.PATH, HOME: join(root, 'home') } }).toString('base64') } as T;
		};
		const list = await claudeCommands(request, 'studio', join(root, 'account/projects/-work/cs1.jsonl')).catalog(join(root, 'work'));
		expect(list.filter((e) => e.scope !== 'builtin').map((e) => [e.name, e.scope])).toEqual([['here', 'project'], ['mine', 'user']]);
		expect(asked).toMatchObject([{ method: 'machine.exec', on: 'studio' }]);
	});

	it('leaves the folder to the machine where the transcript does not say', () => {
		expect(configDirOf('/home/u/.claude/projects/-w/s.jsonl')).toBe('/home/u/.claude');
		expect(configDirOf('/w/.claude/cs1.jsonl')).toBeNull();
	});
});

describe('Codex’s skills', () => {
	const answer = { data: [{ cwd: '/w', skills: [
		{ name: 'grilling', description: 'long', interface: { shortDescription: 'short' }, path: '/s/grilling/SKILL.md', scope: 'user', enabled: true },
		{ name: 'off', path: '/s/off/SKILL.md', scope: 'user', enabled: false },
	] }] };
	const commands = () => codexCommands(async (method, params) => (expect([method, params]).toEqual(['skills/list', { cwds: ['/w'] }]), answer), '/w');

	it('are the enabled ones after a `$`, and its commands with a call of their own after a `/`', async () => {
		const items = completions(await commands(), '');
		expect(items.map((e) => [e.insert, e.kind])).toEqual([['$grilling', 'skill'], ['/compact', 'builtin'], ['/rename', 'builtin'], ['/review', 'builtin']]);
		expect(items[0]).toMatchObject({ label: 'grilling', detail: 'short', scope: 'user' });
	});

	it('go as Codex’s composer sends them; any other text goes as it is', async () => {
		expect(await codexInput('/grilling the plan', commands)).toEqual([
			{ type: 'text', text: '$grilling the plan', text_elements: [] },
			{ type: 'skill', name: 'grilling', path: '/s/grilling/SKILL.md' },
		]);
		expect(await codexInput('Then use $grilling.', commands)).toEqual([
			{ type: 'text', text: 'Then use $grilling.', text_elements: [] },
			{ type: 'skill', name: 'grilling', path: '/s/grilling/SKILL.md' },
		]);
		const plain = (text: string) => [{ type: 'text', text, text_elements: [] }];
		expect(await codexInput('/tmp/x is full', commands)).toEqual(plain('/tmp/x is full'));
		expect(await codexInput('/grilling', () => Promise.reject(new Error('down')))).toEqual(plain('/grilling'));
		expect(await codexInput('hello', () => expect.unreachable('no list is needed'))).toEqual(plain('hello'));
	});
});

describe('what the page is sent', () => {
	const entry = (name: string, o: Partial<CatalogEntry> = {}): CatalogEntry => ({ name, scope: 'user', kind: 'skill', description: '', argumentHint: '', path: '/secret/path', ...o });

	it('is what the query offers, cut to size, with no path', () => {
		const items = completions([entry('review', { description: 'x'.repeat(900), argumentHint: '<pr>' }), entry('clear', { scope: 'builtin', kind: 'builtin', aliases: ['reset'] }), entry('other')], 're');
		expect(items).toEqual([
			{ insert: '/review', label: 'review', detail: 'x'.repeat(200), scope: 'user', kind: 'skill', hint: '<pr>' },
			{ insert: '/clear', label: 'clear', scope: 'builtin', kind: 'builtin', aliases: ['reset'] },
		]);
		expect(RepBodies['session.complete'].parse({ items })).toEqual({ items });
	});
});
