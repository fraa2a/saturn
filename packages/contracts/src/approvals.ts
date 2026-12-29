import * as Schema from "effect/Schema";
import { AgentMeshGate } from "./agentMesh.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ApprovalSource = Schema.Literals(["agentmesh", "workflow", "scheduled_task"]);
export type ApprovalSource = typeof ApprovalSource.Type;

export const ApprovalDecisionAction = Schema.Literals(["approve", "reject", "reply"]);
export type ApprovalDecisionAction = typeof ApprovalDecisionAction.Type;

export const ApprovalItem = Schema.Struct({
  id: Schema.String,
  source: ApprovalSource,
  title: Schema.String,
  summary: Schema.String,
  project: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  questionName: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  gate: Schema.optional(AgentMeshGate),
  /** Whether a reply can reach the lead of an AgentMesh run. */
  canReply: Schema.optional(Schema.Boolean),
  choices: Schema.optional(Schema.Array(Schema.String)),
  createdAt: Schema.optional(Schema.String),
});
export type ApprovalItem = typeof ApprovalItem.Type;

export const ApprovalsListInput = Schema.Struct({});
export type ApprovalsListInput = typeof ApprovalsListInput.Type;

export const ApprovalsListResult = Schema.Struct({
  items: Schema.Array(ApprovalItem),
  fetchedAt: Schema.String,
});
export type ApprovalsListResult = typeof ApprovalsListResult.Type;

export const ApprovalsResolveInput = Schema.Struct({
  source: ApprovalSource,
  id: TrimmedNonEmptyString,
  action: ApprovalDecisionAction,
  /** A workflow question's own choice; `message` is then the reason. */
  choice: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  questionName: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
});
export type ApprovalsResolveInput = typeof ApprovalsResolveInput.Type;

export const ApprovalsResolveResult = Schema.Struct({
  ok: Schema.Boolean,
  output: Schema.String,
});
export type ApprovalsResolveResult = typeof ApprovalsResolveResult.Type;

export class ApprovalError extends Schema.TaggedError<ApprovalError>()("ApprovalError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
