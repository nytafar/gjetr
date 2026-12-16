import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
	// apps/ui's native view imports the Gjetr plugin (the submodule) as `@plugin`, with `obsidian` as the stand-in.
	resolve: {
		alias: {
			'@plugin': at('./vendor/obsidian-herdr/src'),
			obsidian: at('./apps/ui/src/native/obsidian-shim.ts'),
			'gjetr:icons': at('./apps/ui/src/native/testing/icons.ts'),
		},
	},
	test: {
		// packages/plugin/dist: the plugin's packages as the host loads them, built from the pinned commit.
		globalSetup: ['./scripts/lib/build-plugin.ts'],
		include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'scripts/**/*.test.ts'],
		exclude: ['**/*.live.test.ts', '**/*.sim.test.ts', '**/node_modules/**', 'e2e/**'],
		testTimeout: 15000,
	},
});
