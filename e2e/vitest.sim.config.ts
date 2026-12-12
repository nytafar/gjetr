import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['e2e/sim/**/*.sim.test.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } });
