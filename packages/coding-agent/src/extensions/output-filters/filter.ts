// Removes the noise from one command's output and says what was removed.

import { stripAnsi } from "../../utils/ansi.ts";
import { findProgram, findScriptProgram, type Program } from "./command.ts";
import { KEEP_LINE, PROGRAM_RULES, type ProgramRule } from "./rules.ts";

/** Shorter output passes unchanged. */
const MIN_LENGTH = 2000;
/** A smaller saving is not worth the notice and the detour to the original. */
const MIN_SAVING = 500;
/** Equal lines in a row before they become one. */
const MIN_REPEATS = 3;
const SPINNER_LINE = /^[\u2800-\u28ff|/-]?\s*$/;

export interface FilteredOutput {
	text: string;
	/** What was removed, such as "download lines (12)"; empty when only colours were. */
	removed: string[];
}

/** The shorter output of a command, or undefined when it passes unchanged. */
export function filterOutput(command: string, output: string): FilteredOutput | undefined {
	if (output.length < MIN_LENGTH) return undefined;
	const rules = findRules(command, output);
	if (rules.length === 0) return undefined;

	const removed = new Map<string, number>();
	const count = (what: string, amount = 1) => removed.set(what, (removed.get(what) ?? 0) + amount);
	const lineRules = rules.flatMap((rule) => rule.lines);
	const maxLength = Math.min(...rules.map((rule) => rule.maxLineLength ?? Number.POSITIVE_INFINITY));
	const lines: string[] = [];
	for (const raw of output.split("\n")) {
		const line = stripAnsi(settleProgress(raw, count));
		const rule = KEEP_LINE.test(line) ? undefined : lineRules.find((candidate) => candidate.pattern.test(line));
		if (rule) {
			count(rule.what);
		} else if (line.length > maxLength) {
			count("ends of long lines");
			lines.push(`${line.slice(0, maxLength)} [+${line.length - maxLength} characters]`);
		} else {
			lines.push(line);
		}
	}
	const text = foldRepeats(lines, count).join("\n");
	if (output.length - text.length < MIN_SAVING) return undefined;
	return { text, removed: [...removed].map(([what, amount]) => `${what} (${amount})`) };
}

/** The rules of the command's program and, for a package script, of the program the script runs. */
function findRules(command: string, output: string): ProgramRule[] {
	const program = findProgram(command);
	if (!program) return [];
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
