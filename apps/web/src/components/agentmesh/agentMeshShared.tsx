import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentMeshRunStatus, AgentMeshWorkerStatus } from "@t3tools/contracts/agentMesh";
import { msg, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { Badge } from "../ui/badge";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { toastManager } from "../ui/toast";

export const RUN_STATUS = {
  pending: { label: msg("Pending"), variant: "secondary" },
  running: { label: msg("Running"), variant: "info" },
  paused: { label: msg("Paused"), variant: "secondary" },
  waiting_user: { label: msg("Needs you"), variant: "warning" },
  waiting_quota: { label: msg("Waiting for quota"), variant: "warning" },
  review: { label: msg("In review"), variant: "info" },
  approved: { label: msg("Approved"), variant: "success" },
  done: { label: msg("Done"), variant: "success" },
  failed: { label: msg("Failed"), variant: "error" },
  cancelled: { label: msg("Cancelled"), variant: "secondary" },
} as const satisfies Record<AgentMeshRunStatus, unknown>;

export const WORKER_STATUS = {
  waiting: { label: msg("Waiting"), variant: "warning" },
  running: { label: msg("Running"), variant: "info" },
  idle: { label: msg("Idle"), variant: "secondary" },
  failed: { label: msg("Failed"), variant: "error" },
  interrupted: { label: msg("Interrupted"), variant: "secondary" },
} as const satisfies Record<AgentMeshWorkerStatus, unknown>;

export function RunStatusBadge({ status }: { readonly status: AgentMeshRunStatus }) {
  const m = useMessages();
  return <Badge variant={RUN_STATUS[status].variant}>{m(RUN_STATUS[status].label)}</Badge>;
}

/** Shows what a failed command said. Does nothing for a success or an interruption. */
export function useCommandFailureToast() {
  const m = useMessages();
  return <A, E>(result: AtomCommandResult<A, E>, title: string) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title,
      description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
    });
  };
}

export function AgentMeshEmpty({
  icon,
  title,
  description,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6 scrollbar-gutter-both">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          {description ? <EmptyDescription>{description}</EmptyDescription> : null}
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </div>
  );
}
