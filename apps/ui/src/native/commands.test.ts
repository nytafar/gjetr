import { describe, expect, it } from 'vitest';
import { COMMANDS_FRESH_MS, entryOf, HostCommands } from './commands';
import type { AskSession } from './live';

const item = (name: string) => ({ insert: `/${name}`, label: name, scope: 'user', kind: 'skill' });

describe('the host’s commands', () => {
	it('are the plugin’s entries, whatever a newer host calls them', () => {
		expect(entryOf({ insert: '/a:b', detail: 'does it', scope: 'plugin', kind: 'skill', hint: '<x>', aliases: ['c'] })).toEqual({ name: 'a:b', scope: 'plugin', kind: 'skill', description: 'does it', argumentHint: '<x>', path: null, aliases: ['c'] });
		expect(entryOf({ insert: '$a', kind: 'skill' })).toMatchObject({ name: 'a', trigger: '$' });
		expect(entryOf({ insert: '/a', scope: 'team', kind: 'macro' })).toMatchObject({ scope: 'user', kind: 'command' });
	});

	it('are asked for once, kept, and read again behind what is shown', async () => {
		let now = 0;
		const answers = [[item('one')], [item('one'), item('two')]];
		const asked: unknown[] = [];
		const ask: AskSession = async (request) => (asked.push(request), { items: answers.shift() });
		const commands = new HostCommands(ask, () => now);
		const [a, b] = await Promise.all([commands.catalog(), commands.catalog()]);
		expect([a, b].map((l) => l.length)).toEqual([1, 1]);
		expect(asked).toEqual([{ t: 'session.complete', trigger: '/', query: '' }]);
		now = COMMANDS_FRESH_MS;
		expect(commands.catalog()).toHaveLength(1);
		await new Promise((r) => setTimeout(r));
		expect(commands.catalog()).toHaveLength(2);
		expect(asked).toHaveLength(2);
	});

	it('are none where the host does not answer, and asked for again', async () => {
		let up = false;
		const commands = new HostCommands(async () => {
			if (!up) throw new Error('unsupported');
			return { items: [item('one')] };
		});
		expect(await commands.catalog()).toEqual([]);
		up = true;
		expect(await commands.catalog()).toHaveLength(1);
	});
});
