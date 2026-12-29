import type { ApprovalDecisionAction, ApprovalItem } from "@t3tools/contracts/approvals";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CheckIcon, InboxIcon, RefreshCwIcon, SendIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { approvalsListQuery, approvalsResolveCommand } from "../../state/saturn";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

const EMPTY_INPUT = {};

function sourceLabel(source: ApprovalItem["source"]): string {
  switch (source) {
    case "agentmesh":
      return "AgentMesh";
    case "workflow":
      return "Workflow";
    case "scheduled_task":
      return "Scheduled Task";
  }
}

function sourceBadgeVariant(
  source: ApprovalItem["source"],
): "info" | "warning" | "secondary" {
  switch (source) {
    case "agentmesh":
      return "info";
    case "workflow":
      return "warning";
    case "scheduled_task":
      return "secondary";
  }
}

export function ApprovalQueuePanel(props: { readonly environmentId: EnvironmentId | null }) {
  const { environmentId } = props;
  const queryAtom =
    environmentId === null ? null : approvalsListQuery({ environmentId, input: EMPTY_INPUT });
  const { data, error, isPending, refresh } = useEnvironmentQuery(queryAtom);
  const resolveApproval = useAtomCommand(approvalsResolveCommand);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleDecision = async (item: ApprovalItem, action: ApprovalDecisionAction) => {
    if (environmentId === null) return;
    const note = notesById[item.id]?.trim();
    if (action === "reply" && !note) {
      toastManager.add({
        type: "error",
        title: "Reply text required",
        description: "Enter a message before sending a reply.",
      });
      return;
    }

    setBusyId(item.id);
    try {
      const result = await resolveApproval({
        environmentId,
        input: {
          source: item.source,
          id: item.id,
          action,
          ...(note ? { message: note } : {}),
          ...(item.runId !== undefined ? { runId: item.runId } : {}),
          ...(item.questionName !== undefined ? { questionName: item.questionName } : {}),
          ...(item.sessionId !== undefined ? { sessionId: item.sessionId } : {}),
          ...(item.taskId !== undefined ? { taskId: item.taskId } : {}),
        },
      });
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: "Approval updated",
          description: result.value.output,
        });
        setNotesById((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        refresh();
      } else {
        toastManager.add({
          type: "error",
          title: "Action failed",
          description: "Could not resolve this approval item.",
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  if (environmentId === null) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-sm text-muted-foreground">
        <InboxIcon className="size-8 opacity-40" />
        <p>Connect to an environment to view pending approvals.</p>
      </div>
    );
  }

  const items = data?.items ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium text-foreground">Pending Approvals</h2>
          <Badge variant={items.length > 0 ? "warning" : "secondary"} size="sm">
            {items.length}
          </Badge>
        </div>
        <Button size="sm" variant="outline" onClick={refresh} disabled={isPending}>
          <RefreshCwIcon className="size-3.5" />
          <span>Refresh</span>
        </Button>
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {isPending && data === null ? (
        <div className="flex items-center justify-center py-16">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border py-14 text-center">
          <InboxIcon className="size-8 text-muted-foreground/50" />
          <p className="text-sm font-medium text-foreground">Inbox clear</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            AgentMesh runs waiting on you, open workflow questions, and draft scheduled tasks will
            appear here.
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {items.map((item) => {
            const busy = busyId === item.id;
            const note = notesById[item.id] ?? "";
            return (
              <div
                key={item.id}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={sourceBadgeVariant(item.source)} size="sm">
                        {sourceLabel(item.source)}
                      </Badge>
                      {item.project ? (
                        <Badge variant="outline" size="sm">
                          {item.project}
                        </Badge>
                      ) : null}
                      {item.runId ? (
                        <span className="font-mono text-xs text-muted-foreground">
                          {item.runId}
                        </span>
                      ) : null}
                    </div>
                    <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
                  </div>
                </div>

                <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                  {item.summary}
                </p>

                {item.choices && item.choices.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {item.choices.map((choice) => (
                      <Button
                        key={choice}
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setNotesById((prev) => ({ ...prev, [item.id]: choice }));
                        }}
                      >
                        {choice}
                      </Button>
                    ))}
                  </div>
                ) : null}

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    value={note}
                    disabled={busy}
                    placeholder="Optional note or reply..."
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setNotesById((prev) => ({ ...prev, [item.id]: value }));
                    }}
                    className="flex-1"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleDecision(item, "approve")}
                    >
                      <CheckIcon className="size-3.5" />
                      <span>Approve</span>
                    </Button>
                    {item.source !== "scheduled_task" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy || note.trim().length === 0}
                        onClick={() => void handleDecision(item, "reply")}
                      >
                        <SendIcon className="size-3.5" />
                        <span>Reply</span>
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleDecision(item, "reject")}
                    >
                      <XIcon className="size-3.5" />
                      <span>Reject</span>
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
