// The repo is public and made for any user (design 05, 4.9): no file names a real person, their home,
// their machines or their email. The rules are generic, so this file names nobody either:
// - home folders are /home/<placeholder> or /Users/<placeholder>;
// - an email address is at a reserved example domain;
// - a machine in data (`machine`, a machine's `name`, an `<machine>/t3` address) is a placeholder;
// - the commit authors' names, and this computer's user and host name, appear nowhere.
// To add a machine to test data, pick a name from MACHINES or add a made-up one there.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

/** Made-up machine names the test data may use. */
const MACHINES = new Set([
	'local', 'host', 'all', 'box', 'mac', 'laptop', 'desktop', 'server', 'tower', 'workstation', 'studio', 'lab',
	'vps', 'nas', 'pi', 'build-01', 'x', 'x1', 'xl', 'm', 'a', 'b', 'phone',
]);
/** Made-up home folder names. */
const HOMES = new Set(['user', 'u', 'x', 'dev', 'proj']);
const EMAIL_OK = /@(example\.(com|org|net|invalid)|[a-z0-9-]+\.invalid|users\.noreply\.github\.com)$/i;
const BINARY = /\.(png|webp|jpe?g|gif|ico|wav|mp3|ogg|jar|keystore|jks|so|aar|woff2?|ttf|otf|zip|gz)$/i;
/**
 * Third parties' licence texts, carried word for word as their licence requires (the fonts' OFL notices name
 * their authors' addresses): the email rule does not apply to them, the others do.
 */
const UPSTREAM_LICENCE = /^packages\/theme\/fonts\/[^/]+\.txt$/;
/** Words a name list may hold that are not anyone's name (a bot, the product an agent runs on). */
const NOT_NAMES = /^(bot|github|actions|claude|codex|noreply|dependabot)$/i;

function tracked(): string[] {
	return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0')
		.filter((f) => f && !BINARY.test(f) && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
}

function git(args: string[]): string {
	try {
		return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
	} catch {
		return '';
	}
}

/** Words that must not appear: the commit authors' names, this computer's user name and host name. */
function personalWords(): string[] {
	const names = git(['log', '--format=%an%n%cn']).split(/\s+/);
	// A CI machine's user and host ("runner", "fv-az…") are a service's, not a person's.
	const self = process.env.CI ? [] : [userInfo().username, hostname().split('.')[0] ?? ''];
	return [...new Set([...names, ...self].filter((w) => /^[\p{L}][\p{L}\d-]{2,}$/u.test(w) && !NOT_NAMES.test(w) && !MACHINES.has(w.toLowerCase()) && !HOMES.has(w.toLowerCase())))];
}

const SELF = 'scripts/fixture-privacy.test.ts'; // its examples are made up, and break the rules on purpose
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function problems(file: string, text: string, words: RegExp | null): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(/\/(?:home|Users)\/([A-Za-z0-9._-]+)/g)) {
		if (!HOMES.has(m[1]!.replace(/\.$/, ''))) out.push(`home folder ${m[0]}`);
	}
	for (const m of text.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g)) {
		if (m[0].startsWith('this@')) continue; // Kotlin's labelled this
		if (!EMAIL_OK.test(m[0]) && !UPSTREAM_LICENCE.test(file)) out.push(`email ${m[0]}`);
	}
	if (/^(fixtures|android\/.*\/test|apps\/.*\/test|packages\/.*\/test|apps\/host\/src\/fake|apps\/ui\/)/.test(file)) {
		const machine = /["']?machine["']?\s*[:=]\s*["']([^"'$]+)["']|Machine\(\s*"([^"]+)"|"name":\s*"([^"]+)",\s*"state":\s*"(?:local|connected|unreachable)"|\{\s*name:\s*'([^']+)',\s*state:\s*'(?:local|connected|unreachable)'|"(?:addr|address|terminal|parent)":\s*"([^"/]+)\/t\d+"/g;
		for (const m of text.matchAll(machine)) {
			const name = m.slice(1).find((g) => g !== undefined)!;
			if (!MACHINES.has(name) && !name.includes('$')) out.push(`machine ${name}`);
		}
	}
	if (words) for (const m of text.matchAll(words)) out.push(`personal name ${m[0]}`);
	return out.map((p) => `${file}: ${p}`);
}

it('no tracked file names a real person, their home, machines or email', () => {
	const files = tracked();
	expect(files.length).toBeGreaterThan(200);
	const personal = personalWords();
	const words = personal.length ? new RegExp(`\\b(?:${personal.map(escape).join('|')})\\b`, 'giu') : null;
	const bad = files.filter((f) => f !== SELF).flatMap((f) => problems(f, readFileSync(join(root, f), 'utf8'), words));
	expect(bad).toEqual([]);
});

it('the rules catch what they are for', () => {
	const words = /\b(?:Kari|Nordmann)\b/giu;
	expect(problems('fixtures/x.json', '{"cwd":"/home/kari/code","machine":"karis-pc","addr":"karis-pc/t3"}\nkari@mail.no\nKari wrote this', words)).toEqual([
		'fixtures/x.json: home folder /home/kari',
		'fixtures/x.json: email kari@mail.no',
		'fixtures/x.json: machine karis-pc',
		'fixtures/x.json: machine karis-pc',
		'fixtures/x.json: personal name kari',
		'fixtures/x.json: personal name kari',
		'fixtures/x.json: personal name Kari',
	]);
	expect(problems('fixtures/x.json', '{"cwd":"/home/user/code","machine":"laptop"} user@example.com this@Session.linger', words)).toEqual([]);
});

it('usage fixtures hold only made-up ids', () => {
	// Recorded cswap and Codex output (design 10): an account or organisation id is made up (00000000-…), never a real one.
	const all = tracked().filter((f) => f.startsWith('fixtures/usage/'));
	expect(all.length).toBeGreaterThan(3);
	const bad: string[] = [];
	for (const f of all) {
		for (const m of readFileSync(join(root, f), 'utf8').matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)) {
			if (!m[0].startsWith('00000000-')) bad.push(`${f}: ${m[0]}`);
		}
	}
	expect(bad).toEqual([]);
});
