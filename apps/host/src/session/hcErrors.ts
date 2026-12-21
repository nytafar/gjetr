// Which of hc's errors prove that what was asked for did not happen. Any other may come after it did,
// `unavailable` too: the line to another machine fell during the call, or hc could not save what it had just
// done. Words hc changes one day read as not sure.

const fields = (e: unknown): { kind: string; hint: string; message: string } => {
	const { kind, hint } = (e ?? {}) as { kind?: unknown; hint?: unknown };
	return { kind: typeof kind === 'string' ? kind : '', hint: typeof hint === 'string' ? hint : '', message: e instanceof Error ? e.message : String(e) };
};

/** Nobody was asked: a machine never reached (hc remote.rs `line`), or our own client with no connection to ask on. */
const NEVER_ASKED = /^(\S+ is unreachable: |still connecting to |\S+ needs a login typed by a person$|herdr-core is not connected$)/;

const BEFORE_TYPING = new Set(['status_mismatch', 'blocked', 'finished', 'not_found', 'invalid_params', 'machine_unknown', 'needs_update', 'unknown_method']);
/** Of `terminal.send`: hc says these before it types (input.rs). */
export function nothingTyped(e: unknown): boolean {
	const { kind, hint, message } = fields(e);
	return BEFORE_TYPING.has(kind) || hint.startsWith('nothing was typed') || NEVER_ASKED.test(message);
}

const BEFORE_STARTING = new Set(['invalid_params', 'invalid_template', 'config', 'name_taken', 'not_found', 'machine_unknown', 'needs_update', 'unknown_method']);
/** Of `terminal.run`: hc's own list (remote/run.rs `not_started`). */
export function nothingStarted(e: unknown): boolean {
	const { kind, message } = fields(e);
	if (kind === 'spawn_failed') return message !== 'the holder did not answer';
	return BEFORE_STARTING.has(kind) || NEVER_ASKED.test(message) || (kind === 'unavailable' && /^(the core is stopping$|no holder:|this core has used every terminal id$)/.test(message));
}
