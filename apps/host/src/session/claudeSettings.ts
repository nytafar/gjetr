// What a Claude session runs with (model, effort, permission mode) as its terminal shows it, and changing it
// there (design 05, U86-U91). Claude takes no such change but in its own pickers: the plugin's driver
// (`@gjetr/plugin/settings`) opens them with `/model` and `/effort`, moves one key at a time with a read after
// each, and presses `s`, for this session only. This module gives it the terminal through hc, and holds the
// rest of the host off the terminal meanwhile: a prompt typed into an open picker would answer it.
import type { Clock } from '@gjetr/protocol';
import { parseTerminal } from '@gjetr/herdr';
import { agentFormat } from '@gjetr/plugin/session';
import { PANE_GATE } from '@gjetr/plugin/queue';
import { checkScreenKey, screenSettingsSender, SessionStartReads, type ScreenAccess, type SessionSettingsSender } from '@gjetr/plugin/settings';
import type { SessionInfo as PluginInfo } from '@gjetr/plugin/turns';
import type { Outcome, SettingName } from './agent.ts';

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

const CLAUDE = agentFormat('claude')!;
/**
 * How long a command's `terminal.send` is waited for: hc refuses at once, and otherwise answers only some
 * seconds after it typed, when it knows whether a turn began. The driver sees on the screen what came of it.
 */
const SEND_REFUSAL_MS = 500;

export interface ClaudeSettingsOptions {
	/** hc's requests; also what the terminal's gate is kept under, so every session of one host shares it. */
	request: Request;
	clock: Clock;
	/** The terminal the session runs in now. */
	addr: () => string;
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
	#start: SessionStartReads;
	/** The change under way; settles, never rejects. */
	#change: Promise<unknown> | null = null;
	#blocked: string | null = null;
	#offGate: () => void;

	constructor(o: ClaudeSettingsOptions) {
		this.#o = o;
		const sleep = (ms: number): Promise<void> => new Promise((r) => void o.clock.after(ms, r));
		const screen: ScreenAccess = {
			read: async (terminal) => {
				const r = await o.request<{ text?: unknown } | null>('terminal.read', { terminal, lines: 0 });
				if (typeof r?.text !== 'string') throw new Error('hc did not return the screen');
				return r.text;
			},
			...(o.styledScreen ? { readStyled: o.styledScreen } : {}),
			press: async (terminal, key) => void (await o.request('terminal.keys', { terminal, keys: [checkScreenKey(key)] })),
			type: () => Promise.reject(new Error('A settings change types no text.')),
		};
		this.#driver = screenSettingsSender({
			screen,
			prompt: {
				send: async (terminal, text) => {
					const sent = o.request('terminal.send', { terminal, text });
					sent.catch(() => {});
					await Promise.race([sent, sleep(SEND_REFUSAL_MS)]);
				},
			},
			reader: CLAUDE.screenSettings!,
			status: async (terminal) => parseTerminal(await o.request('terminal.get', { terminal }))?.status?.state ?? null,
			owner: () => o.request,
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
		this.#start.update({ paneId: this.#o.addr(), session, status, info });
	}

	/** Waits for a change under way, then says why nothing may be typed, or null when it may. */
	async free(): Promise<string | null> {
		await this.#change;
		return PANE_GATE.sendBlock(this.#o.request, this.#o.addr());
	}

	/** Runs one send with the terminal's gate held against a change. */
	send<T>(work: () => Promise<T>): Promise<T> {
		return PANE_GATE.send(this.#o.request, this.#o.addr(), work);
	}

	/**
	 * Changes the model or the effort, for this session only. `agreed`: the user was asked whether to switch, as
	 * Claude asks when the conversation has replies; without it Claude's question is answered no.
	 */
	async set(setting: SettingName, value: string, agreed: boolean): Promise<Outcome> {
		const no = (code: string, error: string): Outcome => ({ ok: false, code, error });
		if (setting === 'mode') return no('unsupported', 'The mode is changed in the terminal, with shift+tab.');
		const known = setting === 'model' ? CLAUDE.models?.some((m) => m.value === value) : CLAUDE.efforts.includes(value);
		if (!known) return no('unsupported', `Claude has no ${setting} called ${value}.`);
		let refusedAsk = false;
		const ask = async (): Promise<boolean> => {
			refusedAsk = !agreed;
			return agreed;
		};
		const addr = this.#o.addr();
		const run = setting === 'model' ? this.#driver.setModel(addr, value, 'session', ask) : this.#driver.setEffort(addr, value, 'session');
		const change = (this.#change = run.catch(() => {}));
		try {
			await run;
			return refusedAsk ? no('unavailable', 'Claude asks before it switches model in a conversation. Nothing was changed; pick the model again.') : { ok: true };
		} catch (e) {
			const said = e instanceof Error ? e.message : String(e);
			return no('unavailable', `${said.charAt(0).toUpperCase()}${said.slice(1)}`.replace(/\.?$/, '.'));
		} finally {
			if (this.#change === change) this.#change = null;
			this.#o.changed();
		}
	}

	close(): void {
		this.#offGate();
		this.#start.stop();
	}
}
