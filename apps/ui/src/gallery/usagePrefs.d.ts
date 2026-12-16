// The types of usagePrefs.js, for the shell's tests, which hold the app's prefs to its keys and values. The
// gallery itself is plain JS.
export interface UsagePref {
	id: string;
	group: 'what' | 'look';
	title: string;
	sub: string;
	options: Array<[value: string, title: string]>;
	def: string;
}
type Pick = (name: string, fallback: string) => string;
export const USAGE_GROUPS: Array<[id: string, title: string, foot: string]>;
export const USAGE_PREFS: UsagePref[];
export function usagePref(id: string): UsagePref | undefined;
export function usageChoice(pick: Pick, id: string): string;
export function usagePrefs(pick: Pick): Record<string, string>;
