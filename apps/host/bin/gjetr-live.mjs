#!/usr/bin/env node
// The CLI's name before the rename. Shims and services written by an earlier install run this file; it
// runs gjetr.mjs. Remove once no install points here.
await import('./gjetr.mjs');
