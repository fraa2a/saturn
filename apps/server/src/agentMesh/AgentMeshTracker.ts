// Tracks led AgentMesh runs, background worker activity, and deduplicated turn-end wake notices.

export type AgentMeshStatusKind = "waiting" | "running" | "idle" | "failed" | "interrupted";

export interface AgentMeshTrackedRun {
  readonly id: string;
  readonly title: string | null;
  readonly project: string | null;
  readonly status: string | null;
  readonly orchestrator: string | null;
}

export interface AgentMeshTrackedAgent {
  readonly id: string;
  readonly run: string | null;
  readonly title: string | null;
  readonly role: string | null;
  readonly status: AgentMeshStatusKind | null;
  readonly updatedAt: number | null;
  readonly endedAt: number | null;
  readonly activity: string | null;
}

export interface AgentMeshFeedSnapshot {
  readonly version: number;
  readonly runs: ReadonlyArray<AgentMeshTrackedRun>;
  readonly agents: ReadonlyArray<AgentMeshTrackedAgent>;
}

export type EndedStatus = "idle" | "failed" | "interrupted";

export interface EndedAgent {
  readonly id: string;
  readonly name: string;
  readonly status: EndedStatus;
}

export interface RunWatcherOptions {
  /** Short window to combine agents ending just apart into one message. Default 200ms; 0 flushes synchronously. */
  readonly coalesceMs?: number;
}

export type RunCommandAction = "start" | "end" | "none";

export interface BackgroundWorkerSummary {
  readonly activeCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly busiest: AgentMeshTrackedAgent | null;
  readonly summaryLine: string | null;
}

export const WAKE_MESSAGE_TYPE = "agentmesh-notice";

export const LED_RUN_PROMPT_LINE =
  "An AgentMesh run led by this session is open: you will be notified as soon as any agent finishes its turn, so do not block on `agentmesh run wait`.";

const DEFAULT_COALESCE_MS = 200;
const MAX_NAME_WIDTH = 60;
const SAFE_SHELL_TOKEN = /^[A-Za-z0-9._-]+$/;

const CLOSED_RUN_STATUSES = new Set([
  "done",
  "completed",
  "ended",
  "closed",
  "cancelled",
  "canceled",
  "failed",
  "stopped",
]);

const RUN_START = /\bagentmesh(?:\.exe|\.cmd)?\s+(?:run\s+(?:start|attach)|agent\s+start)\b/i;
const RUN_PRINTED = /^run (t-\w+) in /m;
const RUN_NAMED =
  /\bagentmesh(?:\.exe|\.cmd)?\s+(?:run\s+attach\s+|agent\s+start\b[^\n]*?--run[\s=]+)(?!-)([^\s;&|"'`]+)/i;
const RUN_WAIT = /\bagentmesh(?:\.exe|\.cmd)?\s+run\s+wait\b/i;
const RUN_END = /\bagentmesh(?:\.exe|\.cmd)?\s+run\s+end\b/i;

const RANK: Record<AgentMeshStatusKind, number> = {
  running: 0,
  waiting: 1,
  failed: 2,
  interrupted: 3,
  idle: 4,
};

function rank(agent: AgentMeshTrackedAgent): number {
  return agent.status === null ? 5 : RANK[agent.status];
}

function clip(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (text.length <= maxWidth) return text;
  return maxWidth <= 3 ? text.slice(0, maxWidth) : `${text.slice(0, maxWidth - 3)}...`;
}

function isEndedStatus(status: AgentMeshStatusKind | null): status is EndedStatus {
  return status === "idle" || status === "failed" || status === "interrupted";
}

function shellToken(id: string): string {
  return SAFE_SHELL_TOKEN.test(id) ? id : JSON.stringify(id);
}

export function normalizeAgentStatusKind(raw: string | null | undefined): AgentMeshStatusKind | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "waiting" ||
    normalized === "running" ||
    normalized === "idle" ||
    normalized === "failed" ||
    normalized === "interrupted"
  ) {
    return normalized;
  }
  return null;
}

export function isOpenRun(run: Pick<AgentMeshTrackedRun, "status">): boolean {
  return run.status === null || !CLOSED_RUN_STATUSES.has(run.status.toLowerCase());
}

export function hasOpenRun(runs: ReadonlyArray<Pick<AgentMeshTrackedRun, "status">>): boolean {
  return runs.some(isOpenRun);
}

export function isActiveAgent(agent: Pick<AgentMeshTrackedAgent, "status">): boolean {
  return agent.status === "running" || agent.status === "waiting";
}

export function countWorking(agents: ReadonlyArray<Pick<AgentMeshTrackedAgent, "status">>): number {
  return agents.filter(isActiveAgent).length;
}

export function agentName(agent: Pick<AgentMeshTrackedAgent, "id" | "title" | "role">): string {
  return agent.title ?? agent.role ?? agent.id;
}

export function busiestAgent(
  agents: ReadonlyArray<AgentMeshTrackedAgent>,
): AgentMeshTrackedAgent | undefined {
  const active = agents.filter(isActiveAgent);
  if (active.length === 0) return undefined;
  return active.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Number(b.activity !== null) - Number(a.activity !== null) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )[0];
}

export function summarizeBackgroundWorkers(
  agents: ReadonlyArray<AgentMeshTrackedAgent>,
): BackgroundWorkerSummary {
  const activeCount = countWorking(agents);
  if (activeCount === 0) {
    return {
      activeCount: 0,
      runningCount: 0,
      waitingCount: 0,
      busiest: null,
      summaryLine: null,
    };
  }
  const runningCount = agents.filter((agent) => agent.status === "running").length;
  const waitingCount = agents.filter((agent) => agent.status === "waiting").length;
  const busiest = busiestAgent(agents) ?? null;
  const verb = runningCount > 0 ? "working" : "waiting";
  const countText = `${activeCount} ${activeCount === 1 ? "agent" : "agents"} ${verb}`;
  const subject = busiest ? clip(agentName(busiest), 26) : "";
  const detail = busiest?.activity ? `${subject}: ${busiest.activity}` : subject;
  const summaryLine = detail ? `${countText} (${detail})` : countText;

  return {
    activeCount,
    runningCount,
    waitingCount,
    busiest,
    summaryLine,
  };
}

export function detectRunCommand(command: string): RunCommandAction {
  if (RUN_START.test(command)) return "start";
  if (RUN_END.test(command)) return "end";
  return "none";
}

export function detectRunId(command: string, output: string): string | undefined {
  return RUN_PRINTED.exec(output)?.[1] ?? RUN_NAMED.exec(command)?.[1];
}

export function isRunWait(command: string): boolean {
  return RUN_WAIT.test(command);
}

/** Short notice naming ended agents, their state, and the command to read each result (no untrusted agent text). */
export function formatWakeNotice(ended: ReadonlyArray<EndedAgent>): string {
  if (ended.length === 1) {
    const agent = ended[0]!;
    const label = agent.name === agent.id ? agent.id : `${agent.name} (${agent.id})`;
    return `Agent ended: ${label}, state: ${agent.status}. Read result: agentmesh agent result ${shellToken(agent.id)}`;
  }
  const lines = ["Agents ended:"];
  for (const agent of ended) {
    const label = agent.name === agent.id ? agent.id : `${agent.name} (${agent.id})`;
    lines.push(`- ${label}, state: ${agent.status} (agentmesh agent result ${shellToken(agent.id)})`);
  }
  return lines.join("\n");
}

interface SeenAgent {
  readonly status: AgentMeshStatusKind | null;
  readonly endedAt: number | null;
}

/** Tracks agents of runs led by a session and notifies once per ended turn, ignoring ends from before watch start. */
export class RunWatcher {
  private readonly onWake: (ended: ReadonlyArray<EndedAgent>) => void;
  private readonly coalesceMs: number;
  private active = false;
  private baselined = false;
  private watchAllOpen = false;
  private readonly watchedRunIds = new Set<string>();
  private readonly seen = new Map<string, SeenAgent>();
  private readonly pending = new Map<string, EndedAgent>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    onWake: (ended: ReadonlyArray<EndedAgent>) => void,
    options?: RunWatcherOptions,
  ) {
    this.onWake = onWake;
    this.coalesceMs = options?.coalesceMs ?? DEFAULT_COALESCE_MS;
  }

  isActive(): boolean {
    return this.active;
  }

  isWatching(run: AgentMeshTrackedRun): boolean {
    return this.active && (this.watchedRunIds.has(run.id) || (this.watchAllOpen && isOpenRun(run)));
  }

  start(snapshot: AgentMeshFeedSnapshot, runId?: string): void {
    if (!this.active) {
      this.active = true;
      this.baselined = false;
      this.seen.clear();
      this.clearPending();
    }
    if (runId) this.watchedRunIds.add(runId);
    else this.watchAllOpen = true;
    if (!this.baselined && snapshot.version > 0) {
      this.baseline(snapshot.agents);
    }
  }

  stop(): void {
    this.active = false;
    this.baselined = false;
    this.watchAllOpen = false;
    this.watchedRunIds.clear();
    this.seen.clear();
    this.clearPending();
  }

  hasWatchedOpenRun(snapshot: AgentMeshFeedSnapshot): boolean {
    if (!this.active) return false;
    if (snapshot.version === 0) return true;
    return snapshot.runs.some(
      (run) => isOpenRun(run) && (this.watchAllOpen || this.watchedRunIds.has(run.id)),
    );
  }

  observe(snapshot: AgentMeshFeedSnapshot): void {
    if (!this.active || snapshot.version === 0) return;
    if (!this.baselined) {
      this.baseline(snapshot.agents);
      return;
    }
    const openRunIds = new Set<string>();
    for (const run of snapshot.runs) {
      if (isOpenRun(run) && (this.watchAllOpen || this.watchedRunIds.has(run.id))) {
        openRunIds.add(run.id);
      }
    }

    for (const agent of snapshot.agents) {
      const prev = this.seen.get(agent.id);
      this.seen.set(agent.id, { status: agent.status, endedAt: agent.endedAt });

      if (agent.run === null || !openRunIds.has(agent.run)) continue;
      if (!isEndedStatus(agent.status)) continue;

      const wasActive =
        prev !== undefined && (prev.status === "running" || prev.status === "waiting");
      const isNewEnded = prev === undefined;
      const hasNewerEnd =
        prev !== undefined &&
        isEndedStatus(prev.status) &&
        agent.endedAt !== null &&
        prev.endedAt !== null &&
        agent.endedAt > prev.endedAt;

      if (wasActive || isNewEnded || hasNewerEnd) {
        this.pending.set(agent.id, {
          id: agent.id,
          name: clip(agentName(agent), MAX_NAME_WIDTH),
          status: agent.status,
        });
      }
    }

    if (this.pending.size === 0) return;
    if (this.coalesceMs <= 0) {
      this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.coalesceMs);
      this.timer.unref();
    }
  }

  hasWatchedWorkingAgent(snapshot: AgentMeshFeedSnapshot): boolean {
    if (!this.active || snapshot.version === 0) return false;
    const openRunIds = new Set<string>();
    for (const run of snapshot.runs) {
      if (isOpenRun(run) && (this.watchAllOpen || this.watchedRunIds.has(run.id))) {
        openRunIds.add(run.id);
      }
    }
    return snapshot.agents.some(
      (agent) => agent.run !== null && openRunIds.has(agent.run) && isActiveAgent(agent),
    );
  }

  private baseline(agents: ReadonlyArray<AgentMeshTrackedAgent>): void {
    for (const agent of agents) {
      this.seen.set(agent.id, { status: agent.status, endedAt: agent.endedAt });
    }
    this.baselined = true;
  }

  private clearPending(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.active || this.pending.size === 0) {
      this.pending.clear();
      return;
    }
    const batch = [...this.pending.values()];
    this.pending.clear();
    this.onWake(batch);
  }
}
