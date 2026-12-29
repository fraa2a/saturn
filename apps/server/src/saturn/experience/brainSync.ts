// oxlint-disable effecttsgo/node-builtin-import -- plain async helpers around the optional agentmesh CLI, outside any Effect context.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import {
  brainFactTitle,
  CONFIRMATIONS,
  describeFact,
  isUnsavedFact,
  type Fact,
  type FactFile,
} from "./facts.ts";
import type { RepositoryStore } from "./repositoryStore.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const BRAIN_CONTEXT_TIMEOUT_MS = 2_500;
const BRAIN_MUTATION_TIMEOUT_MS = 8_000;
const BRAIN_CONTEXT_TTL_MS = 60_000;
const BRAIN_CONTEXT_MAX_CHARS = 2_400;

interface CachedBrainContext {
  readonly expiresAt: number;
  readonly summary: string | undefined;
}

const brainContextCache = new Map<string, CachedBrainContext>();

async function runAgentMeshCli(
  args: ReadonlyArray<string>,
  cwd: string,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly stdout: string }> {
  try {
    const { stdout } = await execFileAsync("agentmesh", [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

let agentMeshInstalled: Promise<boolean> | undefined;

/** Asked once per server process. */
export function isAgentMeshInstalled(cwd: string): Promise<boolean> {
  agentMeshInstalled ??= runAgentMeshCli(["--version"], cwd, BRAIN_MUTATION_TIMEOUT_MS).then(
    (result) => result.ok,
  );
  return agentMeshInstalled;
}

export async function syncConfirmedFactsToBrain(
  store: RepositoryStore<FactFile>,
  file: FactFile,
  cwd: string,
): Promise<void> {
  const saved: Array<string> = [];
  for (const [key, fact] of Object.entries(file.facts)) {
    if (!isUnsavedFact(fact)) continue;
    const result = await runAgentMeshCli(
      [
        "brain",
        "learn",
        "--registered-only",
        "--kind",
        "command",
        "--title",
        brainFactTitle(fact),
        "--body",
        describeFact(fact),
        "--status",
        "verified",
        "--evidence",
        `seen by Saturn in ${CONFIRMATIONS} sessions`,
      ],
      cwd,
      BRAIN_MUTATION_TIMEOUT_MS,
    );
    if (!result.ok) return;
    saved.push(key);
  }
  if (saved.length === 0) return;
  await store.update((data) => {
    for (const key of saved) {
      if (data.facts[key]) data.facts[key].saved = true;
    }
  });
}

export async function retireFactInBrain(fact: Fact, reason: string, cwd: string): Promise<void> {
  await runAgentMeshCli(
    ["brain", "retire", "--kind", "command", "--title", brainFactTitle(fact), "--reason", reason],
    cwd,
    BRAIN_MUTATION_TIMEOUT_MS,
  );
}

/** Triggers a non-blocking background refresh of the AgentMesh Second Brain code map after git commits. */
export function refreshBrainMapInBackground(cwd: string): void {
  void runAgentMeshCli(["brain", "map", "refresh", "--background"], cwd, BRAIN_MUTATION_TIMEOUT_MS);
}

export function clearBrainContextCache(): void {
  brainContextCache.clear();
}

/** Reads a cached, bounded Second Brain context summary for `cwd`, or undefined if unavailable. */
export async function getBrainContextSummary(
  cwd: string,
  options?: { readonly maxChars?: number; readonly ttlMs?: number; readonly timeoutMs?: number },
): Promise<string | undefined> {
  // oxlint-disable-next-line effecttsgo/global-date -- cache expiry in a plain async function with no Clock.
  const now = Date.now();
  const cached = brainContextCache.get(cwd);
  if (cached && cached.expiresAt > now) {
    return cached.summary;
  }

  const result = await runAgentMeshCli(
    ["brain", "context"],
    cwd,
    options?.timeoutMs ?? BRAIN_CONTEXT_TIMEOUT_MS,
  );
  const raw = result.ok ? result.stdout.trim() : "";
  const maxChars = options?.maxChars ?? BRAIN_CONTEXT_MAX_CHARS;
  const summary =
    raw.length === 0
      ? undefined
      : raw.length <= maxChars
        ? raw
        : `${raw.slice(0, maxChars).trimEnd()}\n[truncated]`;

  brainContextCache.set(cwd, {
    expiresAt: now + (options?.ttlMs ?? BRAIN_CONTEXT_TTL_MS),
    summary,
  });
  return summary;
}
