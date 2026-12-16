// What the panel does, without herdr: it runs `gjetr-live` through an injected exec.
// Local mode must run for dial/hangup; when it does not, `gjetr-live local` is started as a kept hc
// terminal and the dial is tried again. That runs the configured client (Rust by default, or
// Electron); both serve the same control socket, so the mod works with either.

/** @typedef {{ code: number, stdout: string, stderr: string }} ExecResult */
/** @typedef {(command: string, args: string[], options?: { timeout?: number }) => Promise<ExecResult>} Exec */

export const BIN = "gjetr-live";
const NOT_RUNNING = /local mode is not running/;

/** The line id for a herdr terminal (`t7`, or `machine/t7`). */
export function lineForTerminal(terminal) {
  return terminal ? `hc:${terminal}` : null;
}

/** @param {Exec} exec */
export async function status(exec) {
  const r = await exec(BIN, ["status", "--json"], { timeout: 10_000 }).catch((e) => ({ code: 127, stdout: "", stderr: String(e?.message ?? e) }));
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { host: null, hostError: (r.stderr || r.stdout).trim() || "gjetr-live is not installed" };
  }
}

/** @param {Exec} exec */
async function startLocal(exec, wait) {
  await exec("hc", ["run", "--bg", "--keep", "--no-parent", "--no-notify", "--name", "gjetr-live-local", "--", BIN, "local"], { timeout: 15_000 });
  for (let i = 0; i < 20; i++) {
    await wait(500);
    const s = await status(exec);
    if (s.local && s.local.link === "up") return true;
  }
  return false;
}

/**
 * Runs one panel action. `wait(ms)` sleeps (cx.sleep in the mod).
 * @param {Exec} exec
 * @param {{ kind: "dial", line: string } | { kind: "hangup" }} action
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function perform(exec, action, wait) {
  const args = action.kind === "dial" ? ["dial", action.line] : ["hangup"];
  let r = await exec(BIN, args, { timeout: 20_000 }).catch((e) => ({ code: 127, stdout: "", stderr: String(e?.message ?? e) }));
  if (r.code !== 0 && NOT_RUNNING.test(r.stderr) && action.kind === "dial") {
    if (!(await startLocal(exec, wait))) return { ok: false, text: "Local mode did not start (see the terminal gjetr-live-local)" };
    r = await exec(BIN, args, { timeout: 20_000 });
  }
  const text = (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim();
  return { ok: r.code === 0, text };
}

/** One line for the panel's header. */
export function summary(s) {
  if (!s?.host) return `The host is not running${s?.hostError ? `: ${s.hostError}` : ""}`;
  const call = s.local?.call;
  if (call) return `On a call: ${call.lineId} (${call.phase}${call.muted ? ", muted" : ""})`;
  const unheard = (s.lines ?? []).reduce((n, l) => n + (l.unheard ?? 0), 0);
  return `${s.host.name}: ready${unheard ? `, ${unheard} ${unheard === 1 ? "answer waits" : "answers wait"}` : ""}`;
}
