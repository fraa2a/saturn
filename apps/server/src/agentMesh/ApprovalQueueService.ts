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
  const title =
    typeof record.title === "string" && record.title.trim() ? record.title.trim() : undefined;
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
>()("t3/agentMesh/ApprovalQueueService") {}

export const make = Effect.gen(function* () {
  const agentMesh = yield* AgentMeshService.AgentMeshService;
  const workflows = yield* Workflows.Workflows;
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;

  const list: ApprovalQueueService["Service"]["list"] = Effect.gen(function* () {
    const fetchedAt = DateTime.formatIso(yield* DateTime.now);
    const [meshRuns, workflowQuestions, scheduledResult] = yield* Effect.all(
      [
        agentMesh.status.pipe(
          Effect.flatMap(({ installed }) =>
            installed
              ? agentMesh.listRuns({}).pipe(Effect.map(({ runs }) => runs))
              : Effect.succeed([]),
          ),
          Effect.orElseSucceed(() => []),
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

    for (const run of meshRuns) {
      if (run.status !== "waiting_user") continue;
      items.push({
        id: `agentmesh:${run.runId}`,
        source: "agentmesh",
        title: run.title,
        summary: run.note ?? `AgentMesh run ${run.runId} is waiting for your decision.`,
        project: run.project,
        runId: run.runId,
        // An attached lead is someone's own chat, which AgentMesh cannot resume.
        canReply: run.orchestrator !== null && run.orchestratorState !== "attached",
        ...(run.gate ? { gate: run.gate } : {}),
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
      // Only a task an agent drafted and nobody has turned on yet awaits approval.
      if (task.enabled || task.creationSource !== "mcp" || task.lastRunAt !== null) continue;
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
    const toApprovalError = (cause: { readonly message: string }) =>
      new ApprovalError({ message: cause.message, cause });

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
          return yield* agentMesh
            .steerOrchestrator({ runId, message })
            .pipe(Effect.mapError(toApprovalError));
        }
        if (input.action === "approve") {
          return yield* agentMesh.markRunDone({ runId }).pipe(Effect.mapError(toApprovalError));
        }
        return yield* agentMesh
          .cancelRun({ runId, note: input.message })
          .pipe(Effect.mapError(toApprovalError));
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
          input.choice ?? (input.action === "reply" ? input.message?.trim() : input.action);
        if (!choice) {
          return yield* new ApprovalError({ message: "An answer is required." });
        }
        yield* workflows
          .answer(runId, questionName, {
            choice,
            ...(input.message?.trim() ? { reason: input.message.trim() } : {}),
          })
          .pipe(Effect.mapError(toApprovalError));
        return {
          ok: true,
          output: `Answered workflow question ${questionName} with "${choice}".`,
        } satisfies ApprovalsResolveResult;
      }

      case "scheduled_task": {
        const taskId = input.taskId ?? input.id.replace(/^scheduled_task:/, "");
        const id = ScheduledTaskId.make(taskId);
        if (input.action === "approve") {
          yield* scheduledTasks
            .setEnabled({ id, enabled: true })
            .pipe(Effect.mapError(toApprovalError));
          return { ok: true, output: `Enabled scheduled task ${taskId}.` };
        }
        if (input.action === "reject") {
          yield* scheduledTasks.delete({ id }).pipe(Effect.mapError(toApprovalError));
          return { ok: true, output: `Deleted draft scheduled task ${taskId}.` };
        }
        return yield* new ApprovalError({ message: "A scheduled task draft takes no reply." });
      }
    }
  });

  return ApprovalQueueService.of({
    list,
    resolve,
  });
});

export const layer = Layer.effect(ApprovalQueueService, make);
