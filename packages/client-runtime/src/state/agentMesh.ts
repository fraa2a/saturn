import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createAgentMeshEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Whether the AgentMesh CLI is installed on the environment's machine. */
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:agent-mesh:status",
      tag: WS_METHODS.agentMeshGetStatus,
      staleTimeMs: 60_000,
    }),
  };
}
