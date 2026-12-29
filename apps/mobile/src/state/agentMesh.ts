import { useAtomValue } from "@effect/atom-react";
import { createAgentMeshEnvironmentAtoms } from "@t3tools/client-runtime/state/agent-mesh";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";

export const agentMeshEnvironment = createAgentMeshEnvironmentAtoms(connectionAtomRuntime);

/** The connected environments that have AgentMesh installed. */
export function useAgentMeshEnvironments() {
  const { environments, isReady } = useEnvironments();
  const connected = environments.filter(
    (environment) => environment.entry.enabled && environment.connection.phase === "connected",
  );
  const { installed, checking } = useAtomValue(
    agentMeshEnvironment.installedAcross(
      JSON.stringify(connected.map((environment) => environment.environmentId)),
    ),
  );
  return {
    environments: connected.filter((environment) => installed.includes(environment.environmentId)),
    connectedCount: connected.length,
    checking: checking || !isReady,
  };
}
