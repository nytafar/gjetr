// What a host drives, without an agent, a model or an account, for host-live.mjs:
//   node stand-in.mjs claude <transcript>   a program in an hc terminal that looks like Claude Code to the host: it
//                                           says its state (OSC 7501), names its transcript as the session hook does,
//                                           and answers a pasted prompt with a turn in that transcript
//   node stand-in.mjs codex <log>           a `codex app-server` that answers every request with nothing, and
//                                           writes down what it was asked
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';

/** Adds a prompt (`user`) or an answer (`assistant`) to a transcript as Claude Code writes one: each line names the one before it. */
export function say(transcript, who, text) {
	const last = existsSync(transcript) ? JSON.parse(readFileSync(transcript, 'utf8').trimEnd().split('\n').at(-1)).uuid : null;
	const own = who === 'user'
		? { message: { role: who, content: text }, permissionMode: 'default', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human' }
		: { message: { model: 'claude-opus-5-5', id: `msg_${randomUUID()}`, type: 'message', role: who, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } };
	appendFileSync(transcript, `${JSON.stringify({ parentUuid: last, isSidechain: false, type: who, uuid: randomUUID(), timestamp: new Date().toISOString(), entrypoint: 'cli', cwd: '/home/user/project', sessionId: basename(transcript), version: '2.1.318', ...own })}\n`);
}

function claude(transcript) {
	const state = (word) => process.stdout.write(`\x1b]7501;state=${word}:app=claude-code\x1b\\`);
	execFileSync('hc', ['label', process.env.HC_TERMINAL_ID, `obsidian-herdr.session=${JSON.stringify({ v: 1, session: basename(transcript), pid: process.pid, transcript })}`], { stdio: 'ignore' });
	process.stdin.setRawMode(true);
	process.stdout.write('\x1b[?2004h'); // a paste comes marked, so its line breaks are not Enter
	state('idle');
	let typed = '';
	process.stdin.setEncoding('utf8').on('data', (keys) => {
		typed += keys;
		const at = typed.lastIndexOf('\r');
		if (at < 0) return;
		const prompt = typed.slice(0, at).replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '').replaceAll('\r', '\n').trim();
		typed = typed.slice(at + 1);
		if (!prompt) return;
		process.stdout.write(`> ${prompt}\r\n`);
		state('working');
		say(transcript, 'user', prompt);
		setTimeout(() => {
			say(transcript, 'assistant', `The stand-in heard: ${prompt}`);
			state('done');
		}, 500);
	});
}

function codex(log) {
	createInterface({ input: process.stdin }).on('line', (l) => {
		const { id, method } = JSON.parse(l);
		appendFileSync(log, `${method}\n`);
		if (id !== undefined) process.stdout.write(`${JSON.stringify({ id, result: {} })}\n`);
	});
}

if (import.meta.main) ({ claude, codex })[process.argv[2]](process.argv[3]);
