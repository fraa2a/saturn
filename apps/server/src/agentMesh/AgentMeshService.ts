import {
  AgentMeshError,
  AgentMeshRunStatus,
  AgentMeshWorkerStatus,
  type AgentMeshActionResult,
  type AgentMeshCheckWatchdogInput,
  type AgentMeshGate,
  type AgentMeshGetRunDetailInput,
  type AgentMeshGetRunDetailResult,
  type AgentMeshInterruptWorkerInput,
  type AgentMeshListRunsInput,
  type AgentMeshListRunsResult,
  type AgentMeshMarkRunDoneInput,
  type AgentMeshRun,
  type AgentMeshSetRunStatusInput,
  type AgentMeshStatus,
  type AgentMeshSteerWorkerInput,
  type AgentMeshWorker,
} from "@t3tools/contracts/agentMesh";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";

const AGENTMESH_COMMAND = "agentmesh";
const CLI_TIMEOUT = Duration.seconds(30);
// The completion gate runs the project's build, its tests and a reviewer agent.
const GATE_TIMEOUT = Duration.hours(4);

const isRunStatus = Schema.is(AgentMeshRunStatus);
const isWorkerStatus = Schema.is(AgentMeshWorkerStatus);

// `agentmesh run list`: "<id> [<status>] <project>: <title> | <provider/model> [<session status>]"
const RUN_LINE = /^(t-\S+) \[([^\]]+)\] ([^:]+): (.*) \| (?:no orchestrator|(.+) \[([^\]]+)\])\s*$/;

export function parseAgentMeshRunsOutput(stdout: string): Array<AgentMeshRun> {
  const runs: Array<AgentMeshRun> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = RUN_LINE.exec(line);
    if (match) {
      const status = match[2]!;
      runs.push({
        runId: match[1]!,
        status: isRunStatus(status) ? status : "pending",
        project: match[3]!,
        title: match[4]!,
        orchestrator: match[5] ?? null,
        orchestratorState: match[6] ?? null,
      });
      continue;
    }
    // Anything else under a run is its latest note, which may span lines.
    const run = runs.at(-1);
    const text = line.trim();
    if (run && text) {
      runs[runs.length - 1] = { ...run, note: run.note ? `${run.note}\n${text}` : text };
    }
  }
  return runs;
}

const Text = Schema.optional(Schema.NullOr(Schema.String));
const Count = Schema.optional(Schema.NullOr(Schema.Number));
const decodeFeedLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("agents"),
      agents: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          provider: Schema.String,
          role: Schema.String,
          status: Schema.String,
          title: Text,
          model: Text,
          branch: Text,
          activity: Text,
          error: Text,
          context_tokens: Count,
          context_window: Count,
        }),
      ),
    }),
  ),
);

/** The workers in `agentmesh feed` output, or null when it has no agents message. */
export function parseAgentMeshFeed(stdout: string): Array<AgentMeshWorker> | null {
  for (const line of stdout.split(/\r?\n/)) {
    const message = decodeFeedLine(line);
    if (Option.isNone(message)) continue;
    return message.value.agents.flatMap((agent): Array<AgentMeshWorker> => {
      if (!isWorkerStatus(agent.status)) return [];
      return [
        {
          sessionId: agent.id,
          provider: agent.provider,
          role: agent.role,
          status: agent.status,
          ...(agent.title ? { title: agent.title } : {}),
          ...(agent.model ? { model: agent.model } : {}),
          ...(agent.branch ? { branch: agent.branch } : {}),
          ...(agent.activity ? { activity: agent.activity } : {}),
          ...(agent.error ? { error: agent.error } : {}),
          ...(agent.context_tokens ? { contextTokens: agent.context_tokens } : {}),
          ...(agent.context_window ? { contextWindow: agent.context_window } : {}),
        },
      ];
    });
  }
  return null;
}

function describeRunError(error: ProcessRunner.ProcessRunError): string {
  if (error._tag === "ProcessSpawnError") return "AgentMesh CLI is not installed or not on PATH.";
  if (error._tag === "ProcessTimeoutError") return "AgentMesh CLI timed out.";
  return error.message;
}

function cliOutput(result: ProcessRunner.ProcessRunOutput): string {
  const text = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
  // A crash prints a Python traceback, of which only the last line says why.
  return text.includes("Traceback (most recent call last)")
    ? text.slice(text.lastIndexOf("\n") + 1)
    : text;
}

export class AgentMeshService extends Context.Service<
  AgentMeshService,
  {
    /** Whether the AgentMesh CLI runs on this machine. Cached for a minute. */
    readonly status: Effect.Effect<AgentMeshStatus>;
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
    /** Sends a message to the run's lead. Fails for a lead AgentMesh cannot resume. */
    readonly steerOrchestrator: (input: {
      readonly runId: string;
      readonly message: string;
    }) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    /**
     * With `skipGate` closes the run at once. Otherwise starts the completion gate in the
     * background and returns; the outcome shows as the run's `gate`.
     */
    readonly markRunDone: (
      input: AgentMeshMarkRunDoneInput,
    ) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    readonly cancelRun: (input: {
      readonly runId: string;
      readonly note?: string | undefined;
    }) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    readonly setRunStatus: (
      input: AgentMeshSetRunStatusInput,
    ) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
    readonly checkWatchdog: (
      input: AgentMeshCheckWatchdogInput,
    ) => Effect.Effect<AgentMeshActionResult, AgentMeshError>;
  }
>()("t3/agentMesh/AgentMeshService") {}

export const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const scope = yield* Effect.scope;
  const gates = yield* Ref.make<ReadonlyMap<string, AgentMeshGate>>(new Map());

  const runCli = (args: ReadonlyArray<string>, timeout = CLI_TIMEOUT) =>
    runner.run({
      command: AGENTMESH_COMMAND,
      args,
      // `feed` polls until stdin closes, and nothing here ever answers a prompt.
      stdin: "",
      timeout,
      outputMode: "truncate",
      maxOutputBytes: 2 * 1024 * 1024,
    });

  /** Runs a command and fails with what the CLI printed when it exits non-zero. */
  const runChecked = (args: ReadonlyArray<string>, label: string) =>
    runCli(args).pipe(
      Effect.mapError(
        (cause) =>
          new AgentMeshError({ message: `${label} failed: ${describeRunError(cause)}`, cause }),
      ),
      Effect.filterOrFail(
        (result) => result.code === 0,
        (result) =>
          new AgentMeshError({
            message: cliOutput(result) || `${label} failed with exit code ${result.code}.`,
          }),
      ),
    );

  const runAction = (args: ReadonlyArray<string>, label: string) =>
    runChecked(args, label).pipe(
      Effect.map((result): AgentMeshActionResult => ({
        ok: true,
        output: cliOutput(result) || `${label} completed.`,
      })),
    );

  const installed = yield* Effect.cachedWithTTL(
    runCli(["--version"]).pipe(
      Effect.map((result) => result.code === 0),
      Effect.orElseSucceed(() => false),
    ),
    "1 minute",
  );
  const status: AgentMeshService["Service"]["status"] = Effect.map(installed, (value) => ({
    installed: value,
  }));

  const listRuns: AgentMeshService["Service"]["listRuns"] = Effect.fn("AgentMeshService.listRuns")(
    function* (input) {
      const fetchedAt = DateTime.formatIso(yield* DateTime.now);
      const result = yield* runChecked(
        input.includeDone ? ["run", "list", "--all"] : ["run", "list"],
        "Listing runs",
      );
      const current = yield* Ref.get(gates);
      const runs = parseAgentMeshRunsOutput(result.stdout).map((run) => {
        const gate = current.get(run.runId);
        return gate ? { ...run, gate } : run;
      });
      return { runs, fetchedAt };
    },
  );

  const getRunDetail: AgentMeshService["Service"]["getRunDetail"] = Effect.fn(
    "AgentMeshService.getRunDetail",
  )(function* (input) {
    const [show, list, feed] = yield* Effect.all(
      [
        runChecked(["run", "show", input.runId], "Reading the run"),
        listRuns({ includeDone: true }),
        runChecked(["feed", "--run", input.runId], "Reading the workers"),
      ],
      { concurrency: "unbounded" },
    );
    const workers = parseAgentMeshFeed(feed.stdout);
    if (workers === null) {
      return yield* new AgentMeshError({ message: "AgentMesh reported no worker list." });
    }
    return {
      run: list.runs.find((run) => run.runId === input.runId) ?? null,
      report: show.stdout.trim(),
      workers,
    };
  });

  const steerWorker: AgentMeshService["Service"]["steerWorker"] = (input) =>
    runAction(
      // "--" keeps a message that starts with a dash from being read as an option.
      ["agent", "say", "--as", "saturn", "--", input.sessionId, input.message],
      `Steering ${input.sessionId}`,
    );

  const interruptWorker: AgentMeshService["Service"]["interruptWorker"] = (input) =>
    runAction(["agent", "interrupt", input.sessionId], `Interrupting ${input.sessionId}`);

  const steerOrchestrator: AgentMeshService["Service"]["steerOrchestrator"] = Effect.fn(
    "AgentMeshService.steerOrchestrator",
  )(function* (input) {
    const result = yield* runChecked(["agent", "list"], "Finding the lead agent");
    // `agent list` is oldest first: "<id> <provider>/<role> [<status>] task <task> ..."
    const sessionId = result.stdout.split(/\r?\n/).reduce<string | null>((found, line) => {
      const match = /^(\S+) \S+\/orchestrator \[[^\]]+\] task (\S+)/.exec(line);
      return match && match[2] === input.runId ? match[1]! : found;
    }, null);
    if (sessionId === null) {
      return yield* new AgentMeshError({ message: `Run ${input.runId} has no lead agent.` });
    }
    return yield* steerWorker({ sessionId, message: input.message });
  });

  const setGate = (runId: string, gate: AgentMeshGate | null) =>
    Ref.update(gates, (current) => {
      const next = new Map(current);
      if (gate === null) next.delete(runId);
      else next.set(runId, gate);
      return next;
    });

  const markRunDone: AgentMeshService["Service"]["markRunDone"] = Effect.fn(
    "AgentMeshService.markRunDone",
  )(function* (input) {
    const { runId } = input;
    const label = `Closing run ${runId}`;
    if (input.skipGate === true) {
      const result = yield* runAction(["run", "done", runId, "--skip-gate"], label);
      yield* setGate(runId, null);
      return result;
    }
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const started = yield* Ref.modify(gates, (current) =>
      current.get(runId)?.state === "running"
        ? [false, current]
        : [true, new Map(current).set(runId, { state: "running", output: "", startedAt })],
    );
    if (started) {
      yield* runCli(["run", "done", runId], GATE_TIMEOUT).pipe(
        Effect.match({
          onFailure: (error): AgentMeshGate => ({
            state: "failed",
            output: describeRunError(error),
            startedAt,
          }),
          onSuccess: (result): AgentMeshGate => ({
            state: result.code === 0 ? "passed" : "failed",
            output: cliOutput(result),
            startedAt,
          }),
        }),
        Effect.flatMap((gate) => setGate(runId, gate)),
        Effect.forkIn(scope),
      );
    }
    return {
      ok: true,
      output: started
        ? "Running the completion checks."
        : "The completion checks are already running.",
    };
  });

  const cancelRun: AgentMeshService["Service"]["cancelRun"] = (input) => {
    const note = input.note?.trim();
    return runAction(
      ["run", "end", input.runId, "--status", "cancelled", ...(note ? ["--note", note] : [])],
      `Cancelling run ${input.runId}`,
    );
  };

  const setRunStatus: AgentMeshService["Service"]["setRunStatus"] = (input) => {
    const reason = input.reason?.trim();
    return runAction(
      ["run", "status", input.runId, input.status, ...(reason ? ["--reason", reason] : [])],
      `Setting run ${input.runId} to ${input.status}`,
    );
  };

  const checkWatchdog: AgentMeshService["Service"]["checkWatchdog"] = (_input) =>
    runAction(["watchdog", "check"], "Checking for stalled agents");

  return AgentMeshService.of({
    status,
    listRuns,
    getRunDetail,
    steerWorker,
    interruptWorker,
    steerOrchestrator,
    markRunDone,
    cancelRun,
    setRunStatus,
    checkWatchdog,
  });
});

export const layer = Layer.effect(AgentMeshService, make).pipe(Layer.provide(ProcessRunner.layer));
