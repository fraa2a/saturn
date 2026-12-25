// Remembers and restores the files of an AgentMesh worker's worktree, without touching its index, branch or commits.

import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isPathWithin } from "../../utils/paths.ts";

const run = promisify(execFile);

/** The files at one moment, and the commit they were on. Ignored files are not part of it. */
export interface Snapshot {
	tree: string;
	head: string;
}

/** The worktree this Saturn works in as an AgentMesh worker. Everywhere else files belong to the user. */
export function findWorkerWorktree(cwd: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	const worktree = env.AGENTMESH_WORKTREE;
	if (!worktree || env.AGENTMESH_ROLE !== "worker") return undefined;
	return isPathWithin(worktree, cwd) ? worktree : undefined;
}

/** Records the files as they are now. */
export async function takeSnapshot(worktree: string): Promise<Snapshot> {
	const head = await git(worktree, ["rev-parse", "HEAD"]);
	return { head, tree: await withIndex(worktree, (env) => writeTree(worktree, env)) };
}

/** Puts the files back. False when the worker committed since: a commit is work it meant to keep. */
export async function restoreSnapshot(worktree: string, snapshot: Snapshot): Promise<boolean> {
	if ((await git(worktree, ["rev-parse", "HEAD"])) !== snapshot.head) return false;
	await withIndex(worktree, async (env) => {
		const now = await writeTree(worktree, env);
		// From the files as they are to the snapshot: changed files are written, new ones deleted.
		await git(worktree, ["read-tree", "-m", "-u", now, snapshot.tree], env);
	});
	return true;
}

async function writeTree(worktree: string, env: NodeJS.ProcessEnv): Promise<string> {
	await git(worktree, ["add", "-A", "--", "."], env);
	return git(worktree, ["write-tree"], env);
}

/** Runs git commands on a copy of the worktree's index, so the real one stays as it is. */
async function withIndex<T>(worktree: string, work: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
	const folder = await mkdtemp(join(tmpdir(), "saturn-index-"));
	try {
		const index = join(folder, "index");
		const real = await git(worktree, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
		// The copy saves git from reading every file again. A repository without an index has nothing to copy.
		await copyFile(real, index).catch(() => {});
		return await work({ ...process.env, GIT_INDEX_FILE: index });
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

async function git(cwd: string, args: string[], env = process.env): Promise<string> {
	const { stdout } = await run("git", args, { cwd, env, windowsHide: true, maxBuffer: 1 << 26 });
	return stdout.trim();
}
