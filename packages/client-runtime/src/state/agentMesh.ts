import type { ApprovalItem, ApprovalsResolveInput } from "@t3tools/contracts/approvals";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** The answer to one item of the approval queue; an approval unless `answer` says otherwise. */
export function approvalResolveInput(
  item: ApprovalItem,
  answer: Partial<ApprovalsResolveInput> = {},
): ApprovalsResolveInput {
  return {
    source: item.source,
    id: item.id,
    action: "approve",
    runId: item.runId,
    questionName: item.questionName,
    taskId: item.taskId,
    ...answer,
  };
}

export function createAgentMeshEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  /** Whether the AgentMesh CLI is installed on the environment's machine. */
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-mesh:status",
    tag: WS_METHODS.agentMeshGetStatus,
    staleTimeMs: 60_000,
  });
  const approvals = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-mesh:approvals",
    tag: WS_METHODS.approvalsList,
    staleTimeMs: 5_000,
    refreshIntervalMs: 10_000,
  });

  // Both are keyed by a JSON array of environment ids, to read several environments as one.
  const installedAcross = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: status({ environmentId, input: {} }),
    }));
    return Atom.make((get) => {
      const results = sources.map(({ environmentId, atom }) => ({
        environmentId,
        result: get(atom),
      }));
      return {
        // An environment that cannot answer counts as not having it.
        installed: results.flatMap(({ environmentId, result }) =>
          AsyncResult.isSuccess(result) && result.value.installed ? [environmentId] : [],
        ),
        checking: results.some(({ result }) => AsyncResult.isInitial(result)),
      };
    }).pipe(Atom.withLabel(`environment-data:agent-mesh:installed-across:${environmentIdsKey}`));
  });
  const pendingApprovalsAcross = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) =>
      approvals({ environmentId, input: {} }),
    );
    return Atom.make((get) =>
      sources.reduce((count, atom) => {
        const result = AsyncResult.value(get(atom));
        return count + (result._tag === "Some" ? result.value.items.length : 0);
      }, 0),
    ).pipe(Atom.withLabel(`environment-data:agent-mesh:pending-across:${environmentIdsKey}`));
  });

  return {
    status,
    installedAcross,
    approvals,
    pendingApprovalsAcross,
    runs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:agent-mesh:runs",
      tag: WS_METHODS.agentMeshListRuns,
      staleTimeMs: 5_000,
      refreshIntervalMs: 10_000,
    }),
    runDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:agent-mesh:run-detail",
      tag: WS_METHODS.agentMeshGetRunDetail,
      staleTimeMs: 4_000,
      refreshIntervalMs: 8_000,
    }),
    steerWorker: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:steer-worker",
      tag: WS_METHODS.agentMeshSteerWorker,
    }),
    interruptWorker: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:interrupt-worker",
      tag: WS_METHODS.agentMeshInterruptWorker,
    }),
    markRunDone: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:mark-run-done",
      tag: WS_METHODS.agentMeshMarkRunDone,
    }),
    setRunStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:set-run-status",
      tag: WS_METHODS.agentMeshSetRunStatus,
    }),
    checkWatchdog: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:check-watchdog",
      tag: WS_METHODS.agentMeshCheckWatchdog,
    }),
    resolveApproval: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:resolve-approval",
      tag: WS_METHODS.approvalsResolve,
    }),
    brainConfig: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:agent-mesh:brain-config",
      tag: WS_METHODS.brainGetConfig,
      staleTimeMs: 5_000,
      refreshIntervalMs: 15_000,
    }),
    brainSetVaultPath: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:brain-set-vault-path",
      tag: WS_METHODS.brainSetVaultPath,
    }),
    brainSync: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-mesh:brain-sync",
      tag: WS_METHODS.brainSync,
    }),
  };
}
