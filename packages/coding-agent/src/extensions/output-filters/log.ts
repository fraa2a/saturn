// Shortens a log file that is read whole: routine lines that differ only in their numbers become a count.

import { KEEP_LINE } from "./rules.ts";

const LOG_FILE = /\.log(\.\d+)?$/i;
/** How often a kind of line must appear before it is routine. */
const MIN_ROUTINE = 10;
/** Lines of each routine kind that stay, as examples. */
const EXAMPLES = 3;
/** A shorter gap is shown, since its marker is as long as the lines. */
const MIN_GAP = 3;
/** HTTP status codes that report a failure without a word for it. */
const FAILED_STATUS = /(^|[\s=:"])[45]\d\d($|[\s,;"])/;
const IDS = /\b(?=[0-9a-f-]*\d)[0-9a-f][0-9a-f-]{7,}\b/gi;

export interface ShortLog {
	text: string;
	leftOut: number;
}

export function isLogFile(path: string): boolean {
	return LOG_FILE.test(path);
}

/** The log with its routine lines counted in place. Rare lines and those that may report a problem all stay. */
export function shortenLog(source: string): ShortLog | undefined {
	const lines = source.split("\n");
	const kinds = lines.map(findKind);
	const totals = new Map<string, number>();
	for (const kind of kinds) if (kind !== undefined) totals.set(kind, (totals.get(kind) ?? 0) + 1);

	const seen = new Map<string, number>();
	const isRoutine = kinds.map((kind) => {
		if (kind === undefined || totals.get(kind)! < MIN_ROUTINE) return false;
		const count = (seen.get(kind) ?? 0) + 1;
		seen.set(kind, count);
		return count > EXAMPLES;
	});

	const shown: string[] = [];
	let leftOut = 0;
	for (let start = 0; start < lines.length; ) {
		let end = start;
		while (end < lines.length && isRoutine[end]) end++;
		if (end - start >= MIN_GAP) {
			shown.push(`[lines ${start + 1}-${end}: routine]`);
			leftOut += end - start;
		} else {
			end = Math.max(end, start + 1);
			shown.push(...lines.slice(start, end));
		}
		start = end;
	}
	return leftOut > 0 ? { text: shown.join("\n"), leftOut } : undefined;
}

/** A line without its values. Numbers keep their length, so an unusually large one makes the line rare. */
function findKind(line: string): string | undefined {
	// Indented lines belong to the one before, such as a stack trace.
	if (/^\s|^$/.test(line) || KEEP_LINE.test(line) || FAILED_STATUS.test(line)) return undefined;
	return line.replace(IDS, (id) => (/^[\d-]+$/.test(id) ? id : "x")).replace(/\d/g, "0");
}
