#!/usr/bin/env node
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
