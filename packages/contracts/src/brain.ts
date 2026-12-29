import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const BrainSyncInstructionsInput = Schema.Struct({
  workspaceRoot: TrimmedNonEmptyString,
  content: Schema.String,
  departments: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type BrainSyncInstructionsInput = typeof BrainSyncInstructionsInput.Type;

export const BrainSyncInstructionsResult = Schema.Struct({
  workspaceRoot: Schema.String,
  writtenFiles: Schema.Array(Schema.String),
  createdDepartments: Schema.Array(Schema.String),
});
export type BrainSyncInstructionsResult = typeof BrainSyncInstructionsResult.Type;

export const BrainSaveSkillScope = Schema.Literals(["workspace", "global"]);
export type BrainSaveSkillScope = typeof BrainSaveSkillScope.Type;

export const BrainSaveSkillInput = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  instructions: TrimmedNonEmptyString,
  scope: BrainSaveSkillScope,
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
});
export type BrainSaveSkillInput = typeof BrainSaveSkillInput.Type;

export const BrainSaveSkillResult = Schema.Struct({
  path: Schema.String,
  slug: Schema.String,
  scope: BrainSaveSkillScope,
});
export type BrainSaveSkillResult = typeof BrainSaveSkillResult.Type;

export class BrainError extends Schema.TaggedError<BrainError>()("BrainError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
