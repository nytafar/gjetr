// CoS's hc guard (04 §6), run as `gjetr-live __hc-guard <real hc> <settings> <cli json> -- <hc args>` by the
// small wrapper cosHcWrapper() writes first on the PATH of the host's own App Server. It is the host's own code,
// so it runs the same from source and from the standalone executable, which has no interpreter to hand a script.
// What it refuses, and why it is a guard against mistakes and not isolation: settings.ts, cosHcWrapper().
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

export interface HcGuardOptions {
	realHc: string;
	settingsPath: string;
	/** How to ask this host `pending <addr> --json`; null: hc's own status only. */
	cli: readonly string[] | null;
}

/** Absent: off (the default). A clear false: off. Anything else, unreadable included: on. */
function requireTap(settingsPath: string): boolean {
	if (!existsSync(settingsPath)) return false;
	try {
		return (JSON.parse(readFileSync(settingsPath, 'utf8')) as { requireTap?: unknown } | null)?.requireTap !== false;
	} catch {
		return true;
	}
}

// The options of keys, send and interrupt that take a value (hc 0.1: send --if/--timeout, interrupt --timeout).
const VALUED: Record<string, string[]> = { keys: [], send: ['--if', '--timeout'], interrupt: ['--timeout'] };

/** The exit code: the real hc's when it passes, 3 when refused. */
export function hcGuard(args: string[], o: HcGuardOptions): number {
	const pass = () => spawnSync(o.realHc, args, { stdio: 'inherit' }).status ?? 1;
	if (!requireTap(o.settingsPath)) return pass();
	const refuse = (why: string) => {
		process.stderr.write(`hc: ${why} Require tap for approval is on, so the user must answer in the app or the notification.\n`);
		return 3;
	};
	// hc's global flags (--json, -V, --version, --licenses, -h) take no values.
	let i = 0;
	while (i < args.length && args[i]!.startsWith('-')) i++;
	const sub = args[i];
	const rest = args.slice(i + 1);
	if (sub && ['connect', 'exec', 'run', 'attach'].includes(sub)) return refuse(`hc ${sub} is closed to the CoS.`);
	if (sub && Object.hasOwn(VALUED, sub)) {
		let target: string | undefined;
		for (let j = 0; j < rest.length; j++) {
			const a = rest[j]!;
			if (a === '--') {
				target = rest[j + 1];
				break;
			}
			if (a.startsWith('--')) {
				if (!a.includes('=') && VALUED[sub]!.includes(a)) j++;
				continue;
			}
			if (a.startsWith('-') && a.length > 1) continue;
			target = a;
			break;
		}
		if (!target) return refuse(`hc ${sub} without a terminal cannot be checked.`);
		const g = spawnSync(o.realHc, ['get', '--json', target], { encoding: 'utf8' });
		let term: { address?: string; status?: { state?: string } } | null = null;
		try {
			term = g.status === 0 ? JSON.parse(g.stdout) : null;
		} catch {
			// not JSON: cannot be checked
		}
		if (!term) return refuse(`${target} cannot be checked (hc get failed).`);
		if (term.status?.state === 'blocked') return refuse(`${target} is waiting on an answer.`);
		if (o.cli) {
			const p = spawnSync(o.cli[0]!, [...o.cli.slice(1), 'pending', String(term.address || target), '--json'], { encoding: 'utf8', timeout: 20_000 });
			let waiting: Array<{ request?: { id?: unknown } }> | null = null;
			try {
				waiting = p.status === 0 ? JSON.parse(p.stdout) : null;
			} catch {
				// not JSON: cannot be checked
			}
			if (!Array.isArray(waiting)) return refuse(`${target} cannot be checked with the host.`);
			if (waiting.length) return refuse(`${target} is waiting on an answer (${String(waiting[0]!.request?.id)}); use gjetr-live answer.`);
		}
	}
	return pass();
}

/** `__hc-guard <real hc> <settings> <cli json> -- <hc args>`: the exit code, 2 for a malformed call. */
export function hcGuardMain(argv: string[]): number {
	const [realHc, settingsPath, cliJson, sep, ...args] = argv;
	if (!realHc || !settingsPath || cliJson === undefined || sep !== '--') {
		process.stderr.write('gjetr-live __hc-guard <real hc> <settings> <cli json> -- <hc args>\n');
		return 2;
	}
	return hcGuard(args, { realHc, settingsPath, cli: JSON.parse(cliJson) as string[] | null });
}
