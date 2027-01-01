import {
  getStructuredBrainContext,
  isAgentMeshInstalled,
  refreshBrainMapInBackground,
  retireFactInBrain,
  syncConfirmedFactsToBrain,
  type AgentMeshCliRunner,
  type BrainContextStatus,
} from "./brainSync.ts";
import {
  emptyFacts,
  formatFactsSection,
  isUnsavedFact,
  SessionFacts,
  type Fact,
  type FactFile,
} from "./facts.ts";
import { isGitCommitCommand, observe } from "./observe.ts";
import { findRepository, RepositoryStore, type RepositoryStoreOptions } from "./repositoryStore.ts";

const MAX_COMBINED_CONTEXT_BYTES = 7_000;
const MAX_DESIGN_SECTION_BYTES = 2_800;
const MAX_FACTS_SECTION_BYTES = 1_600;
const MAX_DIAGNOSTICS_BYTES = 450;
const DEFAULT_CODEX_CHUNK_MAX_BYTES = 3_800;

export interface SaturnPromptContextSections {
  readonly agentMeshInstruction?: string;
  readonly designProfile?: string;
  readonly diagnostics?: string;
  readonly facts?: string;
  readonly brainSummary?: string;
  readonly profileHash?: string;
  readonly brainStatus?: BrainContextStatus;
}

interface SessionState {
  readonly facts: SessionFacts;
  writing: Promise<void>;
}

const sessionStates = new Map<string, SessionState>();
const repoPathCache = new Map<string, Promise<string | undefined>>();

function getOrCreateSessionState(sessionId: string): SessionState {
  let state = sessionStates.get(sessionId);
  if (!state) {
    state = { facts: new SessionFacts(), writing: Promise.resolve() };
    sessionStates.set(sessionId, state);
    if (sessionStates.size > 128) {
      const oldest = sessionStates.keys().next().value;
      if (oldest !== undefined) sessionStates.delete(oldest);
    }
  }
  return state;
}

function resolveRepositoryCached(cwd: string): Promise<string | undefined> {
  let pending = repoPathCache.get(cwd);
  if (!pending) {
    pending = findRepository(cwd);
    repoPathCache.set(cwd, pending);
    if (repoPathCache.size > 128) {
      const oldest = repoPathCache.keys().next().value;
      if (oldest !== undefined) repoPathCache.delete(oldest);
    }
  }
  return pending;
}

const AGENTMESH_INSTRUCTION =
  "AgentMesh is installed. Inside an AgentMesh run, start workers with `agentmesh agent start`, not `delegate_task` or a native subagent: they run as Saturn subagents. Outside a run, delegate as usual. Never launch claude, codex or agy by hand.";

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "\n[truncated]";
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  if (maxBytes <= suffixBytes) return "";
  const budget = maxBytes - suffixBytes;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= budget) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // Avoid splitting surrogate pairs.
  let end = low;
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}${suffix}`;
}

/** Splits context into UTF-8 byte-bounded chunks so Codex never silently truncates >4000 B entries. */
export function splitUtf8ContextChunks(
  text: string,
  maxBytesPerChunk: number = DEFAULT_CODEX_CHUNK_MAX_BYTES,
): ReadonlyArray<string> {
  if (Buffer.byteLength(text, "utf8") <= maxBytesPerChunk) {
    return [text];
  }
  const paragraphs = text.split(/\n\n+/u);
  const chunks: Array<string> = [];
  let current = "";
  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (Buffer.byteLength(candidate, "utf8") <= maxBytesPerChunk) {
      current = candidate;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = "";
    }
    if (Buffer.byteLength(para, "utf8") <= maxBytesPerChunk) {
      current = para;
      continue;
    }
    // Single paragraph exceeds chunk limit: split cleanly by lines, then UTF-8 safe slices.
    let lineBuf = "";
    for (const line of para.split("\n")) {
      const next = lineBuf ? `${lineBuf}\n${line}` : line;
      if (Buffer.byteLength(next, "utf8") <= maxBytesPerChunk) {
        lineBuf = next;
        continue;
      }
      if (lineBuf) {
        chunks.push(lineBuf);
        lineBuf = "";
      }
      if (Buffer.byteLength(line, "utf8") <= maxBytesPerChunk) {
        lineBuf = line;
      } else {
        chunks.push(truncateUtf8Bytes(line, maxBytesPerChunk));
      }
    }
    if (lineBuf) current = lineBuf;
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Loads repository facts and structured Second Brain context with per-section byte budgets. */
export async function loadSaturnPromptContextSections(
  cwd: string | null | undefined,
  options?: {
    readonly storeOptions?: RepositoryStoreOptions;
    readonly maxBytes?: number;
    readonly includeBrainContext?: boolean;
    readonly forceRefreshBrain?: boolean;
    readonly runner?: AgentMeshCliRunner;
  },
): Promise<SaturnPromptContextSections | undefined> {
  if (!cwd) return undefined;
  const [repository, brain, agentMesh] = await Promise.all([
    resolveRepositoryCached(cwd),
    options?.includeBrainContext === false
      ? Promise.resolve(undefined)
      : getStructuredBrainContext(cwd, {
          ...(options?.forceRefreshBrain !== undefined
            ? { forceRefresh: options.forceRefreshBrain }
            : {}),
          ...(options?.runner !== undefined ? { runner: options.runner } : {}),
        }),
    isAgentMeshInstalled(cwd, options?.runner),
  ]);

  let factsSection: string | undefined;
  if (repository) {
    const store = new RepositoryStore("facts", repository, emptyFacts, options?.storeOptions);
    const file = await store.read();
    factsSection = formatFactsSection(file);
    if (options?.runner === undefined && Object.values(file.facts).some(isUnsavedFact)) {
      void syncConfirmedFactsToBrain(store, file, cwd).catch(() => {});
    }
  }

  const totalBudget = options?.maxBytes ?? MAX_COMBINED_CONTEXT_BYTES;
  let remaining = totalBudget;
  const take = (raw: string | undefined, cap: number): string | undefined => {
    if (!raw || !raw.trim() || remaining <= 0) return undefined;
    const budget = Math.min(cap, remaining);
    const bounded = truncateUtf8Bytes(raw.trim(), budget);
    if (!bounded) return undefined;
    remaining = Math.max(0, remaining - Buffer.byteLength(bounded, "utf8") - 2);
    return bounded;
  };

  // Priority order:
  // 1. Host AgentMesh orchestration rule (short, fixed)
  // 2. Active design profile (protected from operational facts and general summary truncation)
  // 3. Explicit brain diagnostics/warnings (never hide timeout or offline status)
  // 4. Repository learned facts
  // 5. General Second Brain summary
  const agentMeshInstruction = take(agentMesh ? AGENTMESH_INSTRUCTION : undefined, 600);
  const designHeader = brain?.profileHash
    ? `Design profile (hash ${brain.profileHash}, status ${brain.status}):\n${brain.designSection}`
    : brain?.designSection;
  const designProfile = take(
    brain?.designSection ? designHeader : undefined,
    Math.min(MAX_DESIGN_SECTION_BYTES, Math.floor(totalBudget * 0.6)),
  );
  const diagnosticLines =
    brain && brain.warnings.length > 0 && brain.status !== "unavailable"
      ? `Second Brain status (${brain.status}): ${brain.warnings.join(" ")}`
      : undefined;
  const diagnostics = take(diagnosticLines, MAX_DIAGNOSTICS_BYTES);
  const facts = take(factsSection, MAX_FACTS_SECTION_BYTES);
  const brainSummary = take(
    brain?.summarySection
      ? `Second Brain context for this repository:\n${brain.summarySection}`
      : undefined,
    remaining,
  );

  if (!agentMeshInstruction && !designProfile && !diagnostics && !facts && !brainSummary) {
    return undefined;
  }
  return {
    ...(agentMeshInstruction ? { agentMeshInstruction } : {}),
    ...(designProfile ? { designProfile } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    ...(facts ? { facts } : {}),
    ...(brainSummary ? { brainSummary } : {}),
    ...(brain?.profileHash ? { profileHash: brain.profileHash } : {}),
    ...(brain?.status ? { brainStatus: brain.status } : {}),
  };
}

/** Loads learned repository facts and section-budgeted Second Brain context for prompt injection. */
export async function loadSaturnPromptContext(
  cwd: string | null | undefined,
  options?: {
    readonly storeOptions?: RepositoryStoreOptions;
    readonly maxBytes?: number;
    readonly includeBrainContext?: boolean;
    readonly forceRefreshBrain?: boolean;
    readonly runner?: AgentMeshCliRunner;
  },
): Promise<string | undefined> {
  const sections = await loadSaturnPromptContextSections(cwd, options);
  if (!sections) return undefined;
  const ordered = [
    sections.agentMeshInstruction,
    sections.designProfile,
    sections.diagnostics,
    sections.facts,
    sections.brainSummary,
  ].filter((part): part is string => Boolean(part && part.trim().length > 0));
  return ordered.length > 0 ? ordered.join("\n\n") : undefined;
}

/** Observes a completed shell command to learn repository facts and refresh the brain map on git commit. */
export async function observeSaturnShellCommand(input: {
  readonly sessionId: string;
  readonly cwd: string | null | undefined;
  readonly command: string;
  readonly output: string;
  readonly exitCode: number;
  readonly storeOptions?: RepositoryStoreOptions;
  readonly syncBrain?: boolean;
}): Promise<void> {
  const { sessionId, cwd, command, output, exitCode } = input;
  if (!cwd) return;

  if (exitCode === 0 && isGitCommitCommand(command) && input.syncBrain !== false) {
    refreshBrainMapInBackground(cwd);
  }

  const observation = observe(command, output, exitCode);
  if (!observation) return;

  const repository = await resolveRepositoryCached(cwd);
  if (!repository) return;

  const state = getOrCreateSessionState(sessionId);
  const change = state.facts.fold(observation, sessionId);
  if (!change) return;

  const store = new RepositoryStore("facts", repository, emptyFacts, input.storeOptions);
  const write = async () => {
    let dropped: Array<Fact> = [];
    const file: FactFile = await store.update((data) => {
      dropped = change(data);
    });
    if (input.syncBrain !== false) {
      void (async () => {
        for (const fact of dropped) {
          await retireFactInBrain(fact, "Later sessions saw the opposite.", cwd);
        }
        await syncConfirmedFactsToBrain(store, file, cwd);
      })().catch(() => {});
    }
  };
  state.writing = state.writing.then(write).catch(() => {});
  await state.writing;
}
