// The ProcessTable port (design 10, 1.4) and its adapters: procfs (Linux), ps (macOS), fake.
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

export interface ProcInfo {
	pid: number;
	/** When the process started, ms since the epoch. With `pid` it names one process: pids are reused. */
	startedAt: number;
	/** The kernel's short name (`comm`), else the basename of argv[0]. */
	name: string;
	argv0: string;
	/** The whole command line. On macOS split at spaces, so an argument with a space in it is two. */
	argv: string[];
}

/** Port. Only the host user's own processes can be read; another user's answer `env` with null. */
export interface ProcessTable {
	list(): Promise<ProcInfo[]>;
	/** The environment the process started with, or null when it is gone or not ours to read. */
	env(pid: number): Promise<Record<string, string> | null>;
}

/** Linux: /proc. `root` is a directory laid out like /proc, for tests. */
export function procfs(root = '/proc'): ProcessTable {
	let boot: number | null = null;
	async function bootMs(): Promise<number> {
		if (boot != null) return boot;
		const stat = await readFile(join(root, 'stat'), 'utf8').catch(() => '');
		const m = /^btime (\d+)$/m.exec(stat);
		boot = m ? Number(m[1]) * 1000 : 0;
		return boot;
	}
	return {
		async list() {
			const b = await bootMs();
			const names = await readdir(root).catch(() => [] as string[]);
			const out: ProcInfo[] = [];
			await Promise.all(
				names.filter((n) => /^\d+$/.test(n)).map(async (n) => {
					const pid = Number(n);
					try {
						const [stat, cmdline] = await Promise.all([readFile(join(root, n, 'stat'), 'utf8'), readFile(join(root, n, 'cmdline'), 'utf8')]);
						// pid (comm) state ppid ...: comm may hold spaces and parens, so split after the last ')'.
						const close = stat.lastIndexOf(')');
						const name = stat.slice(stat.indexOf('(') + 1, close);
						const fields = stat.slice(close + 2).split(' ');
						const ticks = Number(fields[19]); // field 22, starttime, in clock ticks (USER_HZ, 100)
						const argv = cmdline ? cmdline.replace(/\0$/, '').split('\0') : [];
						out.push({ pid, startedAt: b + ticks * 10, name, argv0: argv[0] ?? '', argv });
					} catch {
						// gone, or a kernel thread
					}
				}),
			);
			return out.sort((x, y) => x.pid - y.pid);
		},
		async env(pid) {
			try {
				return parseEnviron(await readFile(join(root, String(pid), 'environ'), 'utf8'));
			} catch {
				return null;
			}
		},
	};
}

export function parseEnviron(text: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const kv of text.split('\0')) {
		const i = kv.indexOf('=');
		if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
	}
	return env;
}

export type RunPs = (args: string[]) => Promise<string>;

/** `lstart` is printed in the locale's date format: C, so that it parses. */
export const runPs: RunPs = (args) =>
	new Promise((ok, no) => execFile('ps', args, { env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 10_000 }, (e, out) => (e ? no(e) : ok(out))));

/**
 * macOS: `ps`. `ps eww` prints a process's command line followed by its environment, for the user's own
 * processes; the command line alone (`ps ww`) is cut off the front. Values holding spaces survive, except
 * one whose text after a space looks like another `NAME=`.
 */
export function psTable(run: RunPs = runPs): ProcessTable {
	return {
		async list() {
			const out: ProcInfo[] = [];
			for (const line of (await run(['-A', '-ww', '-o', 'pid=,lstart=,args='])).split('\n')) {
				// "  2708 Sun Dec  6 17:16:15 2026 /usr/lib/claude-code/claude --resume x"
				const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.*)$/.exec(line);
				if (!m) continue;
				const argv = m[3]!.trim().split(/\s+/);
				const startedAt = Date.parse(m[2]!.replace(/\s+/g, ' '));
				out.push({ pid: Number(m[1]), startedAt: Number.isNaN(startedAt) ? 0 : startedAt, name: basename(argv[0] ?? ''), argv0: argv[0] ?? '', argv });
			}
			return out;
		},
		async env(pid) {
			try {
				const [withEnv, bare] = await Promise.all([run(['eww', '-o', 'args=', '-p', String(pid)]), run(['ww', '-o', 'args=', '-p', String(pid)])]);
				return parsePsEnv(withEnv.trim(), bare.trim());
			} catch {
				return null;
			}
		},
	};
}

/** The environment in `ps eww` output, given the same process's `ps ww` output (its command line). */
export function parsePsEnv(withEnv: string, args: string): Record<string, string> | null {
	if (!withEnv) return null;
	const rest = args && withEnv.startsWith(args) ? withEnv.slice(args.length) : withEnv;
	const env: Record<string, string> = {};
	let last: string | null = null;
	for (const tok of rest.trim().split(' ')) {
		const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(tok);
		if (m) {
			last = m[1]!;
			env[last] = m[2]!;
		} else if (last) env[last] += ` ${tok}`;
	}
	return env;
}

export interface FakeProc extends Partial<ProcInfo> {
	pid: number;
	name: string;
	/** null: not ours to read. */
	env?: Record<string, string> | null;
}

/** A process table for tests. `procs` may be changed between calls. */
export function fakeProcesses(procs: FakeProc[] = []): ProcessTable & { procs: FakeProc[]; lists: number } {
	const t = {
		procs,
		lists: 0,
		async list() {
			t.lists++;
			return t.procs.map((p) => ({ pid: p.pid, startedAt: p.startedAt ?? 1, name: p.name, argv0: p.argv0 ?? p.argv?.[0] ?? p.name, argv: p.argv ?? [p.argv0 ?? p.name] }));
		},
		async env(pid: number) {
			const p = t.procs.find((x) => x.pid === pid);
			return p?.env === undefined ? null : p.env;
		},
	};
	return t;
}

/** The adapter for this platform, or null where there is none (sessions outside the default homes then have no account). */
export function platformProcessTable(platform: NodeJS.Platform = process.platform): ProcessTable | null {
	if (platform === 'linux') return procfs();
	if (platform === 'darwin') return psTable();
	return null;
}
