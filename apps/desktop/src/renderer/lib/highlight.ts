/** Code colours. Languages load when first seen. */

import {
	type BundledLanguage,
	bundledLanguages,
	createHighlighter,
	type Highlighter,
	type ThemeRegistration,
} from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

export type HighlightedLine = { offset: number; color?: string; content: string }[];

/** Longer code stays plain: colouring it would hold up the interface. */
const MAX_LENGTH = 60_000;

const THEME: ThemeRegistration = {
	name: "saturn",
	type: "dark",
	fg: "#d6d6d6",
	bg: "#00000000",
	settings: [
		{ settings: { foreground: "#d6d6d6" } },
		{ scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#808080" } },
		{ scope: ["keyword", "storage", "keyword.operator.new"], settings: { foreground: "#9fd0ee" } },
		{ scope: ["entity.name.function", "support.function"], settings: { foreground: "#ecd08a" } },
		{ scope: ["string", "markup.inline.raw"], settings: { foreground: "#9fd9b4" } },
		{ scope: ["constant", "support.constant"], settings: { foreground: "#f0ab7c" } },
		{
			scope: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
			settings: { foreground: "#cda9f3" },
		},
		{
			scope: ["entity.name.tag", "entity.other.attribute-name", "variable.other.property"],
			settings: { foreground: "#c4d6e4" },
		},
		{ scope: ["punctuation", "keyword.operator"], settings: { foreground: "#a3a3a3" } },
	],
};

let highlighter: Promise<Highlighter> | undefined;

/** The coloured lines, or undefined for code without a known language. */
export async function highlight(code: string, language = ""): Promise<HighlightedLine[] | undefined> {
	const name = language.toLowerCase();
	if (!(name in bundledLanguages) || code.length > MAX_LENGTH) return undefined;
	highlighter ??= createHighlighter({ themes: [THEME], langs: [], engine: createJavaScriptRegexEngine() });
	const ready = await highlighter;
	await ready.loadLanguage(name as BundledLanguage);
	return ready.codeToTokensBase(code, { lang: name as BundledLanguage, theme: THEME });
}
