import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The task statuses the AgentMesh CLI writes. */
export const AgentMeshRunStatus = Schema.Literals([
  "pending",
  "running",
  "paused",
  "waiting_user",
  "waiting_quota",
  "review",
  "approved",
  "done",
  "failed",
  "cancelled",
]);
export type AgentMeshRunStatus = typeof AgentMeshRunStatus.Type;

/** The worker statuses `agentmesh feed` reports. */
export const AgentMeshWorkerStatus = Schema.Literals([
  "waiting",
  "running",
  "idle",
  "failed",
  "interrupted",
]);
export type AgentMeshWorkerStatus = typeof AgentMeshWorkerStatus.Type;

export const AgentMeshWorker = Schema.Struct({
  sessionId: Schema.String,
  provider: Schema.String,
  role: Schema.String,
  status: AgentMeshWorkerStatus,
  title: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  contextTokens: Schema.optional(Schema.Number),
  contextWindow: Schema.optional(Schema.Number),
  activity: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type AgentMeshWorker = typeof AgentMeshWorker.Type;

/** The completion checks Saturn runs in the background for "mark done". */
export const AgentMeshGate = Schema.Struct({
  state: Schema.Literals(["running", "passed", "failed"]),
  output: Schema.String,
  startedAt: Schema.String,
});
export type AgentMeshGate = typeof AgentMeshGate.Type;

export const AgentMeshRun = Schema.Struct({
  runId: Schema.String,
  project: Schema.String,
  title: Schema.String,
  status: AgentMeshRunStatus,
  orchestrator: Schema.NullOr(Schema.String),
  orchestratorState: Schema.NullOr(Schema.String),
  note: Schema.optional(Schema.String),
  gate: Schema.optional(AgentMeshGate),
});
export type AgentMeshRun = typeof AgentMeshRun.Type;

export const AgentMeshGetStatusInput = Schema.Struct({});
export type AgentMeshGetStatusInput = typeof AgentMeshGetStatusInput.Type;

export const AgentMeshStatus = Schema.Struct({
  installed: Schema.Boolean,
});
export type AgentMeshStatus = typeof AgentMeshStatus.Type;

export const AgentMeshListRunsInput = Schema.Struct({
  includeDone: Schema.optional(Schema.Boolean),
});
export type AgentMeshListRunsInput = typeof AgentMeshListRunsInput.Type;

export const AgentMeshListRunsResult = Schema.Struct({
  runs: Schema.Array(AgentMeshRun),
  fetchedAt: Schema.String,
});
export type AgentMeshListRunsResult = typeof AgentMeshListRunsResult.Type;

export const AgentMeshGetRunDetailInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
});
export type AgentMeshGetRunDetailInput = typeof AgentMeshGetRunDetailInput.Type;

export const AgentMeshGetRunDetailResult = Schema.Struct({
  run: Schema.NullOr(AgentMeshRun),
  /** The text of `agentmesh run show`. */
  report: Schema.String,
  workers: Schema.Array(AgentMeshWorker),
});
export type AgentMeshGetRunDetailResult = typeof AgentMeshGetRunDetailResult.Type;

export const AgentMeshSteerWorkerInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
});
export type AgentMeshSteerWorkerInput = typeof AgentMeshSteerWorkerInput.Type;

export const AgentMeshInterruptWorkerInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
});
export type AgentMeshInterruptWorkerInput = typeof AgentMeshInterruptWorkerInput.Type;

export const AgentMeshMarkRunDoneInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
  skipGate: Schema.optional(Schema.Boolean),
});
export type AgentMeshMarkRunDoneInput = typeof AgentMeshMarkRunDoneInput.Type;

export const AgentMeshSetRunStatusValue = Schema.Literals([
  "running",
  "waiting_user",
  "waiting_quota",
  "paused",
]);
export type AgentMeshSetRunStatusValue = typeof AgentMeshSetRunStatusValue.Type;

export const AgentMeshSetRunStatusInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
  status: AgentMeshSetRunStatusValue,
  reason: Schema.optional(Schema.String),
});
export type AgentMeshSetRunStatusInput = typeof AgentMeshSetRunStatusInput.Type;

export const AgentMeshCheckWatchdogInput = Schema.Struct({});
export type AgentMeshCheckWatchdogInput = typeof AgentMeshCheckWatchdogInput.Type;

export const AgentMeshActionResult = Schema.Struct({
  ok: Schema.Boolean,
  output: Schema.String,
});
export type AgentMeshActionResult = typeof AgentMeshActionResult.Type;

export class AgentMeshError extends Schema.TaggedError<AgentMeshError>()("AgentMeshError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
