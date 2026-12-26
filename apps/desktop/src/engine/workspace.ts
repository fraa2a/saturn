/** The folder a conversation works in: its files, its uncommitted changes and whether its settings are trusted. */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import {
	getAgentDir,
	hasTrustRequiringProjectResources,
	ProjectTrustStore,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { ChangedFile, TrustState, WorkspaceChanges } from "../shared/api.ts";
import { parseDiff } from "./diff.ts";

const run = promisify(execFile);
const MAX_GIT_OUTPUT = 32 * 1024 * 1024;
const MAX_UNTRACKED_SIZE = 200_000;
const IMAGE_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
};

export function getTrust(cwd: string): TrustState {
	if (!hasTrustRequiringProjectResources(cwd)) return "not_needed";
	const saved = new ProjectTrustStore(getAgentDir()).get(cwd);
	if (saved !== null) return saved ? "trusted" : "untrusted";
	const fallback = SettingsManager.create(cwd).getDefaultProjectTrust();
	if (fallback === "ask") return "undecided";
	return fallback === "always" ? "trusted" : "untrusted";
}

export function setTrust(cwd: string, trusted: boolean): void {
	new ProjectTrustStore(getAgentDir()).set(cwd, trusted);
}

/** Files git knows or would add. Outside a repository there is no list to complete from. */
export async function listFiles(cwd: string): Promise<string[]> {
	try {
		const output = await git(cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
		return [...new Set(output.split("\0"))].filter(Boolean);
	} catch {
		return [];
	}
}

export async function readImage(path: string): Promise<{ mimeType: string; data: string } | undefined> {
	const mimeType = IMAGE_TYPES[extname(path).toLowerCase()];
	return mimeType ? { mimeType, data: await readFile(path, "base64") } : undefined;
}

/** Whatever the user's Git settings, names come unescaped and after "a/" and "b/". */
const PLAIN_NAMES = ["core.quotePath", "diff.noprefix", "diff.mnemonicPrefix"].flatMap((name) => [
	"-c",
	`${name}=false`,
]);

export async function readChanges(cwd: string): Promise<WorkspaceChanges> {
	let root: string;
	try {
		root = (await git(cwd, "rev-parse", "--show-toplevel")).trim();
	} catch {
		return { kind: "not_a_repository" };
	}
	const [branch, base, untracked] = await Promise.all([
		git(root, "branch", "--show-current"),
		// A repository without commits has no HEAD to compare with: everything in it is new.
		git(root, "rev-parse", "--verify", "--quiet", "HEAD").then(
			() => "HEAD",
			() => "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
		),
		git(root, "ls-files", "-z", "--others", "--exclude-standard"),
	]);
	const tracked = parseDiff(
		await git(root, ...PLAIN_NAMES, "diff", "--no-color", "--no-ext-diff", "--find-renames", base),
	);
	const added = await Promise.all(
		untracked
			.split("\0")
			.filter(Boolean)
			.map((path) => describeUntracked(root, path)),
	);
	return { kind: "changes", root, branch: branch.trim() || "detached", files: [...tracked, ...added] };
}

async function describeUntracked(root: string, path: string): Promise<ChangedFile> {
	const content = await readFile(join(root, path)).catch(() => Buffer.alloc(0));
	const isText = content.length <= MAX_UNTRACKED_SIZE && !content.includes(0);
	const lines = isText && content.length > 0 ? content.toString("utf8").replace(/\n$/u, "").split("\n") : [];
	const patch = lines.length > 0 ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}` : "";
	return { path, status: "untracked", additions: lines.length, deletions: 0, patch };
}

async function git(cwd: string, ...args: string[]): Promise<string> {
	const { stdout } = await run("git", ["-c", "core.quotepath=off", ...args], {
		cwd,
		maxBuffer: MAX_GIT_OUTPUT,
		windowsHide: true,
	});
	return stdout;
}
