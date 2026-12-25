// Shortens one tool result by what it holds and what printed it, and says what was removed.

import { stripAnsi } from "../../utils/ansi.ts";
import { findProgram, findScriptProgram, type Program } from "./command.ts";
import { compactJson } from "./json.ts";
import { isPage, readPage } from "./page.ts";
import { KEEP_LINE, PROGRAM_RULES, type ProgramRule } from "./rules.ts";
import { groupByFile } from "./search.ts";

/** Shorter output passes unchanged. */
const MIN_LENGTH = 2000;
/** A smaller saving is not worth the notice and the detour to the original. */
const MIN_SAVING = 500;
/** Equal lines in a row before they become one. */
const MIN_REPEATS = 3;
const SPINNER_LINE = /^[\u2800-\u28ff|/-]?\s*$/;

const MAX_SEARCH_LINE = 1000;
/** Commands that show a file, whose exact text the model may need for an edit. */
const SHOWS_FILE = /\b(cat|head|tail|less|more|bat|sed|type|gc|Get-Content)\b/i;
const DOWNLOADS_PAGE = new Set(["curl", "wget", "iwr", "Invoke-WebRequest", "irm", "Invoke-RestMethod"]);
/** A page served from here is likely the user's own, and its markup is what the model looks at. */
const LOCAL_HOST = /\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[::1\]|\.(local|test)\b/i;
/** The header of the progress table curl prints; the rows that follow are one character wider than its second line. */
const CURL_HEADER = /^\s*% Total[^\n]*\n([^\n]*Speed)\r?\n/;

const TABLES_NOTE =
	"JSON with arrays as tables, all data kept. An empty cell is a missing key, `a.b` is key b inside a.";
const INNER_JSON_NOTE = "`json(x)` is a text that holds the JSON x.";

export interface FilteredOutput {
	/** A document matters from its start, a command's lines from their end. */
	kind: "document" | "lines";
	text: string;
	/** What was removed, such as "download lines (12)"; empty when nothing the model could miss was. */
	removed: string[];
	/** Whether every line that may report a problem is still there. Models otherwise look for them in the original. */
	showsProblems?: boolean;
	/** How to read the text, when its form is not the usual one. */
	note?: string;
}

/** The shorter output of a command, or undefined when it passes unchanged. */
export function filterOutput(command: string, output: string): FilteredOutput | undefined {
	if (output.length < MIN_LENGTH) return undefined;
	const program = findProgram(command);
	const isDownload = program !== undefined && DOWNLOADS_PAGE.has(program.name);
	const source = isDownload ? removeCurlProgress(output) : output;
	const json = SHOWS_FILE.test(command) ? undefined : filterJson(source);
	if (json) return json;
	if (isDownload && !LOCAL_HOST.test(command)) return filterPage(source);
	return program && filterLines(program, output);
}

/** Takes curl's progress rows out of what it downloaded, which they interrupt at any point. */
function removeCurlProgress(output: string): string {
	const header = CURL_HEADER.exec(output);
	if (!header) return output;
	const row = `\\r[\\d .kMGTP:-]{${header[1]!.length + 1}}`;
	return output.slice(header[0].length).replace(new RegExp(`(?:${row})+(?:\\r?\\n)?`, "g"), "");
}

/** The shorter form of a document from an MCP server or a script, or undefined when it passes unchanged. */
export function filterDocument(source: string): FilteredOutput | undefined {
	return filterJson(source) ?? filterPage(source);
}

/** Search results grouped by file, or undefined when that saves little. */
export function filterSearch(output: string): string | undefined {
	const text = groupByFile(output.split("\n"))?.join("\n");
	return text !== undefined && isWorthIt(output, text) ? text : undefined;
}

/** The text with its reading note before it and what was left out after it. */
export function withNotices(filtered: FilteredOutput, path: string | undefined): string {
	const note = filtered.note ? `[${filtered.note}]\n\n` : "";
	if (filtered.removed.length === 0) return note + filtered.text;
	const problems = filtered.showsProblems ? " Every error and warning is shown." : "";
	return `${note}${filtered.text}\n\n[Left out: ${filtered.removed.join(", ")}.${problems} Full output: ${path}]`;
}

function isWorthIt(output: string, text: string): boolean {
	return output.length - text.length >= MIN_SAVING;
}

function filterJson(source: string): FilteredOutput | undefined {
	const start = findJsonStart(source);
	const json = start === undefined ? undefined : compactJson(source.slice(start));
	if (start === undefined || !json || !isWorthIt(source.slice(start), json.text)) return undefined;
	const before = source.slice(0, start);
	const notes: string[] = [];
	if (json.hasTables) notes.push(TABLES_NOTE);
	if (json.hasInnerJson) notes.push(INNER_JSON_NOTE);
	return { kind: "document", text: before + json.text, removed: [], note: notes.join(" ") };
}

/** Where a line begins an array or object. Other lines come first when a command such as `ls` ran before. */
function findJsonStart(source: string): number | undefined {
	return /^[ \t]*[[{]/m.exec(source)?.index;
}

function filterPage(source: string): FilteredOutput | undefined {
	const text = isPage(source) ? readPage(source) : undefined;
	return text !== undefined && isWorthIt(source, text)
		? { kind: "document", text, removed: ["the page's markup and scripts"] }
		: undefined;
}

function filterLines(program: Program, output: string): FilteredOutput | undefined {
	const rules = findRules(program, output);
	if (rules.length === 0) return undefined;
	const removed = new Map<string, number>();
	const count = (what: string, amount = 1) => removed.set(what, (removed.get(what) ?? 0) + amount);
	const lineRules = rules.flatMap((rule) => rule.lines);
	const isSearch = rules.some((rule) => rule.isSearch);
	const kept: string[] = [];
	for (const raw of output.split("\n")) {
		const line = stripAnsi(settleProgress(raw, count));
		const rule = KEEP_LINE.test(line) ? undefined : lineRules.find((candidate) => candidate.pattern.test(line));
		if (rule) {
			count(rule.what);
		} else if (isSearch && line.length > MAX_SEARCH_LINE) {
			count("ends of long lines");
			kept.push(`${line.slice(0, MAX_SEARCH_LINE)} [+${line.length - MAX_SEARCH_LINE} characters]`);
		} else {
			kept.push(line);
		}
	}
	const lines = (isSearch ? kept : foldRepeats(kept, count)).join("\n");
	const grouped = isSearch ? groupByFile(kept)?.join("\n") : undefined;
	const text = grouped !== undefined && grouped.length < lines.length ? grouped : lines;
	if (!isWorthIt(output, text)) return undefined;
	const counts = [...removed].map(([what, amount]) => `${what} (${amount})`);
	return { kind: "lines", text, removed: counts, showsProblems: !isSearch };
}

/** The rules of the command's program and, for a package script, of the program the script runs. */
function findRules(program: Program, output: string): ProgramRule[] {
	const rule = ruleFor(program);
	if (!rule) return [];
	const script = rule.programs.includes("npm") ? findScriptProgram(output) : undefined;
	const scriptRule = script && ruleFor(script);
	return scriptRule && scriptRule !== rule ? [rule, scriptRule] : [rule];
}

function ruleFor(program: Program): ProgramRule | undefined {
	return PROGRAM_RULES.find(
		(rule) =>
			rule.programs.includes(program.name) &&
			(!rule.subcommands || (program.subcommand !== undefined && rule.subcommands.test(program.subcommand))),
	);
}

/** Of the states a progress bar drew over each other on one line, keeps the last and any that reports a problem. */
function settleProgress(raw: string, count: (what: string, amount?: number) => void): string {
	const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
	if (!line.includes("\r")) return line;
	const states = line.split("\r").filter((state) => !SPINNER_LINE.test(stripAnsi(state)));
	const kept = states.filter((state, index) => index === states.length - 1 || KEEP_LINE.test(state));
	if (states.length > kept.length) count("progress updates", states.length - kept.length);
	return kept.join("\n");
}

function foldRepeats(lines: string[], count: (what: string, amount?: number) => void): string[] {
	const folded: string[] = [];
	for (let start = 0; start < lines.length; ) {
		let end = start + 1;
		while (end < lines.length && lines[end] === lines[start]) end++;
		const repeats = end - start;
		if (repeats >= MIN_REPEATS && lines[start]!.trim() !== "") {
			folded.push(`${lines[start]} [${repeats} times]`);
			count("repeated lines", repeats - 1);
		} else {
			folded.push(...lines.slice(start, end));
		}
		start = end;
	}
	return folded;
}
