// A terminal's screen with its styles. hc's `terminal.read` gives text alone; a watcher's stream begins with the
// screen as it is, drawn a line at a time with its SGR. So one is opened, its first paint taken, and closed. A
// watcher never types and never sets the size.
import type { Clock } from '@gjetr/protocol';
import type { HcClient } from '@gjetr/hc';

/** The paint is over when nothing more has come for this long. */
const QUIET_MS = 100;
const PAINT_MS = 3_000;

export async function styledScreen(hc: Pick<HcClient, 'attach'>, clock: Clock, terminal: string, size: { cols: number | null; rows: number | null } | undefined): Promise<string> {
	const stream = await hc.attach({ terminal, cols: size?.cols ?? 80, rows: size?.rows ?? 24, observe: true });
	const bytes: Uint8Array[] = [];
	try {
		await new Promise<void>((resolve, reject) => {
			let quiet = (): void => {};
			const over = clock.after(PAINT_MS, () => done(bytes.length ? undefined : new Error('hc did not draw the screen')));
			const done = (e?: Error): void => {
				quiet();
				over();
				if (e) reject(e);
				else resolve();
			};
			stream.listen({
				data(b) {
					bytes.push(b.slice());
					quiet();
					quiet = clock.after(QUIET_MS, () => done());
				},
				resize() {},
				close: (info) => done(bytes.length ? undefined : new Error(`the terminal's stream ended: ${info.reason}`)),
			});
		});
	} finally {
		stream.close();
	}
	return Buffer.concat(bytes).toString('utf8');
}
