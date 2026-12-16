// vitest's global setup: the tests load the plugin's packages as the host does, from packages/plugin/dist.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export default async function setup(): Promise<void> {
	if (!existsSync(join(import.meta.dirname, '../../vendor/obsidian-herdr/src/packages'))) return;
	const { buildPlugin } = (await import('../../packages/plugin/build.mjs' as string)) as { buildPlugin(): Promise<boolean> };
	await buildPlugin();
}
