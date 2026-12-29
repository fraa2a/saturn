import {
  AgentMeshError,
  type AgentMeshActionResult,
  type AgentMeshGetRunDetailInput,
  type AgentMeshGetRunDetailResult,
  type AgentMeshInterruptWorkerInput,
  type AgentMeshListRunsInput,
  type AgentMeshListRunsResult,
  type AgentMeshResolveRunInput,
  type AgentMeshRun,
  type AgentMeshRunStatus,
  type AgentMeshSteerWorkerInput,
  type AgentMeshWorker,
} from "@t3tools/contracts/agentMesh";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProcessRunner from "../processRunner.ts";
import {
  normalizeAgentStatusKind,
  RunWatcher,
  summarizeBackgroundWorkers,
  type AgentMeshTrackedAgent,
  type BackgroundWorkerSummary,
  type EndedAgent,
  type RunWatcherOptions,
} from "./AgentMeshTracker.ts";

export * from "./AgentMeshTracker.ts";

export interface AgentMeshBackgroundStatus extends BackgroundWorkerSummary {
  readonly available: boolean;
  readonly unavailableReason?: string;
}

const AGENTMESH_COMMAND = "agentmesh";
const CLI_TIMEOUT = "15 seconds";

function normalizeRunStatus(
  rawStatus: string,
  orchestratorState: string,
  note?: string,
): AgentMeshRunStatus {
  const normalized = rawStatus.trim().toLowerCase();
  const stateLower = orchestratorState.trim().toLowerCase();
  const noteLower = (note ?? "").toLowerCase();

  if (
    normalized === "waiting_user" ||
    normalized === "waiting-user" ||
    normalized === "waiting" ||
    normalized === "needs_user" ||
    stateLower === "waiting_user" ||
    noteLower.includes("waiting for user") ||
    noteLower.includes("awaiting user")
  ) {
    return "waiting_user";
  }
  if (
    normalized === "waiting_quota" ||
    normalized === "waiting-quota" ||
    normalized === "quota" ||
    stateLower === "waiting_quota" ||
    noteLower.includes("usage limit") ||
    noteLower.includes("quota")
  ) {
    return "waiting_quota";
  }
  if (normalized === "review" || normalized === "in_review" || normalized === "in-review") {
    return "in_review";
  }
  if (normalized === "running" || normalized === "active" || stateLower === "running") {
    return "running";
  }
  if (normalized === "paused" || normalized === "pending") {
    return "paused";
  }
  return "done";
}

export function parseAgentMeshRunsOutput(stdout: string): Array<AgentMeshRun> {
  const runs: Array<AgentMeshRun> = [];
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;

    // Indented continuation line attaches a note to the preceding run.
    if (/^\s+/.test(rawLine) && runs.length > 0) {
      const prev = runs[runs.length - 1]!;
      const noteText = rawLine.trim();
      const combinedNote = prev.note ? `${prev.note} | ${noteText}` : noteText;
      runs[runs.length - 1] = {
        ...prev,
        note: combinedNote,
        status: normalizeRunStatus(prev.rawStatus, prev.orchestratorState, combinedNote),
      };
      continue;
    }

    // Format: t-0af7f0 [paused] requiem: Title text | claude/model [idle]
    const match = rawLine.match(
      /^(\S+)\s+\[([^\]]+)\]\s+([^:]+):\s*(.+?)(?:\s+\|\s+(.+?)\s+\[([^\]]+)\])?\s*$/,
    );
    if (!match) continue;

    const runId = match[1]!.trim();
    const rawStatus = match[2]!.trim();
    const project = match[3]!.trim();
    const title = match[4]!.trim();
    const orchestrator = (match[5] ?? "unknown").trim();
    const orchestratorState = (match[6] ?? "idle").trim();

    runs.push({
      runId,
      project,
      title,
      rawStatus,
      status: normalizeRunStatus(rawStatus, orchestratorState),
      orchestrator,
      orchestratorState,
    });
  }

  return runs;
}

export function parseAgentMeshWorkersOutput(stdout: string): Array<AgentMeshWorker> {
  const workers: Array<AgentMeshWorker> = [];
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("error:") && workers.length > 0) {
      const prev = workers[workers.length - 1]!;
      const errText = trimmed.slice("error:".length).trim();
      workers[workers.length - 1] = {
        ...prev,
        error: prev.error ? `${prev.error}; ${errText}` : errText,
      };
      continue;
    }

    // Format: s-9c5424 claude/orchestrator [idle] task t-0b3ec5 context 106485 tok (22%)
    const match = trimmed.match(
      /^(\S+)\s+([^/\s]+)\/(\S+)\s+\[([^\]]+)\](?:\s+task\s+(\S+))?(?:\s+context\s+(.+))?$/,
    );
    if (!match) continue;

    const sessionId = match[1]!;
    const provider = match[2]!;
    const role = match[3]!;
    const status = match[4]!;
    const taskId = match[5];
    const contextSummary = match[6]?.trim();

    workers.push({
      sessionId,
      provider,
      role,
      status,
      ...(taskId !== undefined ? { taskId } : {}),
      ...(contextSummary !== undefined && contextSummary.length > 0 ? { contextSummary } : {}),
    });
  }

  return workers;
}

function unavailableReasonFromError(error: ProcessRunner.ProcessRunError): string {
  if (error._tag === "ProcessSpawnError") {
    return "AgentMesh CLI is not installed or not on PATH.";
  }
  if (error._tag === "ProcessTimeoutError") {
    return "AgentMesh CLI timed out.";
  }
  return error.message;
}

export class AgentMeshService extends Context.Service<
  AgentMeshService,
  {
    readonly listRuns: (
      input: AgentMeshListRunsInput,
    ) => Effect.Effect<AgentMeshListRunsResult, AgentMeshError>;
    readonly getRunDetail: (
      input: AgentMeshGetRunDetailInput,
    ) => Effect.Effect<AgentMeshGetRunDetailResult, AgentMeshError>;
    readonly steerWorker: (
      input: AgentMeshSteerWorkerInput,
    ) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    readonly interruptWorker: (
      input: AgentMeshInterruptWorkerInput,
    ) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    readonly resolveRun: (
      input: AgentMeshResolveRunInput,
    ) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    readonly getBackgroundStatus: () => Effect.Effect<AgentMeshBackgroundStatus, AgentMeshError>;
    readonly createRunWatcher: (
      onWake: (ended: ReadonlyArray<EndedAgent>) => void,
      options?: RunWatcherOptions,
    ) => RunWatcher;
  }
>()("saturn/agentMesh/AgentMeshService") {}

export const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;

  const runCli = (args: ReadonlyArray<string>) =>
    runner.run({
      command: AGENTMESH_COMMAND,
      args,
      timeout: CLI_TIMEOUT,
      outputMode: "truncate",
      maxOutputBytes: 2 * 1024 * 1024,
    });

  const listRuns: AgentMeshService["Service"]["listRuns"] = Effect.fn("AgentMeshService.listRuns")(
    function* (input) {
      const fetchedAt = DateTime.formatIso(yield* DateTime.now);
      const args = input.includeDone ? ["run", "list", "--all"] : ["run", "list"];
      const output = yield* runCli(args).pipe(
        Effect.catch((error) =>
          Effect.succeed({
            unavailableReason: unavailableReasonFromError(error),
          }),
        ),
      );

      if ("unavailableReason" in output) {
        return {
          available: false,
          unavailableReason: output.unavailableReason,
          runs: [],
          fetchedAt,
        } satisfies AgentMeshListRunsResult;
      }

      if (output.code !== 0) {
        const stderr = output.stderr.trim() || output.stdout.trim();
        return {
          available: false,
          unavailableReason: stderr || `agentmesh exited with code ${String(output.code)}.`,
          runs: [],
          fetchedAt,
        } satisfies AgentMeshListRunsResult;
      }

      const parsed = parseAgentMeshRunsOutput(output.stdout);
      const runs = input.includeDone ? parsed : parsed.filter((run) => run.status !== "done");
      return {
        available: true,
        runs,
        fetchedAt,
      } satisfies AgentMeshListRunsResult;
    },
  );

  const getRunDetail: AgentMeshService["Service"]["getRunDetail"] = Effect.fn(
    "AgentMeshService.getRunDetail",
  )(function* (input) {
    const [showResult, listResult, workersResult] = yield* Effect.all(
      [
        runCli(["run", "show", input.runId]).pipe(
          Effect.catch((error) =>
            Effect.succeed({ unavailableReason: unavailableReasonFromError(error) }),
          ),
        ),
        listRuns({ includeDone: true }),
        runCli(["agent", "list"]).pipe(
          Effect.catch(() =>
            Effect.succeed({
              stdout: "",
              stderr: "",
              code: 0,
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
          ),
        ),
      ],
      { concurrency: "unbounded" },
    );

    if ("unavailableReason" in showResult) {
      return {
        available: false,
        unavailableReason: showResult.unavailableReason,
        run: null,
        summaryText: "",
        workers: [],
      } satisfies AgentMeshGetRunDetailResult;
    }

    const run = listResult.runs.find((candidate) => candidate.runId === input.runId) ?? null;
    const allWorkers =
      workersResult.code === 0 ? parseAgentMeshWorkersOutput(workersResult.stdout) : [];
    const summaryText =
      showResult.code === 0
        ? showResult.stdout.trim()
        : showResult.stderr.trim() || showResult.stdout.trim();
    const workers = allWorkers.filter(
      (worker) =>
        worker.taskId === input.runId ||
        (summaryText.length > 0 && summaryText.includes(worker.sessionId)),
    );

    return {
      available: true,
      run,
      summaryText,
      workers,
    } satisfies AgentMeshGetRunDetailResult;
  });

  const runMutationCli = (args: ReadonlyArray<string>, actionLabel: string) =>
    runCli(args).pipe(
      Effect.mapError(
        (cause) =>
          new AgentMeshError({
            message: `${actionLabel} failed: ${unavailableReasonFromError(cause)}`,
            cause,
          }),
      ),
      Effect.flatMap((result) => {
        const combined = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
        if (result.code !== 0) {
          return Effect.fail(
            new AgentMeshError({
              message:
                combined || `${actionLabel} failed with exit code ${String(result.code)}.`,
            }),
          );
        }
        return Effect.succeed({
          ok: true,
          output: combined || `${actionLabel} completed.`,
        } satisfies AgentMeshActionResult);
      }),
    );

  const steerWorker: AgentMeshService["Service"]["steerWorker"] = (input) =>
    runMutationCli(
      ["agent", "say", input.sessionId, input.message, "--as", "saturn"],
      `Steer worker ${input.sessionId}`,
    );

  const interruptWorker: AgentMeshService["Service"]["interruptWorker"] = (input) =>
    runMutationCli(
      ["agent", "interrupt", input.sessionId],
      `Interrupt worker ${input.sessionId}`,
    );

  const resolveRun: AgentMeshService["Service"]["resolveRun"] = (input) => {
    const status = input.status ?? "done";
    const args = ["run", "end", input.runId, "--status", status];
    if (input.note !== undefined && input.note.trim().length > 0) {
      args.push("--note", input.note.trim());
    }
    return runMutationCli(args, `Resolve run ${input.runId}`);
  };

  const getBackgroundStatus: AgentMeshService["Service"]["getBackgroundStatus"] = Effect.fn(
    "AgentMeshService.getBackgroundStatus",
  )(function* () {
    const workersResult = yield* runCli(["agent", "list"]).pipe(
      Effect.catch((error) =>
        Effect.succeed({ unavailableReason: unavailableReasonFromError(error) }),
      ),
    );
    if ("unavailableReason" in workersResult) {
      return {
        available: false,
        unavailableReason: workersResult.unavailableReason,
        activeCount: 0,
        runningCount: 0,
        waitingCount: 0,
        busiest: null,
        summaryLine: null,
      } satisfies AgentMeshBackgroundStatus;
    }
    if (workersResult.code !== 0) {
      const stderr = workersResult.stderr.trim() || workersResult.stdout.trim();
      return {
        available: false,
        unavailableReason:
          stderr || `agentmesh exited with code ${String(workersResult.code)}.`,
        activeCount: 0,
        runningCount: 0,
        waitingCount: 0,
        busiest: null,
        summaryLine: null,
      } satisfies AgentMeshBackgroundStatus;
    }
    const workers = parseAgentMeshWorkersOutput(workersResult.stdout);
    const tracked: Array<AgentMeshTrackedAgent> = workers.map((worker) => ({
      id: worker.sessionId,
      run: worker.taskId ?? null,
      title: null,
      role: worker.role,
      status: normalizeAgentStatusKind(worker.status),
      updatedAt: null,
      endedAt: null,
      activity: worker.contextSummary ?? null,
    }));
    return {
      available: true,
      ...summarizeBackgroundWorkers(tracked),
    } satisfies AgentMeshBackgroundStatus;
  });

  const createRunWatcher: AgentMeshService["Service"]["createRunWatcher"] = (onWake, options) =>
    new RunWatcher(onWake, options);

  return AgentMeshService.of({
    listRuns,
    getRunDetail,
    steerWorker,
    interruptWorker,
    resolveRun,
    getBackgroundStatus,
    createRunWatcher,
  });
});

export const layer = Layer.effect(AgentMeshService, make).pipe(Layer.provide(ProcessRunner.layer));
