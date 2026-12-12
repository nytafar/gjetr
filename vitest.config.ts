import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'scripts/**/*.test.ts'],
		exclude: ['**/*.live.test.ts', '**/*.sim.test.ts', '**/node_modules/**', 'e2e/**'],
		testTimeout: 15000,
	},
});
