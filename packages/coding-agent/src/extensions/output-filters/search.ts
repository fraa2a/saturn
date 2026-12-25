// Groups search results under their file, as `rg --heading` prints them. The idea is Headroom's search_heading.

const ROW = /^((?:[A-Za-z]:[\\/])?[^:]+):(\d+):/;
const TIMESTAMP = /^\W?(\d{4}[-/]\d\d|\d\d[-/]\d\d[-/]|[A-Z][a-z]{2} +\d+ )/;

/**
 * Rewrites `path:line:text` rows, and `path-line-text` context rows, as the path once and then `line:text`.
 * Undefined when a line is neither, since a row could then be read under the wrong file.
 */
export function groupByFile(lines: string[]): string[] | undefined {
	const paths = new Set<string>();
	for (const line of lines) {
		const path = ROW.exec(line)?.[1];
		if (path === undefined) continue;
		if (!/[./\\]/.test(path) || /^\d+$/.test(path) || TIMESTAMP.test(path)) return undefined;
		paths.add(path);
	}
	if (paths.size === 0) return undefined;

	const grouped: string[] = [];
	let current: string | undefined;
	for (const line of lines) {
		if (line === "" || line === "--") {
			grouped.push(line);
			continue;
		}
		const path = ROW.exec(line)?.[1] ?? findContextPath(line, paths, current);
		if (path === undefined) return undefined;
		if (path !== current) grouped.push(path);
		current = path;
		grouped.push(line.slice(path.length + 1));
	}
	return grouped;
}

function findContextPath(line: string, paths: Set<string>, current: string | undefined): string | undefined {
	const isUnder = (path: string) => line.startsWith(`${path}-`) && /^\d+-/.test(line.slice(path.length + 1));
	if (current !== undefined && isUnder(current)) return current;
	return [...paths].find(isUnder);
}
