// oxlint-disable effecttsgo/node-builtin-import -- plain async code that runs outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import lockfile from "proper-lockfile";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const VERSION = 1;

function defaultRepositoriesBaseDir(): string {
  return NodePath.join(NodeOS.homedir(), ".saturn", "repositories");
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

  constructor(topic: string, repository: string, empty: () => T, options?: RepositoryStoreOptions) {
    const folder =
      NodePath.basename(repository) === ".git"
        ? NodePath.basename(NodePath.dirname(repository))
        : NodePath.basename(repository);
    const hash = NodeCrypto.createHash("sha256")
      .update(repository.toLowerCase())
      .digest("hex")
      .slice(0, 12);
    const baseDir = options?.baseDir ?? defaultRepositoriesBaseDir();
    this.path = NodePath.join(baseDir, `${folder}-${hash}`, `${topic}.json`);
    this.empty = empty;
  }

  async read(): Promise<T> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(this.path, "utf8")) as {
        version: number;
        data: T;
      } | null;
      return parsed?.version === VERSION ? parsed.data : this.empty();
    } catch {
      return this.empty();
    }
  }

  async update(change: (data: T) => void): Promise<T> {
    await NodeFSP.mkdir(NodePath.dirname(this.path), { recursive: true });
    const release = await lockfile.lock(this.path, {
      realpath: false,
      retries: { retries: 10, minTimeout: 20, maxTimeout: 200 },
    });
    try {
      const data = await this.read();
      change(data);
      const serialized = JSON.stringify({ version: VERSION, data }, null, "\t");
      // oxlint-disable-next-line effecttsgo/global-date -- plain async code that runs outside the Effect runtime.
      const draft = `${this.path}.${process.pid}.${Date.now()}.tmp`;
      await NodeFSP.writeFile(draft, serialized, { mode: 0o600 });
      try {
        await NodeFSP.rename(draft, this.path);
      } catch {
        await NodeFSP.writeFile(this.path, serialized, { mode: 0o600 });
        await NodeFSP.rm(draft, { force: true }).catch(() => {});
      }
      return data;
    } finally {
      await release();
    }
  }
}
