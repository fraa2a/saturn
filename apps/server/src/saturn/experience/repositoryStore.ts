import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";

const execFileAsync = promisify(execFile);

const VERSION = 1;

function defaultRepositoriesBaseDir(): string {
  return join(homedir(), ".saturn", "repositories");
}

/** Returns the shared git common directory for a repository and its worktrees, or undefined outside git. */
export async function findRepository(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd, timeout: 5_000, windowsHide: true },
    );
    const trimmed = stdout.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export interface RepositoryStoreOptions {
  readonly baseDir?: string;
}

/** Stores one topic's JSON data for one git repository with file locking and atomic replacement. */
export class RepositoryStore<T> {
  readonly path: string;
  private readonly empty: () => T;

  constructor(
    topic: string,
    repository: string,
    empty: () => T,
    options?: RepositoryStoreOptions,
  ) {
    const folder =
      basename(repository) === ".git" ? basename(dirname(repository)) : basename(repository);
    const hash = createHash("sha256").update(repository.toLowerCase()).digest("hex").slice(0, 12);
    const baseDir = options?.baseDir ?? defaultRepositoriesBaseDir();
    this.path = join(baseDir, `${folder}-${hash}`, `${topic}.json`);
    this.empty = empty;
  }

  async read(): Promise<T> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as {
        version: number;
        data: T;
      } | null;
      return parsed?.version === VERSION ? parsed.data : this.empty();
    } catch {
      return this.empty();
    }
  }

  async update(change: (data: T) => void): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true });
    const release = await lockfile.lock(this.path, {
      realpath: false,
      retries: { retries: 10, minTimeout: 20, maxTimeout: 200 },
    });
    try {
      const data = await this.read();
      change(data);
      const serialized = JSON.stringify({ version: VERSION, data }, null, "\t");
      const draft = `${this.path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(draft, serialized, { mode: 0o600 });
      try {
        await rename(draft, this.path);
      } catch {
        await writeFile(this.path, serialized, { mode: 0o600 });
        await rm(draft, { force: true }).catch(() => {});
      }
      return data;
    } finally {
      await release();
    }
  }
}
