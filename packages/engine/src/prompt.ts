// Prompt templates (prompts/*.md): `{{name}}` is replaced by vars.name, and `{{Name}}` by the same value
// with its first letter capitalised, for the start of a sentence. Unknown names are left as written.

/** What every prompt may use besides its own vars: who the user is and the language to speak. */
export interface PromptVars {
	/** The user's name, or "the user". */
	user: string;
	/** The spoken language as an English name ("English", "Norwegian Bokmål"). */
	language: string;
}

export const DEFAULT_LANGUAGE = 'en';
export const DEFAULT_PROMPT_VARS: PromptVars = { user: 'the user', language: 'English' };

export function renderPrompt(template: string, vars: Readonly<Record<string, string>> | PromptVars): string {
	const all: Readonly<Record<string, string | undefined>> = vars as Readonly<Record<string, string>>;
	return template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => {
		const exact = all[name];
		if (exact !== undefined) return exact;
		const lower = name.charAt(0).toLowerCase() + name.slice(1);
		const value = lower !== name ? all[lower] : undefined;
		return value !== undefined ? value.charAt(0).toUpperCase() + value.slice(1) : whole;
	});
}

/** A BCP-47 code as an English language name ("nb" → "Norwegian Bokmål"); the code itself if unknown. */
export function languageName(code: string): string {
	try {
		return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' }).of(code) ?? code;
	} catch {
		return code;
	}
}

/** The prompt vars for a user name (absent: "the user") and a language code. */
export function promptVars(user: { name?: string | undefined } | undefined, language: string): PromptVars {
	const name = user?.name?.trim();
	return { user: name || DEFAULT_PROMPT_VARS.user, language: languageName(language) };
}
