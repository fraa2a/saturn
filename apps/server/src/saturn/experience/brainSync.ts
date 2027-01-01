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

const BRAIN_CONTEXT_TIMEOUT_MS = 5_000;
const BRAIN_MUTATION_TIMEOUT_MS = 8_000;
const BRAIN_CONTEXT_TTL_MS = 60_000;
const BRAIN_CONTEXT_MAX_CHARS = 5_600;
const AGENTMESH_CHECK_RETRY_MS = 30_000;
const MAX_CACHE_ENTRIES = 128;

export type BrainContextStatus = "ok" | "offline" | "error" | "timeout" | "unavailable";

export interface StructuredBrainContext {
  readonly status: BrainContextStatus;
  readonly profileHash?: string;
  readonly warnings: ReadonlyArray<string>;
  readonly designSection?: string;
  readonly summarySection?: string;
  readonly raw?: string;
  readonly error?: string;
}

export interface AgentMeshCliResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr?: string;
  readonly timedOut?: boolean;
  readonly notFound?: boolean;
  readonly error?: string;
}

export type AgentMeshCliRunner = (
  args: ReadonlyArray<string>,
  cwd: string,
  timeoutMs: number,
) => Promise<AgentMeshCliResult>;

interface CachedBrainContext {
  readonly expiresAt: number;
  readonly context: StructuredBrainContext;
}

const brainContextCache = new Map<string, CachedBrainContext>();
const inFlightBrainContext = new Map<string, Promise<StructuredBrainContext>>();

async function runAgentMeshCli(
  args: ReadonlyArray<string>,
  cwd: string,
  timeoutMs: number,
): Promise<AgentMeshCliResult> {
  try {
    const { stdout, stderr } = await execFileAsync("agentmesh", [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout, stderr };
  } catch (cause) {
    const err = cause as NodeJS.ErrnoException & {
      readonly killed?: boolean;
      readonly signal?: string;
      readonly stderr?: string;
    };
    const timedOut = err?.killed === true || err?.code === "ETIMEDOUT";
    const notFound = err?.code === "ENOENT";
    const detail =
      (typeof err?.stderr === "string" && err.stderr.trim()) ||
      (err instanceof Error ? err.message : String(cause));
    return {
      ok: false,
      stdout: "",
      stderr: typeof err?.stderr === "string" ? err.stderr : "",
      timedOut,
      notFound,
      error: detail,
    };
  }
}

let agentMeshInstalledCache: { readonly ok: boolean; readonly expiresAt: number } | undefined;
let agentMeshInstalledPending: Promise<boolean> | undefined;

/** Checks if the `agentmesh` CLI is installed. Positive results are cached; failures retry after backoff. */
export function isAgentMeshInstalled(
  cwd: string,
  runner: AgentMeshCliRunner = runAgentMeshCli,
): Promise<boolean> {
  // oxlint-disable-next-line effecttsgo/global-date -- cache expiry in a plain async function with no Clock.
  const now = Date.now();
  if (agentMeshInstalledCache?.ok === true) return Promise.resolve(true);
  if (agentMeshInstalledCache && agentMeshInstalledCache.expiresAt > now) {
    return Promise.resolve(false);
  }
  if (!agentMeshInstalledPending) {
    agentMeshInstalledPending = runner(["--version"], cwd, BRAIN_MUTATION_TIMEOUT_MS)
      .then((result) => {
        // oxlint-disable-next-line effecttsgo/global-date -- cache expiry in a plain async function with no Clock.
        const doneAt = Date.now();
        agentMeshInstalledCache = {
          ok: result.ok,
          expiresAt: result.ok ? Number.POSITIVE_INFINITY : doneAt + AGENTMESH_CHECK_RETRY_MS,
        };
        return result.ok;
      })
      .finally(() => {
        agentMeshInstalledPending = undefined;
      });
  }
  return agentMeshInstalledPending;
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
  inFlightBrainContext.clear();
  agentMeshInstalledCache = undefined;
}

function parsePlainBrainContext(raw: string): StructuredBrainContext {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { status: "unavailable", warnings: [] };
  }
  const blocks = trimmed.split(/\n(?=#{1,2} )/u);
  let designSection: string | undefined;
  const rest: Array<string> = [];
  for (const block of blocks) {
    if (/^## .*design preferences/iu.test(block.trimStart())) {
      designSection = block.trim();
    } else {
      rest.push(block.trim());
    }
  }
  const offline = /Brain not reachable|Brain offline/i.test(trimmed);
  return {
    status: offline ? "offline" : "ok",
    warnings: offline
      ? ["Second Brain vault is offline; using repository fallback if available."]
      : [],
    ...(designSection ? { designSection } : {}),
    ...(rest.length > 0 ? { summarySection: rest.join("\n\n") } : {}),
    raw: trimmed,
  };
}

function parseStructuredBrainJson(stdout: string): StructuredBrainContext | undefined {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.sections !== "object") {
      return undefined;
    }
    const sections = parsed.sections as Record<string, unknown>;
    const designSection =
      typeof sections.design === "string" && sections.design.trim().length > 0
        ? sections.design.trim()
        : undefined;
    const summaryKeys = [
      "current_task",
      "state",
      "project_preferences",
      "global_preferences",
      "commands",
      "code",
      "open_tasks",
      "project_notes",
      "global_notes",
    ];
    const summaryParts = summaryKeys
      .map((key) => (typeof sections[key] === "string" ? sections[key].trim() : ""))
      .filter((part) => part.length > 0);
    const warnings = Array.isArray(parsed.warnings)
      ? parsed.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
      : [];
    const rawStatus = parsed.brain_status;
    const status: BrainContextStatus =
      rawStatus === "offline" || rawStatus === "error" || rawStatus === "ok" ? rawStatus : "ok";
    const profileHash =
      typeof parsed.profile_hash === "string" && parsed.profile_hash.length > 0
        ? parsed.profile_hash
        : undefined;
    const raw = typeof parsed.rendered === "string" ? parsed.rendered.trim() : undefined;
    return {
      status,
      ...(profileHash ? { profileHash } : {}),
      warnings,
      ...(designSection ? { designSection } : {}),
      ...(summaryParts.length > 0 ? { summarySection: summaryParts.join("\n\n") } : {}),
      ...(raw ? { raw } : {}),
    };
  } catch {
    return undefined;
  }
}

function setBoundedCache(cwd: string, entry: CachedBrainContext): void {
  brainContextCache.set(cwd, entry);
  if (brainContextCache.size > MAX_CACHE_ENTRIES) {
    const oldest = brainContextCache.keys().next().value;
    if (oldest !== undefined) brainContextCache.delete(oldest);
  }
}

/**
 * Reads structured Second Brain context for `cwd` with separate design and operational sections.
 * Timeouts and transient CLI failures are never cached as empty success; callers receive explicit status.
 */
export async function getStructuredBrainContext(
  cwd: string,
  options?: {
    readonly ttlMs?: number;
    readonly timeoutMs?: number;
    readonly forceRefresh?: boolean;
    readonly runner?: AgentMeshCliRunner;
  },
): Promise<StructuredBrainContext> {
  const runner = options?.runner ?? runAgentMeshCli;
  const useCache = options?.runner === undefined && options?.forceRefresh !== true;
  // oxlint-disable-next-line effecttsgo/global-date -- cache expiry in a plain async function with no Clock.
  const now = Date.now();
  if (useCache) {
    const cached = brainContextCache.get(cwd);
    if (cached && cached.expiresAt > now) {
      return cached.context;
    }
    const pending = inFlightBrainContext.get(cwd);
    if (pending) return pending;
  }

  const timeoutMs = options?.timeoutMs ?? BRAIN_CONTEXT_TIMEOUT_MS;
  const task = (async (): Promise<StructuredBrainContext> => {
    const jsonAttempt = await runner(["brain", "context", "--json"], cwd, timeoutMs);
    if (jsonAttempt.ok) {
      const structured = parseStructuredBrainJson(jsonAttempt.stdout);
      if (structured) return structured;
    }
    if (jsonAttempt.notFound) {
      return {
        status: "unavailable",
        warnings: [],
        error: jsonAttempt.error ?? "agentmesh CLI not found",
      };
    }
    if (jsonAttempt.timedOut) {
      // Single bounded retry on timeout instead of caching undefined for 60s.
      const retry = await runner(["brain", "context", "--json"], cwd, timeoutMs);
      if (retry.ok) {
        const structured = parseStructuredBrainJson(retry.stdout);
        if (structured) return structured;
      }
      if (retry.timedOut) {
        return {
          status: "timeout",
          warnings: [
            `Second Brain context timed out after ${timeoutMs}ms (not cached; will retry next task).`,
          ],
          error: retry.error ?? "agentmesh brain context timed out",
        };
      }
    }

    // Backwards-compatible fallback for older AgentMesh CLIs without --json.
    const plainAttempt = await runner(["brain", "context"], cwd, timeoutMs);
    if (plainAttempt.ok) {
      return parsePlainBrainContext(plainAttempt.stdout);
    }
    if (plainAttempt.notFound) {
      return {
        status: "unavailable",
        warnings: [],
        error: plainAttempt.error ?? "agentmesh CLI not found",
      };
    }
    if (plainAttempt.timedOut) {
      return {
        status: "timeout",
        warnings: [
          `Second Brain context timed out after ${timeoutMs}ms (not cached; will retry next task).`,
        ],
        error: plainAttempt.error ?? "agentmesh brain context timed out",
      };
    }
    const detail = plainAttempt.error || "agentmesh brain context failed";
    return {
      status: "error",
      warnings: [`Second Brain context unavailable: ${detail}`],
      error: detail,
    };
  })();

  if (useCache) {
    inFlightBrainContext.set(cwd, task);
  }
  try {
    const context = await task;
    // Never cache timeout/error/unavailable as a 60s empty success.
    if (useCache && (context.status === "ok" || context.status === "offline")) {
      // oxlint-disable-next-line effecttsgo/global-date -- cache expiry in a plain async function with no Clock.
      const expiresAt = Date.now() + (options?.ttlMs ?? BRAIN_CONTEXT_TTL_MS);
      setBoundedCache(cwd, {
        expiresAt,
        context,
      });
    }
    return context;
  } finally {
    if (useCache) {
      inFlightBrainContext.delete(cwd);
    }
  }
}

/** Reads a cached, bounded Second Brain context summary for `cwd`, or undefined if unavailable. */
export async function getBrainContextSummary(
  cwd: string,
  options?: {
    readonly maxChars?: number;
    readonly ttlMs?: number;
    readonly timeoutMs?: number;
    readonly forceRefresh?: boolean;
    readonly runner?: AgentMeshCliRunner;
  },
): Promise<string | undefined> {
  const structured = await getStructuredBrainContext(cwd, options);
  const parts = [structured.designSection, structured.summarySection].filter(
    (part): part is string => Boolean(part && part.trim().length > 0),
  );
  const raw = parts.join("\n\n") || structured.raw || "";
  if (raw.length === 0) return undefined;
  const maxChars = options?.maxChars ?? BRAIN_CONTEXT_MAX_CHARS;
  return raw.length <= maxChars ? raw : `${raw.slice(0, maxChars).trimEnd()}\n[truncated]`;
}
