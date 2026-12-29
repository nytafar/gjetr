// What a Claude session runs with (model, effort, permission mode) as its terminal shows it, and changing it
// there (design 05, U86-U91). Claude takes no such change but in its own pickers: the plugin's driver
// (`@gjetr/plugin/settings`) opens them with `/model` and `/effort`, moves one key at a time with a read after
// each, and presses `s` for this session only or `enter` for new sessions too (an effort's default is one command,
// `/effort high`). This module gives it the terminal through hc, and holds the rest of the host off the terminal
// meanwhile: a prompt typed into an open picker would answer it.
import type { Clock } from '@gjetr/protocol';
import { parseTerminal, type HerdrTerminal } from '@gjetr/herdr';
import { agentFormat } from '@gjetr/plugin/session';
import { PANE_GATE } from '@gjetr/plugin/queue';
import { checkScreenKey, screenSettingsSender, SessionStartReads, toMainView, type ScreenAccess, type SessionSettingsSender } from '@gjetr/plugin/settings';
import type { SessionInfo as PluginInfo } from '@gjetr/plugin/turns';
import type { OwnRequest } from '../herdr/ownRequest.ts';
import type { Outcome, SettingName } from './agent.ts';

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

const CLAUDE = agentFormat('claude')!;
/**
 * How long a command's `terminal.send` is waited for: hc refuses at once, and otherwise answers only some
 * seconds after it typed, when it knows whether a turn began. The driver sees on the screen what came of it.
 */
const SEND_REFUSAL_MS = 1_000;
const MOVED = 'Claude is in another session in this terminal now';

export interface ClaudeSettingsOptions {
	/** hc's requests; also what the terminal's gate is kept under, so every session of one host shares it. */
	request: Request;
	clock: Clock;
	/** The terminal the session runs in now. */
	addr: () => string;
	/** Whether the session still runs in that terminal: not after a `/clear`, a restart or its end. */
	here: () => boolean;
	/** Whether Claude is at rest in a terminal that says `working`, for what it left running. */
	resting: (t: HerdrTerminal) => boolean;
	/** A `terminal.send` that can be called off while hc holds it back for a person's draft. */
	sendCommand?: ((params: Record<string, unknown>) => OwnRequest) | undefined;
	/** The terminal's screen with its styles: tells Claude's own dim suggestion in the input from a person's draft. */
	styledScreen?: ((addr: string) => Promise<string>) | undefined;
	/** What is known here changed, or the terminal is free again. */
	changed: () => void;
}

/** What the reads at the start go by. */
export interface StartFacts {
	session: string;
	status: string | undefined;
	/** What the transcript says; what it says is never read off the screen. */
	info: PluginInfo;
}

export class ClaudeSettings {
	#o: ClaudeSettingsOptions;
	#driver: SessionSettingsSender;
	#screen: ScreenAccess;
	#sleep: (ms: number) => Promise<void>;
	/** The last way back to the main conversation; one at a time, or their keys would mix. */
	#going: Promise<void> = Promise.resolve();
	#start: SessionStartReads;
	/** The change under way; settles, never rejects. */
	#change: Promise<unknown> | null = null;
	/** Calls off the command hc may still hold. */
	#recall: (() => void) | null = null;
	/** The model the start reads were last made for, by its name. */
	#model: string | undefined;
	#blocked: string | null = null;
	#offGate: () => void;

	constructor(o: ClaudeSettingsOptions) {
		this.#o = o;
		const sleep = (ms: number): Promise<void> => new Promise((r) => void o.clock.after(ms, r));
		/** Every key and command is for this session: the next one in the terminal gets none of them. */
		const mine = (): void => {
			if (!o.here()) throw new Error(MOVED);
		};
		const screen: ScreenAccess = {
			read: async (terminal) => {
				const r = await o.request<{ text?: unknown } | null>('terminal.read', { terminal, lines: 0 });
				if (typeof r?.text !== 'string') throw new Error('hc did not return the screen');
				return r.text;
			},
			...(o.styledScreen ? { readStyled: o.styledScreen } : {}),
			press: async (terminal, key) => {
				mine();
				await o.request('terminal.keys', { terminal, keys: [checkScreenKey(key)] });
			},
			type: () => Promise.reject(new Error('A settings change types no text.')),
		};
		this.#screen = screen;
		this.#sleep = sleep;
		this.#driver = screenSettingsSender({
			screen,
			prompt: {
				send: async (terminal, text) => {
					const status = parseTerminal(await o.request('terminal.get', { terminal }))?.status?.state;
					mine();
					// `if`: hc looks again when it types. A turn begun meanwhile would take the command as a prompt.
					// It knows no `done` here, and would refuse one.
					const params = { terminal, text, ...(status === 'idle' ? { if: status } : {}) };
					const sent = o.sendCommand?.(params) ?? { answer: o.request('terminal.send', params), cancel: () => {} };
					this.#recall = sent.cancel;
					sent.answer.catch(() => {});
					await Promise.race([sent.answer, sleep(SEND_REFUSAL_MS)]);
				},
			},
			reader: CLAUDE.screenSettings!,
			status: async (terminal) => {
				const t = parseTerminal(await o.request('terminal.get', { terminal }));
				// Claude takes a change while only what it left running works.
				return t && o.resting(t) ? 'idle' : (t?.status?.state ?? null);
			},
			// No owner once the session has left: a picker it left open went with it, and the terminal is free.
			owner: () => (o.here() ? o.request : null),
			clock: { now: () => o.clock.now(), sleep },
			...(CLAUDE.models ? { models: CLAUDE.models } : {}),
			...(CLAUDE.modeLabels ? { modeLabels: CLAUDE.modeLabels } : {}),
		});
		this.#start = new SessionStartReads({ reader: () => this.#driver.readStart ?? null, onChange: o.changed });
		this.#offGate = PANE_GATE.on(() => {
			const now = PANE_GATE.sendBlock(o.request, o.addr());
			if (now === this.#blocked) return;
			this.#blocked = now;
			o.changed();
		});
	}

	/** What Claude's screen said the session was started with, where it has been read. */
	started(session: string): PluginInfo | null {
		return this.#start.current(this.#o.addr(), session);
	}

	/**
	 * Reads the screen while the transcript does not say what the session runs with. Claude at rest draws it at
	 * the top of a new session; at work or in a dialog there is nothing to read.
	 */
	look({ session, status, info }: StartFacts): void {
		if (status !== 'idle' && status !== 'done') return;
		// Another model: what the screen said of the last one's effort is not this one's.
		const model = info.model?.label;
		if (this.#model && model !== this.#model) this.#start.stop();
		this.#model = model;
		this.#start.update({ paneId: this.#o.addr(), session, status, info });
	}

	/**
	 * Brings `terminal` to Claude's main conversation: what is typed goes to whatever it shows, which may be a
	 * subagent somebody looks at there. Rejects when it does not get there: then nothing may be typed. A screen that
	 * cannot be read says nothing against it.
	 */
	toMain(terminal: string): Promise<void> {
		const go = async (): Promise<void> => {
			let pressed = false;
			try {
				await toMainView({
					read: this.#screen.read,
					press: (addr, key) => {
						pressed = true;
						return this.#screen.press(addr, key);
					},
				}, terminal, this.#sleep);
			} catch (e) {
				if (pressed) throw e;
			}
		};
		return (this.#going = this.#going.catch(() => {}).then(go));
	}

	/** Waits for a change under way, then says why nothing may be typed, or null when it may. */
	async free(): Promise<{ code: string; error: string } | null> {
		if (this.#change) {
			await this.#change;
			if (!this.#o.here()) return { code: 'stale', error: `${MOVED}. Nothing was sent.` };
		}
		const error = PANE_GATE.sendBlock(this.#o.request, this.#o.addr());
		return error ? { code: 'blocked', error } : null;
	}

	/** Runs one send with the terminal's gate held against a change. */
	send<T>(work: () => Promise<T>): Promise<T> {
		return PANE_GATE.send(this.#o.request, this.#o.addr(), work);
	}

	/**
	 * Changes the model or the effort, for this session or as Claude's default for new ones too. `agreed`: the user was asked whether to switch, as
	 * Claude asks when the conversation has replies; without it Claude's question is answered no.
	 */
	async set(setting: SettingName, value: string, scope: 'session' | 'default', agreed: boolean): Promise<Outcome> {
		const no = (code: string, error: string): Outcome => ({ ok: false, code, error });
		if (setting === 'mode') return no('unsupported', 'The mode is changed in the terminal, with shift+tab.');
		const known = setting === 'model' ? CLAUDE.models?.some((m) => m.value === value) : CLAUDE.efforts.includes(value);
		if (!known) return no('unsupported', `Claude has no ${setting} called ${value}.`);
		let refusedAsk = false;
		const ask = async (): Promise<boolean> => {
			refusedAsk = !agreed;
			return agreed;
		};
		if (!this.#o.here()) return no('stale', `${MOVED}. Nothing was changed.`);
		if (this.#change) return no('busy', 'Another change is under way in this session. Nothing was changed.');
		const addr = this.#o.addr();
		const run = this.toMain(addr).then(() => (setting === 'model' ? this.#driver.setModel(addr, value, scope, ask) : this.#driver.setEffort(addr, value, scope)));
		this.#change = run.catch(() => {});
		try {
			await run;
			return refusedAsk ? no('unavailable', 'Claude asks before it switches model in a conversation. Nothing was changed; pick the model again.') : { ok: true };
		} catch (e) {
			const said = e instanceof Error ? e.message : String(e);
			return no('unavailable', `${said.charAt(0).toUpperCase()}${said.slice(1)}`.replace(/\.?$/, '.'));
		} finally {
			// The picker never opened: hc may still hold the command for a person's draft, and must not send it then.
			this.#recall?.();
			this.#recall = null;
			this.#change = null;
			this.#o.changed();
		}
	}

	close(): void {
		this.#offGate();
		this.#start.stop();
	}
}
