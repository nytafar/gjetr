// Icons as SVG strings. Line icons are Lucide's (ISC), imported one by one so only these are bundled.
// The agent marks for Claude Code and Codex are the Gjetr plugin's own (src/views/kindIcons.ts, ours, MIT):
// plain geometry, not a vendor's logo.
import {
	ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, ArrowUpDown,
	ArrowUpToLine, AudioLines, Bot, Check, ChevronDown, ChevronsDown, ChevronsUp, CircleHelp, CornerDownRight,
	Keyboard, Layers, MessageSquareText, Mic, MicOff, Moon, Move, Pause, Phone, PhoneOff, Pin, Plus, Repeat,
	Server, Settings, ShieldAlert, SquareTerminal, Sun, Terminal, TriangleAlert, WifiOff, X,
} from 'lucide';

const LINE = {
	'arrow-down-to-line': ArrowDownToLine, 'arrow-left-to-line': ArrowLeftToLine, 'arrow-right-to-line': ArrowRightToLine,
	'arrow-up-to-line': ArrowUpToLine, 'arrow-up': ArrowUp, 'arrow-down': ArrowDown, 'arrow-left': ArrowLeft,
	'arrow-right': ArrowRight, 'arrow-up-down': ArrowUpDown, 'audio-lines': AudioLines, bot: Bot, check: Check,
	'chevron-down': ChevronDown, 'chevrons-down': ChevronsDown, 'chevrons-up': ChevronsUp, 'circle-help': CircleHelp,
	'corner-down-right': CornerDownRight, keyboard: Keyboard, layers: Layers, 'message-square-text': MessageSquareText,
	mic: Mic, 'mic-off': MicOff, moon: Moon, move: Move, pause: Pause, phone: Phone, 'phone-off': PhoneOff, pin: Pin,
	plus: Plus, repeat: Repeat, server: Server, settings: Settings, 'shield-alert': ShieldAlert,
	'square-terminal': SquareTerminal, sun: Sun, terminal: Terminal, 'triangle-alert': TriangleAlert, 'wifi-off': WifiOff, x: X,
};

const attrs = (a) => Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ');

/** A line icon. `size`: '' (20), 's' (16) or 'xs' (13). */
export function icon(name, size = '', cls = '') {
	const node = LINE[name];
	if (!node) throw new Error(`no icon ${name}`);
	const children = node[2].map(([tag, a]) => `<${tag} ${attrs(a)}/>`).join('');
	return `<svg class="gj-ico${size ? ` gj-ico-${size}` : ''}${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true">${children}</svg>`;
}

const CLAUDE =
	'<path d="M53 41L57.5 5L42.5 5L47 41ZM58.5 45.8L87.1 23.5L76.5 12.9L54.2 41.5Z' +
	'M59 53L95 57.5L95 42.5L59 47ZM54.2 58.5L76.5 87.1L87.1 76.5L58.5 54.2Z' +
	'M47 59L42.5 95L57.5 95L53 59ZM41.5 54.2L12.9 76.5L23.5 87.1L45.8 58.5Z' +
	'M41 47L5 42.5L5 57.5L41 53ZM45.8 41.5L23.5 12.9L12.9 23.5L41.5 45.8Z"/>';
const CODEX =
	'<path d="M39.6 20L17.6 50L39.6 80L28.4 80L6.4 50L28.4 20Z' +
	'M49.6 82L59.6 18L50.4 18L40.4 82Z' +
	'M71.6 20L93.6 50L71.6 80L60.4 80L82.4 50L60.4 20Z"/>';

/** What kind of thing runs in a terminal. A kind without a mark falls back to a robot. */
export const AGENT_KINDS = {
	'claude-code': { label: 'Claude Code', mark: CLAUDE },
	codex: { label: 'Codex', mark: CODEX },
	cos: { label: 'Stabssjef', line: 'audio-lines' },
	bash: { label: 'Skall', line: 'terminal' },
	sh: { label: 'Skall', line: 'terminal' },
};

export function agentMark(kind) {
	const k = AGENT_KINDS[kind];
	if (k?.mark) return `<svg class="gj-mark" viewBox="0 0 100 100" aria-hidden="true">${k.mark}</svg>`;
	return icon(k?.line ?? 'bot', 's');
}
