// Options for the local app, parsed in the main process and handed to the renderer.
export interface LocalOptions {
	endpoint: string;
	socket: string;
	kind: 'local' | 'phone';
	name: string;
	sim: boolean;
	fakeAudio?: string;
	show: boolean;
	/** Dial this line right after connecting (tests). */
	autodial?: string;
	/** Electron accelerator for a global toggle key, e.g. Control+Alt+Space. */
	key?: string;
}
