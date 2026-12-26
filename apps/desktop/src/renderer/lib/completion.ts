/** What the composer offers after `/`, `$` and `@`, and how a choice changes the text. */

import type { SlashCommand } from "../state/conversation.ts";

export interface Suggestion {
	id: string;
	label: string;
	detail?: string;
	/** What replaces the typed token. */
	insert: string;
}

/** The token under the caret, when it can be completed. */
export interface Token {
	kind: "command" | "skill" | "file";
	query: string;
	start: number;
	end: number;
}

const MAX_SUGGESTIONS = 50;

export function findToken(text: string, caret: number): Token | undefined {
	const match = /(?:^|\s)([/$@])([^\s]*)$/u.exec(text.slice(0, caret));
	if (!match) return undefined;
	const [, sign, query] = match as unknown as [string, string, string];
	const start = caret - query.length - 1;
	// A slash is a command only as the first character: elsewhere it begins a path.
	if (sign === "/" && start > 0) return undefined;
	const kind = sign === "/" ? "command" : sign === "$" ? "skill" : "file";
	return { kind, query, start, end: caret };
}

export function suggest(token: Token, commands: SlashCommand[], files: string[]): Suggestion[] {
	if (token.kind === "file") {
		return rank(files, token.query, (file) => file).map((file) => ({
			id: file,
			label: file.slice(file.lastIndexOf("/") + 1),
			detail: file.slice(0, Math.max(0, file.lastIndexOf("/"))),
			insert: `@${file} `,
		}));
	}
	const isSkill = token.kind === "skill";
	const known = commands.filter(({ source }) => (source === "skill") === isSkill);
	return rank(known, token.query, ({ name }) => name).map(({ name, description }) => {
		const label = `${isSkill ? "$" : "/"}${name}`;
		return { id: label, label, detail: description, insert: `${label} ` };
	});
}

export function applySuggestion(text: string, token: Token, { insert }: Suggestion): { text: string; caret: number } {
	return {
		text: text.slice(0, token.start) + insert + text.slice(token.end).trimStart(),
		caret: token.start + insert.length,
	};
}

/** Best first: a name that starts with the query, then one that holds it, then its letters in order. */
export function rank<T>(items: T[], query: string, nameOf: (item: T) => string): T[] {
	const wanted = query.toLowerCase();
	if (!wanted) return items.slice(0, MAX_SUGGESTIONS);
	return items
		.map((item) => ({ item, score: scoreMatch(nameOf(item).toLowerCase(), wanted) }))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, MAX_SUGGESTIONS)
		.map(({ item }) => item);
}

function scoreMatch(name: string, query: string): number {
	const short = name.slice(name.lastIndexOf("/") + 1);
	const length = name.length / 1000;
	if (short.startsWith(query)) return 4 - length;
	if (short.includes(query)) return 3 - length;
	if (name.includes(query)) return 2 - length;
	let position = 0;
	for (const letter of query) {
		position = name.indexOf(letter, position) + 1;
		if (position === 0) return 0;
	}
	return Math.max(0.01, 1 - length);
}
