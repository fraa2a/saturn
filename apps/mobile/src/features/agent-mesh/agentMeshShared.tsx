import type { AgentMeshRunStatus, AgentMeshWorkerStatus } from "@t3tools/contracts/agentMesh";
import { msg, useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { WorkflowRunTone } from "@t3tools/client-runtime/workflows";
import { WORKFLOW_TONE_CLASS } from "../workflows/WorkflowsScreen";

export const RUN_STATUS = {
  pending: { label: msg("Pending"), tone: "quiet" },
  running: { label: msg("Running"), tone: "working" },
  paused: { label: msg("Paused"), tone: "quiet" },
  waiting_user: { label: msg("Needs you"), tone: "input" },
  waiting_quota: { label: msg("Waiting for quota"), tone: "input" },
  review: { label: msg("In review"), tone: "working" },
  approved: { label: msg("Approved"), tone: "done" },
  done: { label: msg("Done"), tone: "done" },
  failed: { label: msg("Failed"), tone: "failed" },
  cancelled: { label: msg("Cancelled"), tone: "quiet" },
} as const satisfies Record<AgentMeshRunStatus, { tone: WorkflowRunTone; label: unknown }>;

export const WORKER_STATUS = {
  waiting: { label: msg("Waiting"), tone: "input" },
  running: { label: msg("Running"), tone: "working" },
  idle: { label: msg("Idle"), tone: "quiet" },
  failed: { label: msg("Failed"), tone: "failed" },
  interrupted: { label: msg("Interrupted"), tone: "quiet" },
} as const satisfies Record<AgentMeshWorkerStatus, { tone: WorkflowRunTone; label: unknown }>;

export function RunStatusText({ status }: { readonly status: AgentMeshRunStatus }) {
  const m = useMessages();
  return (
    <Text className={cn("font-t3-medium text-xs", WORKFLOW_TONE_CLASS[RUN_STATUS[status].tone])}>
      {m(RUN_STATUS[status].label)}
    </Text>
  );
}
