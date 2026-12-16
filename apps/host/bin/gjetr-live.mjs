#!/usr/bin/env node
// The plugin's packages are built from the pinned commit, here when it moved since the last build (packages/plugin/build.mjs).
const { buildPlugin } = await import('../../../packages/plugin/build.mjs');
if (await buildPlugin()) console.error('gjetr-live: built packages/plugin/dist');
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
