// The fake host (`gjetr-live serve --fake`): the real engine with a fake voice and echo targets.
// After each call opens it plays a short script: user utterance → delegation → answer (outcome
// `checked`) → spoken.
// The Kotlin track and the cross-language tests run against this.
//
// Design 04: it also runs the real herdr front (workspace, terminal streams, seen/pinned) on a
// fake herdr-core with a made-up workspace. Attaching to t1 (Claude Code) or t2 (Codex) replays a
// real recording from fixtures/terminal at its own pace, in a loop; keys typed into any fake
// terminal are echoed. t2 goes working → done every FAKE_TURN_MS, so the lists move.
//
// Design 10: usage from demoSource (the gallery's five accounts under aliases), kept in memory, with the fake
// agent terminals on those accounts.
//
// Design 05: the real session service, on fixtures read through the host's own parsers (fakeAgents.ts): the
// Claude terminals' transcripts and a recorded Codex App Server behind t2, so sessions are served as the
// real host serves them, over protocol 3 too.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetPath } from './assets.ts';
import type { Clock } from '@gjetr-live/protocol';
import { combineFeatures, combineTargets, type Features, type Targets, type VoiceProvider } from '@gjetr-live/engine';
import { echoTargets, fakeVoiceProvider } from '@gjetr-live/engine/testing';
import { fakeCore, parseRecording, type FakeCore, type RecordedFrame } from '@gjetr-live/hc/testing';
import { hcSessionTargets, workspaceLineIdOf, type HcCli } from '@gjetr-live/targets-hc';
import { accountId, createUsage, usageFeatures } from '@gjetr-live/usage';
import { demoIdentity, demoSource, memoryStore } from '@gjetr-live/usage/testing';
import { connectAppServer } from '@gjetr-live/codex';
import { LocalTranscriptSource } from '@gjetr-live/plugin/transcripts-node';
import { agentTerminals, claudeLabel, CODEX_TUI_LABELS, FAKE_CODEX, replayAppServer } from './fakeAgents.ts';
import { herdrFeatures } from './herdr/front.ts';
import { startHerdr } from './herdr/hub.ts';
import { ManagedCodex } from './session/managed.ts';
import { createSessionService, type HostSettings } from './session/service.ts';

export const DEMO_UTTERANCE = 'How many terminals are running?';
export const DEMO_ANSWER_PREFIX = 'Fake CoS answers';
/** The outcome the fake CoS reports with each answer, as the real one does with its outcome tag. */
export const DEMO_OUTCOME = 'checked';
export const FAKE_TURN_MS = 20_000;
/** The slow test line (design 06): long enough to be parked at the shortest setting, short enough for a test. */
export const SLOW_LINE = { id: 'slow', kind: 'test', title: 'Slow (test)', state: 'idle', unheard: 0 } as const;
export const FAKE_SLOW_MS = 20_000;

/** The fake core's terminals (hc Terminal records). Made up; no real names or paths. */
export function fakeTerminals(now: number): Array<Record<string, unknown>> {
	const base = { die_with_parent: false, keep: false, notify: false, rm: false, screen: 'exact', identity: '', pid: 1, foreground: null, reason: null, exit_code: null, signal: null, finished_ms: null };
	const t = (address: string, o: Record<string, unknown>) => ({ ...base, address, argv: ['/usr/bin/bash'], cwd: '/home/user', state: 'live', labels: {}, status: null, reported: false, turn: 0, title: '', parent: null, status_ms: null, created_ms: now - 3_600_000, cols: 120, rows: 40, name: null, ...o });
	const claude = (state: string, extra: Record<string, unknown> = {}) => ({ state, app: 'claude-code', ...extra });
	return [
		t('t1', { name: 'vault-2', argv: ['claude'], cwd: '/home/user/vault', title: '✳ Workspace per vault', reported: true, turn: 4, status_ms: now - 120_000, cols: 52, rows: 30,
			status: claude('blocked', { kind: 'permission', msg: 'approve Bash: npm test' }), labels: { 'herdr.seen': '3', 'herdr.space': 'sp-vault', where: 'vault / 1', ...claudeLabel('t1') } }),
		t('t2', { name: 'api', argv: ['codex'], cwd: '/home/user/code/api', title: 'codex', reported: true, turn: 7, status_ms: now - 30_000, cols: 52, rows: 30,
			status: { state: 'working', app: 'codex' }, labels: { 'herdr.seen': '7', where: 'vault / review', ...CODEX_TUI_LABELS } }),
		t('t3', { cwd: '/home/user/vault', title: 'user@box:~/vault' }),
		t('t4', { name: 'release', argv: ['claude'], cwd: '/home/user/code/gjetr', reported: true, turn: 12, status_ms: now - 600_000,
			status: claude('done'), labels: { 'herdr.seen': '11', 'herdr.pinned': '1', where: 'gjetr / 1', ...claudeLabel('t4') } }),
		t('t5', { argv: ['claude'], cwd: '/home/user/notes', reported: true, turn: 2, status_ms: now - 3_000_000, status: claude('idle'), labels: { 'herdr.seen': '2', ...claudeLabel('t5') } }),
		t('mac/t3', { name: 'ios', argv: ['codex'], cwd: '/Users/user/app', reported: true, turn: 3, status_ms: now - 90_000, status: { state: 'idle', app: 'codex' }, labels: {} }),
	];
}

export const FAKE_DOC = {
	spaces: [
		{ id: 'sp-vault', name: 'vault', folder: '/home/user/vault', tabs: [
			{ id: 'tb-h1', name: '', root: { id: 'tb-h1', type: 'row', children: [
				{ id: 'p1', type: 'block', content: { terminal: 't1' } },
				{ id: 'p2', type: 'block', content: { terminal: 't3' } }] } },
			{ id: 'tb-h2', name: 'review', root: { id: 'p3', type: 'block', content: { terminal: 't2' } } }] },
		{ id: 'sp-gjetr', name: 'gjetr', folder: '/home/user/code/gjetr', tabs: [
			{ id: 'tb-g1', name: '', root: { id: 'p4', type: 'block', content: { terminal: 't4' } } },
			{ id: 'tb-g2', name: 'mac', root: { id: 'p5', type: 'block', content: { terminal: 'mac/t3' } } }] },
	],
};

export const FAKE_MACHINES = [
	{ name: 'mac', state: 'connected', target: 'mac', id: 'm-mac', host: 'mac', version: '0.1.21' },
	{ name: 'studio', state: 'unreachable', why: 'cannot reach studio: ssh: connect to host studio port 22: Connection timed out', target: 'studio', id: 'm-studio', host: 'studio', version: '0.1.20' },
];

/** The demo account each fake agent terminal runs on (Term.account). */
export const FAKE_ACCOUNTS: Record<string, string> = {
	t1: accountId(demoIdentity('claude', 'private')),
	t2: accountId(demoIdentity('codex', 'private')),
	t4: accountId(demoIdentity('claude', 'work')),
	t5: accountId(demoIdentity('claude', 'work')),
};

/** fixtures/terminal/<name>.{bin,json} as paced frames, or none when the files are not there. */
export function loadRecording(name: string, dir = assetPath('fixtures/terminal')): RecordedFrame[] {
	const bin = join(dir, `${name}.bin`);
	if (!existsSync(bin)) return [];
	const meta = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as { timesMs?: number[] };
	const b = readFileSync(bin);
	return parseRecording(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), meta.timesMs);
}

/** A fake core with the made-up workspace. `clock`: replay at the recorded pace and move t2 until `stop`. */
export function fakeWorkspaceCore(clock?: Clock): { core: FakeCore; stop(): void } {
	let cancel: (() => void) | null = null;
	const now = clock?.now() ?? Date.now();
	const core = fakeCore({
		terminals: [...fakeTerminals(now), ...agentTerminals(now)],
		docs: { 'herdr-app': FAKE_DOC },
		machines: FAKE_MACHINES,
		recordings: { t1: loadRecording('claude-code'), t2: loadRecording('codex') },
		echo: true,
		...(clock ? { clock, loopAfterMs: 5000 } : {}),
	});
	if (clock) {
		let working = true;
		const step = () => {
			const t2 = core.terminals.get('t2');
			const turn = Number(t2?.turn ?? 0);
			const ms = clock.now();
			if (working) {
				core.emit('status', 't2', { status: { state: 'done', app: 'codex' }, records: {}, reported: true, status_ms: ms });
				core.emit('turn', 't2', { turn: turn + 1, state: 'done' });
			} else core.emit('status', 't2', { status: { state: 'working', app: 'codex' }, records: {}, reported: true, status_ms: ms });
			working = !working;
			cancel = clock.after(FAKE_TURN_MS / 2, step);
		};
		cancel = clock.after(FAKE_TURN_MS / 2, step);
	}
	return { core, stop: () => cancel?.() };
}

/** HcCli over the fake core: sends succeed and the turn ends at once; the screen says so. */
function fakeHcCli(): HcCli {
	return {
		send: async () => ({ started: true, status: 'idle', wait: { status: 'done' } }),
		wait: async () => ({ status: 'done' }),
		screen: async (addr) => `fake terminal ${addr}\n$ `,
		readFile: async () => '',
		interrupt: async () => {},
	};
}

export function fakeComposition(clock: Clock, opts: { scriptDelayMs?: number; answerDelayMs?: number; slowMs?: number; hostName?: string } = {}): { voice: VoiceProvider; targets: Targets; features: Features; parkAfterMs: () => number; answerLine(addr: string): Promise<string | null>; close(): Promise<void> } {
	const inner = fakeVoiceProvider({ echoSpeech: true });
	// The script plays once per call: a resumed call (design 06) opens a new session without it.
	const scripted = new Set<string>();
	const voice: VoiceProvider = {
		id: 'fake-demo',
		capabilities: () => inner.capabilities(),
		async open(req, signal) {
			const s = await inner.open(req, signal);
			if (!scripted.has(req.callId)) {
				scripted.add(req.callId);
				clock.after(opts.scriptDelayMs ?? 800, () => {
					s.user(DEMO_UTTERANCE);
					s.handoff(`demo-${req.callId}`, DEMO_UTTERANCE);
				});
			}
			return s;
		},
	};
	const hostName = opts.hostName ?? 'fake-host';
	const fake = fakeWorkspaceCore(clock);
	const hub = startHerdr({ spawn: fake.core.spawn, clock });
	const echo = echoTargets({ clock, delayMs: opts.answerDelayMs ?? 500, prefix: DEMO_ANSWER_PREFIX, outcome: DEMO_OUTCOME });
	// A line whose answers take a while, so a call on it gets parked (design 06).
	const slow = echoTargets({ lines: [{ ...SLOW_LINE }], clock, delayMs: opts.slowMs ?? FAKE_SLOW_MS, prefix: DEMO_ANSWER_PREFIX, outcome: DEMO_OUTCOME });
	const targets = combineTargets(echo, slow, hcSessionTargets({ hc: fakeHcCli(), state: hub.state, clock, machine: hostName }));
	// The device settings, kept in memory: requireTap, and parkAfterSec, which the engine reads.
	let settings: HostSettings = { requireTap: false, parkAfterSec: 15 };
	const request = <T>(method: string, params?: Record<string, unknown>, o?: { timeoutMs?: number }) => hub.hc.request<T>(method, params, o);
	const codex = replayAppServer(FAKE_CODEX.recording, clock);
	const connectCodex = () => connectAppServer(codex, { client: { name: 'gjetr-live', title: 'Gjetr', version: '0.1.0' }, clock, unhandled: 'leave' });
	const sessions = createSessionService({
		herdr: hub.state, request, clock, hostId: hostName, connectCodex,
		managed: new ManagedCodex({ request, connect: connectCodex, newId: () => randomUUID(), now: () => clock.now() }),
		settings: { get: () => settings, set: (v) => void (settings = { ...settings, ...v }) },
		localTranscripts: new LocalTranscriptSource(),
		accounts: { of: (t) => (t ? FAKE_ACCOUNTS[t.address] : undefined), bind: () => {} },
	});
	const herdr = herdrFeatures({ hub, clock, hostName, lineIdOf: workspaceLineIdOf(hub.state), session: sessions, accounts: { of: (t) => FAKE_ACCOUNTS[t.address], bind: () => {} } });
	const usage = createUsage({ sources: [demoSource(clock)], store: memoryStore(), clock });
	return {
		voice,
		targets,
		features: combineFeatures([herdr, usageFeatures(usage)]),
		parkAfterMs: () => settings.parkAfterSec * 1000,
		// A done alert's `last` (protocol 3): the last answer of the terminal's session, as the real host reads it.
		answerLine: (addr) => sessions.engine.answerLine(addr),
		async close() {
			fake.stop();
			herdr.close();
			hub.close();
			await usage.close();
		},
	};
}
