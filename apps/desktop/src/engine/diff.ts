/** Splits the output of `git diff` into files. */

import type { ChangedFile } from "../shared/api.ts";

export function parseDiff(diff: string): ChangedFile[] {
	return diff
		.split(/^(?=diff --git )/mu)
		.filter((section) => section.startsWith("diff --git "))
		.map(parseSection);
}

function parseSection(section: string): ChangedFile {
	const start = section.search(/^@@ /mu);
	const header = start === -1 ? section : section.slice(0, start);
	const patch = start === -1 ? "" : section.slice(start).trimEnd();
	const lines = patch.split("\n");
	return {
		path: pathOf(header),
		status: statusOf(header),
		// The hunks start after the "---" and "+++" lines, so a leading sign is always a change.
		additions: lines.filter((line) => line.startsWith("+")).length,
		deletions: lines.filter((line) => line.startsWith("-")).length,
		patch,
	};
}

function statusOf(header: string): ChangedFile["status"] {
	if (/^new file mode/mu.test(header)) return "added";
	if (/^deleted file mode/mu.test(header)) return "deleted";
	if (/^rename to /mu.test(header)) return "renamed";
	return "modified";
}

/** Git ends a path with a tab when it holds a space, and quotes one with special characters. */
function pathOf(header: string): string {
	const named =
		/^rename to (.+)$/mu.exec(header) ?? /^\+\+\+ "?b\/(.+)$/mu.exec(header) ?? /^--- "?a\/(.+)$/mu.exec(header);
	// A binary file or a mode change has only the first line, where both names are the same.
	const path = named?.[1] ?? /^diff --git "?a\/(.+?)"? "?b\/\1"?$/mu.exec(header)?.[1] ?? "";
	return path.replace(/["\t]+$/u, "");
}
