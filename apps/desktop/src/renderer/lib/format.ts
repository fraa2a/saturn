/** Times, sizes and paths as the interface writes them. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "5m", "19h", "3d", then the date. */
export function formatAge(time: number, now: number): string {
	const age = now - time;
	if (age < MINUTE) return "now";
	if (age < HOUR) return `${Math.floor(age / MINUTE)}m`;
	if (age < DAY) return `${Math.floor(age / HOUR)}h`;
	if (age < 30 * DAY) return `${Math.floor(age / DAY)}d`;
	return new Date(time).toLocaleDateString("en", { month: "short", day: "numeric" });
}

export function formatDuration(milliseconds: number): string {
	const seconds = Math.max(1, Math.round(milliseconds / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatTokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 999_500) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
	return `${(count / 1_000_000).toFixed(1)}M`;
}

export function formatCost(dollars: number): string {
	return `$${dollars.toFixed(dollars < 1 ? 3 : 2)}`;
}

export function folderName(path: string): string {
	return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path;
}

/** Relative to the project when inside it, with forward slashes. */
export function shortPath(path: string, cwd: string): string {
	const file = path.replaceAll("\\", "/");
	const folder = `${cwd.replaceAll("\\", "/").replace(/\/$/u, "")}/`;
	return file.toLowerCase().startsWith(folder.toLowerCase()) ? file.slice(folder.length) : file;
}
