import { createAgentMeshEnvironmentAtoms } from "@t3tools/client-runtime/state/agent-mesh";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";
import { usePrimaryEnvironmentId } from "./environments";
import { useEnvironmentQuery } from "./query";

const agentMeshEnvironment = createAgentMeshEnvironmentAtoms(connectionAtomRuntime);

/**
 * Whether AgentMesh is installed on the primary environment, or null while that is unknown.
 * An environment that cannot answer counts as not having it.
 */
export function useAgentMeshInstalled(): boolean | null {
  const environmentId = usePrimaryEnvironmentId();
  const status = useEnvironmentQuery(
    environmentId === null ? null : agentMeshEnvironment.status({ environmentId, input: {} }),
  );
  if (status.data !== null) return status.data.installed;
  return status.error === null ? null : false;
}

export const agentMeshRunsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "saturn.agentMesh.listRuns",
  tag: WS_METHODS.agentMeshListRuns,
  staleTimeMs: 5_000,
  refreshIntervalMs: 10_000,
});

export const agentMeshRunDetailQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "saturn.agentMesh.getRunDetail",
  tag: WS_METHODS.agentMeshGetRunDetail,
  staleTimeMs: 4_000,
  refreshIntervalMs: 8_000,
});

export const agentMeshSteerWorkerCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.agentMesh.steerWorker",
  tag: WS_METHODS.agentMeshSteerWorker,
});

export const agentMeshInterruptWorkerCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.agentMesh.interruptWorker",
  tag: WS_METHODS.agentMeshInterruptWorker,
});

export const agentMeshMarkRunDoneCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.agentMesh.markRunDone",
  tag: WS_METHODS.agentMeshMarkRunDone,
});

export const agentMeshSetRunStatusCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.agentMesh.setRunStatus",
  tag: WS_METHODS.agentMeshSetRunStatus,
});

export const agentMeshCheckWatchdogCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.agentMesh.checkWatchdog",
  tag: WS_METHODS.agentMeshCheckWatchdog,
});

export const approvalsListQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "saturn.approvals.list",
  tag: WS_METHODS.approvalsList,
  staleTimeMs: 5_000,
  refreshIntervalMs: 10_000,
});

export const approvalsResolveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.approvals.resolve",
  tag: WS_METHODS.approvalsResolve,
});

export const brainConfigQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "saturn.brain.getConfig",
  tag: WS_METHODS.brainGetConfig,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
});

export const brainSetVaultPathCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.brain.setVaultPath",
  tag: WS_METHODS.brainSetVaultPath,
});

export const brainSyncCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.brain.sync",
  tag: WS_METHODS.brainSync,
});

export const brainSaveAsSkillCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.brain.saveAsSkill",
  tag: WS_METHODS.brainSaveAsSkill,
});
