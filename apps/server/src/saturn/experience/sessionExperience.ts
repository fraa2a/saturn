import {
  getBrainContextSummary,
  isAgentMeshInstalled,
  refreshBrainMapInBackground,
  retireFactInBrain,
  syncConfirmedFactsToBrain,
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

const MAX_COMBINED_CONTEXT_BYTES = 3_600;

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
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "\n[truncated]";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let end = text.length;
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > budget) {
    end = Math.floor(end * 0.9);
  }
  return `${text.slice(0, end).trimEnd()}${suffix}`;
}

/** Loads learned repository facts and bounded Second Brain context for prompt injection. */
export async function loadSaturnPromptContext(
  cwd: string | null | undefined,
  options?: {
    readonly storeOptions?: RepositoryStoreOptions;
    readonly maxBytes?: number;
    readonly includeBrainContext?: boolean;
  },
): Promise<string | undefined> {
  if (!cwd) return undefined;
  const [repository, brainSummary, agentMesh] = await Promise.all([
    resolveRepositoryCached(cwd),
    options?.includeBrainContext === false
      ? Promise.resolve(undefined)
      : getBrainContextSummary(cwd),
    isAgentMeshInstalled(cwd),
  ]);

  let factsSection: string | undefined;
  if (repository) {
    const store = new RepositoryStore("facts", repository, emptyFacts, options?.storeOptions);
    const file = await store.read();
    factsSection = formatFactsSection(file);
    if (Object.values(file.facts).some(isUnsavedFact)) {
      void syncConfirmedFactsToBrain(store, file, cwd).catch(() => {});
    }
  }

  const sections = [
    agentMesh ? AGENTMESH_INSTRUCTION : undefined,
    factsSection,
    brainSummary ? `Second Brain context for this repository:\n${brainSummary}` : undefined,
  ].filter((section): section is string => Boolean(section && section.trim().length > 0));

  if (sections.length === 0) return undefined;
  return truncateUtf8Bytes(sections.join("\n\n"), options?.maxBytes ?? MAX_COMBINED_CONTEXT_BYTES);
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
