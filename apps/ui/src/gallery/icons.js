// Icons as SVG strings. Line icons are Lucide's (ISC), imported one by one so only these are bundled.
// The agent marks for Claude Code and Codex are the Gjetr plugin's own (src/views/kindIcons.ts, ours, MIT):
// plain geometry, not a vendor's logo.
import {
	ArrowBigUp, ArrowDown, ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, ArrowUp, AudioLines, Bell, BellOff,
	Bot, Check, ChevronDown, ChevronRight, ChevronUp, Eye, FileText, Gauge, CircleHelp, CornerDownLeft, CornerDownRight, Ellipsis, FlaskConical, Keyboard,
	Link, List, MessageSquareText, Mic, MicOff, Minus, Monitor, Moon, Move, Palette, Pause, Phone, PhoneOff, Pin, PinOff, Play, Plus, Server, Settings,
	ShieldAlert, SquareTerminal, Sun, Terminal, TriangleAlert, Volume2, WifiOff, X,
} from 'lucide';

const LINE = {
	'arrow-big-up': ArrowBigUp, 'arrow-down': ArrowDown, 'arrow-left': ArrowLeft, 'arrow-left-to-line': ArrowLeftToLine,
	'arrow-right': ArrowRight, 'arrow-right-to-line': ArrowRightToLine, 'arrow-up': ArrowUp, 'audio-lines': AudioLines,
	bell: Bell, 'bell-off': BellOff, bot: Bot, check: Check, 'chevron-down': ChevronDown, 'chevron-right': ChevronRight, 'chevron-up': ChevronUp, eye: Eye, 'file-text': FileText, gauge: Gauge,
	'circle-help': CircleHelp, 'corner-down-left': CornerDownLeft, 'corner-down-right': CornerDownRight, ellipsis: Ellipsis,
	'flask-conical': FlaskConical, keyboard: Keyboard, link: Link, list: List, 'message-square-text': MessageSquareText, mic: Mic,
	'mic-off': MicOff, minus: Minus, monitor: Monitor, moon: Moon, move: Move, palette: Palette, pause: Pause, phone: Phone,
	'phone-off': PhoneOff, pin: Pin, 'pin-off': PinOff, play: Play,
	plus: Plus, server: Server, settings: Settings, 'shield-alert': ShieldAlert, 'square-terminal': SquareTerminal,
	sun: Sun, terminal: Terminal, 'triangle-alert': TriangleAlert, 'volume-2': Volume2, 'wifi-off': WifiOff, x: X,
};

const attrs = (a) => Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ');

/** A line icon. `size`: '' (20), 's' (16) or 'xs' (13). */
export function icon(name, size = '', cls = '') {
	const node = LINE[name];
	if (!node) throw new Error(`no icon ${name}`);
	const children = node[2].map(([tag, a]) => `<${tag} ${attrs(a)}/>`).join('');
	return `<svg class="gj-ico${size ? ` gj-ico-${size}` : ''}${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true">${children}</svg>`;
}

export const CLAUDE =
	'<path d="M53 41L57.5 5L42.5 5L47 41ZM58.5 45.8L87.1 23.5L76.5 12.9L54.2 41.5Z' +
	'M59 53L95 57.5L95 42.5L59 47ZM54.2 58.5L76.5 87.1L87.1 76.5L58.5 54.2Z' +
	'M47 59L42.5 95L57.5 95L53 59ZM41.5 54.2L12.9 76.5L23.5 87.1L45.8 58.5Z' +
	'M41 47L5 42.5L5 57.5L41 53ZM45.8 41.5L23.5 12.9L12.9 23.5L41.5 45.8Z"/>';
export const CODEX =
	'<path d="M39.6 20L17.6 50L39.6 80L28.4 80L6.4 50L28.4 20Z' +
	'M49.6 82L59.6 18L50.4 18L40.4 82Z' +
	'M71.6 20L93.6 50L71.6 80L60.4 80L82.4 50L60.4 20Z"/>';

/** What kind of thing runs in a terminal. A kind without a mark falls back to a robot. */
export const AGENT_KINDS = {
	'claude-code': { label: 'Claude Code', mark: CLAUDE },
	codex: { label: 'Codex', mark: CODEX },
	cos: { label: 'Chief of Staff', line: 'audio-lines' },
	bash: { label: 'Shell', line: 'terminal' },
	sh: { label: 'Shell', line: 'terminal' },
};

export function agentMark(kind) {
	const k = AGENT_KINDS[kind];
	if (k?.mark) return `<svg class="gj-mark" viewBox="0 0 100 100" aria-hidden="true">${k.mark}</svg>`;
	return icon(k?.line ?? 'bot', 's');
}
