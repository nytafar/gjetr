// A made-up workspace the lists are drawn from: 3 machines, 6 spaces, 26 agents and a few shells.
// `min` is minutes since the terminal last changed.

export const MACHINES = [
	{ name: 'xl', state: 'local' },
	{ name: 'mac', state: 'connected' },
	{ name: 'vps', state: 'unreachable', why: 'ssh: timed out' },
];

export const SPACES = [
	{ id: 'gjetr-live', machine: 'xl', folder: '~/code/gjetr-live', tabs: ['design', 'device', 'host', 'release', ''] },
	{ id: 'kaupang', machine: 'xl', folder: '~/code/kaupang', tabs: ['fiken', 'lean-cart', 'subscriptions', 'review'] },
	{ id: 'shop.example', machine: 'xl', folder: '~/sites/shop.example', tabs: ['copy', 'theme'] },
	{ id: 'vault', machine: 'xl', folder: '~/vault', tabs: ['log', 'desk'] },
	{ id: 'obsidian-herdr', machine: 'mac', folder: '~/code/obsidian-herdr', tabs: ['relay', 'codex', 'voice', 'docs'] },
	{ id: 'livesync-native', machine: 'mac', folder: '~/code/livesync-native', tabs: ['conflicts', 'e2ee', 'admin'] },
];

const a = (addr, machine, name, agent, space, tab, state, min, extra = {}) => ({
	addr: machine === 'xl' ? addr : `${machine}/${addr}`,
	machine, name, agent, space, tab, state, min,
	cwd: SPACES.find((s) => s.id === space)?.folder ?? extra.cwd ?? '~',
	...extra,
});

export const COS = {
	addr: 'cos', machine: 'xl', name: 'Chief of Staff', agent: 'cos', state: 'idle', min: 2, pinned: true, cos: true,
	note: 'CoS · gpt-6.2-sol',
};

export const AGENTS = [
	a('t7', 'xl', 'design round 2', 'claude-code', 'gjetr-live', 'design', 'working', 0, { progress: [3, 7], msg: 'drawing the key rail' }),
	a('t13', 'xl', 'gallery: screenshots', 'claude-code', 'gjetr-live', 'design', 'working', 0, { parent: 't7', msg: 'running shot.mjs' }),
	a('t14', 'xl', 'tokens: day theme', 'codex', 'gjetr-live', 'design', 'done', 4, { parent: 't7' }),
	a('t12', 'xl', 'device proof WebView', 'claude-code', 'gjetr-live', 'device', 'blocked', 1, { kind: 'permission', msg: 'Bash: adb install -r app-phone-debug.apk' }),
	a('t21', 'xl', 'host: two links', 'codex', 'gjetr-live', 'host', 'idle', 38),
	a('t3', 'xl', 'release alpha.6', 'claude-code', 'gjetr-live', 'release', 'done', 12, { pinned: true }),

	a('t31', 'xl', 'fiken reconciliation', 'claude-code', 'kaupang', 'fiken', 'blocked', 6, { kind: 'question', msg: 'Which period should I reconcile?' }),
	a('t32', 'xl', 'lean-cart checkout', 'claude-code', 'kaupang', 'lean-cart', 'working', 2, { progress: [9, 14], msg: 'running e2e' }),
	a('t33', 'xl', 'subscriptions: renewal', 'codex', 'kaupang', 'subscriptions', 'idle', 72),
	a('t34', 'xl', 'attribute suite review', 'claude-code', 'kaupang', 'review', 'error', 18, { msg: 'API error 529: overloaded' }),

	a('t41', 'xl', 'product copy: autumn', 'claude-code', 'shop.example', 'copy', 'done', 25),
	a('t42', 'xl', 'theme: cart', 'claude-code', 'shop.example', 'theme', 'idle', 180),

	a('t51', 'xl', 'daily log', 'claude-code', 'vault', 'log', 'idle', 300),
	a('t52', 'xl', 'desk round', 'claude-code', 'vault', 'desk', 'working', 1, { msg: 'reading 14 tabs' }),
	a('t53', 'xl', 'triage: tabs', 'claude-code', 'vault', 'desk', 'working', 0, { parent: 't52', progress: [2, 5] }),

	a('t60', 'xl', 'scratch: crawl-diff', 'codex', null, null, 'idle', 2880, { cwd: '~/scratch/crawl-diff' }),

	a('t4', 'mac', 'relay v2: handshake', 'claude-code', 'obsidian-herdr', 'relay', 'blocked', 3, { kind: 'permission', msg: 'Edit: src/relay/handshake.ts' }),
	a('t5', 'mac', '0.12 codex native view', 'codex', 'obsidian-herdr', 'codex', 'working', 1, { msg: 'reading the app-server schema' }),
	a('t6', 'mac', 'windows voice mic', 'claude-code', 'obsidian-herdr', 'voice', 'done', 47),
	a('t8', 'mac', 'docs: native-view.md', 'claude-code', 'obsidian-herdr', 'docs', 'idle', 120),

	a('t9', 'mac', 'conflicts: three-way', 'claude-code', 'livesync-native', 'conflicts', 'working', 4, { progress: [5, 6], msg: 'running the tests' }),
	a('t10', 'mac', 'e2ee key rotation', 'codex', 'livesync-native', 'e2ee', 'idle', 1440),
	a('t11', 'mac', 'admin-cli', 'claude-code', 'livesync-native', 'admin', 'done', 130),

	a('t2', 'vps', 'ledger: nightly job', 'claude-code', null, null, 'working', 120, { offline: true, cwd: '~/ledger' }),
	a('t3', 'vps', 'securo scan', 'codex', null, null, 'idle', 120, { offline: true, cwd: '~/securo' }),
];

// Terminals that are not agents: only the workspace shows them.
export const SHELLS = [
	a('t8', 'xl', 'serve', 'bash', 'gjetr-live', 'host', 'idle', 44),
	a('t9', 'xl', 'gradle', 'bash', 'gjetr-live', '', 'idle', 9),
	a('t35', 'xl', 'wp-env', 'bash', 'kaupang', 'lean-cart', 'idle', 200),
	a('t20', 'mac', 'esbuild watch', 'sh', 'obsidian-herdr', 'relay', 'idle', 15),
];

/** The agent in the middle on the pages that show a top bar. */
export const FOCUSED = AGENTS[0];
