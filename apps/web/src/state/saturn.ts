import { createAgentMeshEnvironmentAtoms } from "@t3tools/client-runtime/state/agent-mesh";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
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

export const agentMeshRunsQuery = agentMeshEnvironment.runs;
export const agentMeshRunDetailQuery = agentMeshEnvironment.runDetail;
export const agentMeshSteerWorkerCommand = agentMeshEnvironment.steerWorker;
export const agentMeshInterruptWorkerCommand = agentMeshEnvironment.interruptWorker;
export const agentMeshMarkRunDoneCommand = agentMeshEnvironment.markRunDone;
export const agentMeshSetRunStatusCommand = agentMeshEnvironment.setRunStatus;
export const agentMeshCheckWatchdogCommand = agentMeshEnvironment.checkWatchdog;
export const approvalsListQuery = agentMeshEnvironment.approvals;
export const approvalsResolveCommand = agentMeshEnvironment.resolveApproval;
export const brainConfigQuery = agentMeshEnvironment.brainConfig;
export const brainSetVaultPathCommand = agentMeshEnvironment.brainSetVaultPath;
export const brainSyncCommand = agentMeshEnvironment.brainSync;

export const brainSaveAsSkillCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "saturn.brain.saveAsSkill",
  tag: WS_METHODS.brainSaveAsSkill,
});
