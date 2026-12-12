#!/usr/bin/env node
// Fake `codex app-server` as a stdio process for sim tests. Same core as the in-memory fake.
// Env: FAKE_CODEX_MODE=answer|silent|error|not-logged-in, FAKE_CODEX_SCRIPT=<utterance> (user speaks
// it 1 s after realtime starts and hands it off), FAKE_CODEX_DUMP=<file> (append received messages),
// FAKE_CODEX_ANSWER=recorded|placeholder (default recorded: the SDP answer from fixtures/codex-0.174).
import { appendFileSync, readFileSync } from 'node:fs';
import { FakeCodexCore } from '../src/testing/fakeCodex.ts';

const args = process.argv.slice(2);
if (args[0] !== 'app-server') {
	console.error('fake-codex: only `app-server` is supported');
	process.exit(2);
}
function recordedAnswer() {
	const f = new URL('../../../fixtures/codex-0.174/s2v3-webrtc-call.jsonl', import.meta.url);
	for (const line of readFileSync(f, 'utf8').split('\n')) {
		if (!line) continue;
		const fr = JSON.parse(line);
		if (fr.msg?.method === 'thread/realtime/sdp') return fr.msg.params.sdp;
	}
	return 'v=0 fake-answer';
}
const clock = { now: () => Date.now(), after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
const core = new FakeCodexCore(
	{
		mode: process.env.FAKE_CODEX_MODE ?? 'answer',
		answerSdp: process.env.FAKE_CODEX_ANSWER === 'placeholder' ? 'v=0 fake-answer' : recordedAnswer(),
		...(process.env.FAKE_CODEX_SCRIPT ? { script: { utterance: process.env.FAKE_CODEX_SCRIPT, delayMs: 1000 } } : {}),
		clock,
		turnDelayMs: Number(process.env.FAKE_CODEX_TURN_DELAY_MS ?? 300),
	},
	(obj) => process.stdout.write(JSON.stringify(obj) + '\n'),
);
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf('\n')) >= 0) {
		const line = buf.slice(0, i).trim();
		buf = buf.slice(i + 1);
		if (!line) continue;
		const msg = JSON.parse(line);
		if (process.env.FAKE_CODEX_DUMP) appendFileSync(process.env.FAKE_CODEX_DUMP, line + '\n');
		core.receive(msg);
	}
});
process.stdin.on('end', () => process.exit(0));
