import {
  ApprovalError,
  type ApprovalItem,
  type ApprovalsListResult,
  type ApprovalsResolveInput,
  type ApprovalsResolveResult,
} from "@t3tools/contracts/approvals";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as AgentMeshService from "./AgentMeshService.ts";

function extractWorkflowQuestionMeta(request: unknown): {
  readonly title?: string;
  readonly summary?: string;
  readonly choices?: ReadonlyArray<string>;
} {
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return {};
  }
  const record = request as Record<string, unknown>;
  const title = typeof record.title === "string" && record.title.trim() ? record.title.trim() : undefined;
  const summary =
    typeof record.summary === "string" && record.summary.trim()
      ? record.summary.trim()
      : typeof record.description === "string" && record.description.trim()
        ? record.description.trim()
        : typeof record.prompt === "string" && record.prompt.trim()
          ? record.prompt.trim()
          : undefined;
  let choices: ReadonlyArray<string> | undefined;
  if (Array.isArray(record.choices)) {
    const parsed = record.choices
      .map((choice) => {
        if (typeof choice === "string") return choice.trim();
        if (typeof choice === "object" && choice !== null) {
          const entry = choice as Record<string, unknown>;
          if (typeof entry.value === "string") return entry.value.trim();
          if (typeof entry.label === "string") return entry.label.trim();
        }
        return "";
      })
      .filter((value) => value.length > 0);
    if (parsed.length > 0) choices = parsed;
  }
  return {
    ...(title !== undefined ? { title } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(choices !== undefined ? { choices } : {}),
  };
}

export class ApprovalQueueService extends Context.Service<
  ApprovalQueueService,
  {
    readonly list: Effect.Effect<ApprovalsListResult, ApprovalError>;
    readonly resolve: (
      input: ApprovalsResolveInput,
    ) => Effect.Effect<ApprovalsResolveResult, ApprovalError>;
  }
>()("saturn/agentMesh/ApprovalQueueService") {}

export const make = Effect.gen(function* () {
  const agentMesh = yield* AgentMeshService.AgentMeshService;
  const workflows = yield* Workflows.Workflows;
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;

  const list: ApprovalQueueService["Service"]["list"] = Effect.gen(function* () {
      const fetchedAt = DateTime.formatIso(yield* DateTime.now);
      const [meshResult, workflowQuestions, scheduledResult] = yield* Effect.all(
        [
          agentMesh.listRuns({ includeDone: false }).pipe(
            Effect.orElseSucceed(() => ({
              available: false,
              runs: [],
              fetchedAt,
            })),
          ),
          workflows.questions.pipe(Effect.orElseSucceed(() => [])),
          scheduledTasks.list().pipe(
            Effect.orElseSucceed(() => ({
              tasks: [],
            })),
          ),
        ],
        { concurrency: "unbounded" },
      );

      const items: Array<ApprovalItem> = [];

      for (const run of meshResult.runs) {
        if (run.status !== "waiting_user") continue;
        items.push({
          id: `agentmesh:${run.runId}`,
          source: "agentmesh",
          title: run.title,
          summary: run.note ?? `AgentMesh run ${run.runId} is waiting for your decision.`,
          project: run.project,
          runId: run.runId,
        });
      }

      for (const question of workflowQuestions) {
        const meta = extractWorkflowQuestionMeta(question.request);
        items.push({
          id: `workflow:${question.runId}:${question.name}`,
          source: "workflow",
          title: meta.title ?? `Workflow question: ${question.name}`,
          summary: meta.summary ?? `Workflow run ${question.runId} is awaiting an answer.`,
          runId: question.runId,
          questionName: question.name,
          ...(meta.choices !== undefined ? { choices: meta.choices } : {}),
          createdAt: question.askedAt,
        });
      }

      for (const task of scheduledResult.tasks) {
        // Disabled drafts (especially MCP/agent-created or never-run drafts) await human approval.
        if (task.enabled) continue;
        if (task.creationSource !== "mcp" && task.lastRunAt !== null) continue;
        items.push({
          id: `scheduled_task:${task.id}`,
          source: "scheduled_task",
          title: task.title,
          summary: task.prompt,
          taskId: task.id,
          createdAt: task.createdAt,
        });
      }

      return {
        items,
        fetchedAt,
      } satisfies ApprovalsListResult;
    }).pipe(Effect.withSpan("ApprovalQueueService.list"));

  const resolve: ApprovalQueueService["Service"]["resolve"] = Effect.fn(
    "ApprovalQueueService.resolve",
  )(function* (input) {
    switch (input.source) {
      case "agentmesh": {
        const runId = input.runId ?? input.id.replace(/^agentmesh:/, "");
        if (input.action === "reply") {
          const message = input.message?.trim();
          if (!message) {
            return yield* new ApprovalError({
              message: "Reply message is required for AgentMesh runs.",
            });
          }
          if (input.sessionId) {
            return yield* agentMesh
              .steerWorker({ sessionId: input.sessionId, message })
              .pipe(
                Effect.mapError(
                  (cause) => new ApprovalError({ message: cause.message, cause }),
                ),
              );
          }
          const detail = yield* agentMesh
            .getRunDetail({ runId })
            .pipe(
              Effect.mapError((cause) => new ApprovalError({ message: cause.message, cause })),
            );
          const targetWorker =
            detail.workers.find((worker) => worker.role === "orchestrator") ?? detail.workers[0];
          if (targetWorker) {
            return yield* agentMesh
              .steerWorker({ sessionId: targetWorker.sessionId, message })
              .pipe(
                Effect.mapError(
                  (cause) => new ApprovalError({ message: cause.message, cause }),
                ),
              );
          }
          return yield* agentMesh
            .resolveRun({ runId, status: "paused", note: message })
            .pipe(
              Effect.mapError((cause) => new ApprovalError({ message: cause.message, cause })),
            );
        }

        const status = input.action === "approve" ? "done" : "cancelled";
        return yield* agentMesh
          .resolveRun({
            runId,
            status,
            ...(input.message !== undefined ? { note: input.message } : {}),
          })
          .pipe(
            Effect.mapError((cause) => new ApprovalError({ message: cause.message, cause })),
          );
      }

      case "workflow": {
        const runId = input.runId;
        const questionName = input.questionName;
        if (!runId || !questionName) {
          return yield* new ApprovalError({
            message: "Workflow runId and questionName are required to resolve a workflow approval.",
          });
        }
        const choice =
          input.action === "approve"
            ? "approve"
            : input.action === "reject"
              ? "reject"
              : (input.message?.trim() || "reply");
        yield* workflows
          .answer(runId, questionName, {
            choice,
            ...(input.message?.trim() ? { reason: input.message.trim() } : {}),
          })
          .pipe(
            Effect.mapError(
              (cause) => new ApprovalError({ message: cause.message, cause }),
            ),
          );
        return {
          ok: true,
          output: `Answered workflow question ${questionName} with "${choice}".`,
        } satisfies ApprovalsResolveResult;
      }

      case "scheduled_task": {
        const taskId = input.taskId ?? input.id.replace(/^scheduled_task:/, "");
        if (input.action === "approve") {
          yield* scheduledTasks
            .setEnabled({ id: ScheduledTaskId.make(taskId), enabled: true })
            .pipe(
              Effect.mapError(
                (cause) => new ApprovalError({ message: cause.message, cause }),
              ),
            );
          return {
            ok: true,
            output: `Enabled scheduled task ${taskId}.`,
          } satisfies ApprovalsResolveResult;
        }
        if (input.action === "reject") {
          yield* scheduledTasks
            .delete({ id: ScheduledTaskId.make(taskId) })
            .pipe(
              Effect.mapError(
                (cause) => new ApprovalError({ message: cause.message, cause }),
              ),
            );
          return {
            ok: true,
            output: `Deleted draft scheduled task ${taskId}.`,
          } satisfies ApprovalsResolveResult;
        }
        return {
          ok: true,
          output: `Noted comment on scheduled task ${taskId}.`,
        } satisfies ApprovalsResolveResult;
      }
    }
  });

  return ApprovalQueueService.of({
    list,
    resolve,
  });
});

export const layer = Layer.effect(ApprovalQueueService, make);
