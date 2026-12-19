#!/bin/sh
':' //; r=${GJETR_RUNTIME:-}; [ -n "$r" ] || { bun --version >/dev/null 2>&1 && r=bun || r=node; }
':' //; case "${r##*/}" in bun) exec "$r" --no-env-file --config=/dev/null "$0" "$@" ;; esac; exec "$r" "$0" "$@"
// The lines above are both shell and JavaScript: run as a program, sh starts this file again with Bun when one
// runs, else with Node (GJETR_RUNTIME=node picks Node); to Bun and Node each is a string and a comment. Bun reads
// no .env or bunfig.toml from where it is called, as Node does not.
// The plugin's packages are built from the pinned commit, here when it moved since the last build (packages/plugin/build.mjs).
// The CoS's hc guard runs on each of its hc calls: answer it before the plugin check and the host's modules.
if (process.argv[2] === '__hc-guard') {
	const { hcGuardMain } = await import('../src/session/hcGuard.ts');
	process.exit(hcGuardMain(process.argv.slice(3)));
}
const { buildPlugin } = await import('../../../packages/plugin/build.mjs');
try {
	if (await buildPlugin()) console.error('gjetr: built packages/plugin/dist');
} catch (e) {
	// What is missing and how to get it, without a stack.
	console.error(`gjetr: ${e instanceof Error ? e.message : String(e)}`);
	process.exit(1);
}
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
