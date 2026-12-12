// Commands that talk to a running host or to the local-mode app (filled in by H8 and H11).
export async function runClientCommand(cmd: string, _args: string[]): Promise<number> {
	console.error(`${cmd}: not available yet`);
	return 2;
}
