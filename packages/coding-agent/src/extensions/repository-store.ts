// What Saturn's extensions remember about a repository between sessions: one JSON file per topic and repository.

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { getAgentDir } from "../config.ts";
import type { ExtensionAPI } from "../core/extensions/types.ts";

/** Another shape of a file's data needs a higher number: files with a lower one count as empty. */
const VERSION = 1;

/** The git folder that a repository and all its worktrees share, or undefined outside a repository. */
export async function findRepository(pi: ExtensionAPI, cwd: string): Promise<string | undefined> {
	try {
		const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
		const { code, stdout } = await pi.exec("git", args, { cwd, timeout: 5000 });
		return code === 0 ? stdout.trim() || undefined : undefined;
	} catch {
		// Git is not installed.
		return undefined;
	}
}

/** One topic's data about one repository. */
export class RepositoryStore<T> {
	readonly path: string;
	private readonly empty: () => T;

	constructor(topic: string, repository: string, empty: () => T) {
		// The folder's name only helps a person who looks at the files.
		const folder = basename(repository) === ".git" ? basename(dirname(repository)) : basename(repository);
		const hash = createHash("sha256").update(repository.toLowerCase()).digest("hex").slice(0, 12);
		this.path = join(getAgentDir(), "repositories", `${folder}-${hash}`, `${topic}.json`);
		this.empty = empty;
	}

	/** The data as it is on disk. A missing, damaged or older file gives the empty data. */
	async read(): Promise<T> {
		try {
			const file = JSON.parse(await readFile(this.path, "utf8")) as { version: number; data: T } | null;
			return file?.version === VERSION ? file.data : this.empty();
		} catch {
			return this.empty();
		}
	}

	/** Changes the data under a lock, so sessions that work at the same time keep each other's changes. */
	async update(change: (data: T) => void): Promise<T> {
		await mkdir(dirname(this.path), { recursive: true });
		const release = await lockfile.lock(this.path, {
			realpath: false,
			retries: { retries: 10, minTimeout: 20, maxTimeout: 200 },
		});
		try {
			const data = await this.read();
			change(data);
			const draft = `${this.path}.${process.pid}.tmp`;
			await writeFile(draft, JSON.stringify({ version: VERSION, data }, null, "\t"), { mode: 0o600 });
			await rename(draft, this.path);
			return data;
		} finally {
			await release();
		}
	}
}
