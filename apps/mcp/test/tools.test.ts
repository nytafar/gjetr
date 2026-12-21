// What the chats are given to read. ChatGPT keeps the tool list from its review, so a change to it is a decision:
// look at the diff of the snapshot, then `npx vitest run apps/mcp -u`.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, it } from 'vitest';
import { startMcp } from '../src/index.ts';

const prompt = readFileSync(new URL('../../../prompts/mcp.md', import.meta.url), 'utf8').trim();

it('is this list of tools, the same in both eras, and says nothing it should not', async () => {
	const run = await startMcp({ config: { enabled: true, skipPermissions: true, port: 0 }, endpoint: () => '', stateDir: mkdtempSync(join(tmpdir(), 'gjetr-mcp-')), instructions: prompt, version: '1', log: () => {} });
	if (!run.ok) throw new Error(run.why);
	try {
		const list = async (o: ConstructorParameters<typeof Client>[1]) => {
			const c = new Client({ name: 't', version: '1' }, o);
			await c.connect(new StreamableHTTPClientTransport(new URL(run.url)));
			expect(c.getInstructions()).toBe(prompt);
			const { tools } = await c.listTools();
			await c.close();
			return tools;
		};
		const tools = await list({ versionNegotiation: { mode: { pin: '2026-07-28' } } });
		expect(tools).toMatchSnapshot();
		expect(await list({})).toEqual(tools);
		// The host's own setting, what nobody can know from here, and what was left out on purpose.
		expect(JSON.stringify(tools) + prompt).not.toMatch(/skip.?permission|without permission|\bcached?\b|\bcold\b|\bwarm|interrupt|\bparent\b|\bhelper|\bhc\b/i);
		// A field added later must pass a client that kept today's list.
		for (const t of tools) {
			expect(t.outputSchema?.required).toEqual(['summary']);
			expect(JSON.stringify(t.outputSchema)).not.toContain('"additionalProperties":false');
		}
		expect(prompt.length).toBeLessThan(1600);
	} finally {
		await run.stop();
	}
});
