// Decides from earlier sessions which tools a repository never uses.

/** A tool is left out once this many prompts, over at least MIN_SESSIONS sessions, went by without it... */
const UNUSED_PROMPTS = 10;
const MIN_SESSIONS = 2;
/** ...or this many sessions of any length. */
const UNUSED_SESSIONS = 5;

/** Prompts and sessions since a tool was last used. */
export interface Unused {
	prompts: number;
	sessions: number;
}

export interface UsageFile {
	tools: Record<string, Unused>;
	/** Tools the user brought back. They stay loaded. */
	kept: string[];
	/** Tools the user was told about. */
	announced: string[];
}

/** A file without any usage. */
export function emptyUsage(): UsageFile {
	return { tools: {}, kept: [], announced: [] };
}

/** Whether the tool went unused for long enough to leave it out. */
export function isUnused(file: UsageFile, name: string): boolean {
	const unused = file.tools[name];
	if (!unused || file.kept.includes(name)) return false;
	return (unused.prompts >= UNUSED_PROMPTS && unused.sessions >= MIN_SESSIONS) || unused.sessions >= UNUSED_SESSIONS;
}

/** Counts one prompt of a session for the tools it had loaded. */
export function countPrompt(file: UsageFile, loaded: string[], usedInSession: Set<string>, isFirst: boolean): void {
	for (const name of loaded) {
		if (usedInSession.has(name)) {
			file.tools[name] = { prompts: 0, sessions: 0 };
			continue;
		}
		const unused = file.tools[name] ?? { prompts: 0, sessions: 0 };
		file.tools[name] = { prompts: unused.prompts + 1, sessions: unused.sessions + (isFirst ? 1 : 0) };
	}
}
