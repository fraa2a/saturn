import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const AgentMeshRunStatus = Schema.Literals([
  "running",
  "waiting_user",
  "waiting_quota",
  "in_review",
  "paused",
  "done",
]);
export type AgentMeshRunStatus = typeof AgentMeshRunStatus.Type;

export const AgentMeshWorker = Schema.Struct({
  sessionId: Schema.String,
  provider: Schema.String,
  role: Schema.String,
  status: Schema.String,
  taskId: Schema.optional(Schema.String),
  contextSummary: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type AgentMeshWorker = typeof AgentMeshWorker.Type;

export const AgentMeshRun = Schema.Struct({
  runId: Schema.String,
  project: Schema.String,
  title: Schema.String,
  status: AgentMeshRunStatus,
  rawStatus: Schema.String,
  orchestrator: Schema.String,
  orchestratorState: Schema.String,
  note: Schema.optional(Schema.String),
});
export type AgentMeshRun = typeof AgentMeshRun.Type;

export const AgentMeshListRunsInput = Schema.Struct({
  includeDone: Schema.optional(Schema.Boolean),
});
export type AgentMeshListRunsInput = typeof AgentMeshListRunsInput.Type;

export const AgentMeshListRunsResult = Schema.Struct({
  available: Schema.Boolean,
  unavailableReason: Schema.optional(Schema.String),
  runs: Schema.Array(AgentMeshRun),
  fetchedAt: Schema.String,
});
export type AgentMeshListRunsResult = typeof AgentMeshListRunsResult.Type;

export const AgentMeshGetRunDetailInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
});
export type AgentMeshGetRunDetailInput = typeof AgentMeshGetRunDetailInput.Type;

export const AgentMeshGetRunDetailResult = Schema.Struct({
  available: Schema.Boolean,
  unavailableReason: Schema.optional(Schema.String),
  run: Schema.NullOr(AgentMeshRun),
  summaryText: Schema.String,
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

export const AgentMeshResolveRunStatus = Schema.Literals([
  "done",
  "paused",
  "failed",
  "cancelled",
]);
export type AgentMeshResolveRunStatus = typeof AgentMeshResolveRunStatus.Type;

export const AgentMeshResolveRunInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
  status: Schema.optional(AgentMeshResolveRunStatus),
  note: Schema.optional(Schema.String),
});
export type AgentMeshResolveRunInput = typeof AgentMeshResolveRunInput.Type;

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
