// A made-up Claude Code session in the transcript's own JSONL shape, folded by the plugin's real
// reducer (`agents/claude/transcript.ts`). Written for this spike; nothing here is a real session.

const SESSION = 's-spike';
const CWD = '/home/dev/code/gjetr-live';
let clock = Date.parse('2026-12-13T19:40:00.000Z');
let prev: string | null = null;
let n = 0;

function line(type: 'user' | 'assistant', message: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
	const uuid = `${type[0]}${++n}`;
	clock += 1500;
	const record = {
		parentUuid: prev,
		isSidechain: false,
		type,
		message,
		uuid,
		timestamp: new Date(clock).toISOString(),
		sessionId: SESSION,
		cwd: CWD,
		gitBranch: 'spike/ts-ui',
		version: '2.1.318',
		...extra,
	};
	prev = uuid;
	return JSON.stringify(record);
}

const human = (text: string): string =>
	line('user', { role: 'user', content: text }, { origin: { kind: 'human' }, promptSource: 'typed', permissionMode: 'acceptEdits' });

let msg = 0;
const usage = { input_tokens: 1200, cache_creation_input_tokens: 4000, cache_read_input_tokens: 61000, output_tokens: 900 };
const assistant = (content: Record<string, unknown>[]): string =>
	line('assistant', { id: `msg_${++msg}`, role: 'assistant', model: 'claude-fable-5-2', content, usage });
const text = (body: string): string => assistant([{ type: 'text', text: body }]);
const thinking = (body: string): string => assistant([{ type: 'thinking', thinking: body, signature: 'sig' }]);

let toolN = 0;
function tool(name: string, input: Record<string, unknown>, result: string, extra: Record<string, unknown> = {}): string[] {
	const id = `toolu_${++toolN}`;
	return [
		assistant([{ type: 'tool_use', id, name, input }]),
		line('user', { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: result }] }, { toolUseResult: extra }),
	];
}

const PLAN = `# Heading sizes in the native view

The session view drew every Markdown heading at the reading view's size. On a phone that is too large: an \`h1\` took three lines.

## What changed

- Headings follow the **prose size**, one step each: \`h1\` 1.25, \`h2\` 1.125, \`h3\` and below 1.
- Code blocks scroll sideways instead of wrapping.
- A long prompt folds after twelve lines.

### The rule

\`\`\`css
.session h1 { font-size: 1.25em; }
.session h2 { font-size: 1.125em; }
\`\`\`

| Element | Before | After |
|---|---|---|
| \`h1\` | 2.0em | 1.25em |
| \`h2\` | 1.6em | 1.125em |
| \`h3\` | 1.37em | 1em |

1. Read the renderer.
2. Change the scale.
3. Run the tests.

> A heading in a chat is a label, not a title page.

See [the design note](https://example.com/design) for the reasoning.
`;

/**
 * The session, [rounds] times over (each round with its own ids and later timestamps): one round is a
 * short session, more make a long one to scroll (`native.html?rounds=12`).
 */
export function transcript(rounds = 1): string[] {
	const lines: string[] = [];
	for (let i = 0; i < Math.max(1, rounds); i++) lines.push(...round());
	return lines;
}

const round = (): string[] => [
	human('The headings in the session view are huge on the phone. Find out why and fix it, then run the tests.'),
	thinking('The renderer uses the reading view typography. I should check the stylesheet first.'),
	text('I will look at how the session view sizes headings.'),
	...tool('Read', { file_path: `${CWD}/android/app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/session/Md.kt` }, 'package no.nyta.gjetrlive.phone.session\n…', {}),
	...tool('Grep', { pattern: 'headlineLarge', path: `${CWD}/android` }, 'Md.kt:41: h1 = typography.headlineLarge', {}),
	...tool(
		'Edit',
		{ file_path: `${CWD}/android/app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/session/Md.kt`, old_string: 'h1 = typography.headlineLarge', new_string: 'h1 = typography.titleMedium' },
		'The file has been updated.',
		{ filePath: `${CWD}/android/app-phone/src/main/kotlin/no/nyta/gjetrlive/phone/session/Md.kt`, structuredPatch: [] },
	),
	...tool('Bash', { command: './gradlew :app-phone:testDebugUnitTest', description: 'Run the phone unit tests' }, 'BUILD SUCCESSFUL in 41s\n38 tests completed', { stdout: 'BUILD SUCCESSFUL in 41s\n38 tests completed' }),
	text(PLAN),
	human('Good. Do the same for the watch app, and keep the prompt box rounded.'),
	text('On it. The watch uses its own type scale, so I am reading that first.'),
	...tool('Read', { file_path: `${CWD}/android/app-wear/src/main/kotlin/no/nyta/gjetrlive/wear/Theme.kt` }, 'package no.nyta.gjetrlive.wear\n…', {}),
	text('The watch has no Markdown at all: it shows plain lines. Nothing to change there.\n\nThe prompt box style is **rounded** already; it is the default (`DEFAULT_PROMPT_BOX_STYLE`).'),
];
