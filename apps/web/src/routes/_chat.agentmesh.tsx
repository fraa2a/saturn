import { createFileRoute } from "@tanstack/react-router";

import { AgentMeshPage } from "../components/agentmesh/AgentMeshPage";

export interface AgentMeshSearch {
  readonly tab?: "runs" | "approvals" | undefined;
  readonly run?: string | undefined;
}

export const Route = createFileRoute("/_chat/agentmesh")({
  validateSearch: (raw: Record<string, unknown>): AgentMeshSearch => ({
    tab: raw.tab === "approvals" ? "approvals" : raw.tab === "runs" ? "runs" : undefined,
    run: typeof raw.run === "string" && raw.run !== "" ? raw.run : undefined,
  }),
  component: AgentMeshPage,
});
