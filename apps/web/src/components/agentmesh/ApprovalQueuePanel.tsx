import type {
  ApprovalItem,
  ApprovalsListResult,
  ApprovalsResolveInput,
} from "@t3tools/contracts/approvals";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, InboxIcon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentQueryView } from "../../state/query";
import { approvalsResolveCommand } from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  ConfirmDialog,
  type ConfirmRequest,
  MarkRunDoneDialog,
  MessageDialog,
  type MessageRequest,
} from "./AgentMeshDialogs";
import { AgentMeshEmpty, useCommandFailureToast } from "./agentMeshShared";

const SOURCE_LABELS = {
  agentmesh: msg("AgentMesh run"),
  workflow: msg("Workflow"),
  scheduled_task: msg("Scheduled task draft"),
} as const satisfies Record<ApprovalItem["source"], unknown>;

export function ApprovalQueuePanel({
  environmentId,
  approvals,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly approvals: EnvironmentQueryView<ApprovalsListResult>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const toastFailure = useCommandFailureToast();
  const resolveApproval = useAtomCommand(approvalsResolveCommand);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<MessageRequest | null>(null);
  const [messageOpen, setMessageOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<ConfirmRequest | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [doneRunId, setDoneRunId] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);

  if (approvals.data === null) {
    return approvals.error === null ? (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    ) : (
      <AgentMeshEmpty
        icon={<AlertTriangleIcon />}
        title={gt`Could not load approvals`}
        description={approvals.error}
      >
        <Button variant="outline" size="sm" onClick={approvals.refresh}>{gt`Retry`}</Button>
      </AgentMeshEmpty>
    );
  }
  const items = approvals.data.items;

  const resolve = async (item: ApprovalItem, answer: Partial<ApprovalsResolveInput>) => {
    setBusyId(item.id);
    const result = await resolveApproval({
      environmentId,
      input: {
        source: item.source,
        id: item.id,
        action: "approve",
        runId: item.runId,
        questionName: item.questionName,
        taskId: item.taskId,
        ...answer,
      },
    });
    setBusyId(null);
    toastFailure(result, gt`Could not resolve the approval`);
    onChanged();
    if (result._tag !== "Success") return false;
    toastManager.add({ type: "success", title: gt`Done`, description: result.value.output });
    return true;
  };

  const ask = (request: MessageRequest) => {
    setMessage(request);
    setMessageOpen(true);
  };
  const confirm = (request: ConfirmRequest) => {
    setConfirmation(request);
    setConfirmOpen(true);
  };

  const reply = (item: ApprovalItem) =>
    ask({
      key: item.id,
      title: gt`Reply`,
      description: item.title,
      label: gt`Your reply`,
      submitLabel: gt`Send`,
      submit: (text) => resolve(item, { action: "reply", message: text }),
    });

  const answer = (item: ApprovalItem, choice: string) =>
    ask({
      key: `${item.id}:${choice}`,
      title: gt`Answer "${{ choice }}"`,
      description: item.title,
      label: gt`Reason (optional)`,
      submitLabel: gt`Send answer`,
      optional: true,
      submit: (reason) => resolve(item, { choice, ...(reason ? { message: reason } : {}) }),
    });

  const actions = (item: ApprovalItem) => {
    switch (item.source) {
      case "agentmesh":
        return (
          <>
            <Button
              size="sm"
              onClick={() => {
                setDoneRunId(item.runId ?? null);
                setDoneOpen(true);
              }}
            >
              {item.gate ? gt`View checks` : gt`Approve`}
            </Button>
            {item.canReply ? (
              <Button size="sm" variant="outline" onClick={() => reply(item)}>{gt`Reply`}</Button>
            ) : null}
            <Button
              size="sm"
              variant="destructive-outline"
              onClick={() =>
                confirm({
                  title: gt`Cancel this run?`,
                  description: item.title,
                  confirmLabel: gt`Cancel run`,
                  confirm: () => void resolve(item, { action: "reject" }),
                })
              }
            >
              {gt`Cancel run`}
            </Button>
          </>
        );
      case "workflow":
        return item.choices ? (
          item.choices.map((choice) => (
            <Button key={choice} size="sm" variant="outline" onClick={() => answer(item, choice)}>
              {choice}
            </Button>
          ))
        ) : (
          <>
            <Button size="sm" onClick={() => void resolve(item, {})}>{gt`Approve`}</Button>
            <Button size="sm" variant="outline" onClick={() => reply(item)}>{gt`Reply`}</Button>
            <Button
              size="sm"
              variant="destructive-outline"
              onClick={() => void resolve(item, { action: "reject" })}
            >
              {gt`Reject`}
            </Button>
          </>
        );
      case "scheduled_task":
        return (
          <>
            <Button size="sm" onClick={() => void resolve(item, {})}>{gt`Turn on`}</Button>
            <Button
              size="sm"
              variant="destructive-outline"
              onClick={() =>
                confirm({
                  title: gt`Delete this draft?`,
                  description: item.title,
                  confirmLabel: gt`Delete`,
                  confirm: () => void resolve(item, { action: "reject" }),
                })
              }
            >
              {gt`Delete`}
            </Button>
          </>
        );
    }
  };

  const doneItem = items.find((item) => item.source === "agentmesh" && item.runId === doneRunId);

  return (
    <>
      {items.length === 0 ? (
        <AgentMeshEmpty
          icon={<InboxIcon />}
          title={gt`Nothing needs you`}
          description={gt`Questions from runs and workflows, and task drafts from agents, show here.`}
        />
      ) : (
        <ScrollArea>
          <ul className="mx-auto flex max-w-3xl flex-col gap-3 p-4 md:p-6">
            {items.map((item) => (
              <li key={item.id} className="flex flex-col gap-3 rounded-lg border p-4">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{m(SOURCE_LABELS[item.source])}</Badge>
                    {item.project ? (
                      <span className="text-xs text-muted-foreground">{item.project}</span>
                    ) : null}
                    {item.gate && item.gate.state !== "passed" ? (
                      <Badge variant={item.gate.state === "failed" ? "error" : "info"}>
                        {item.gate.state === "failed" ? gt`Checks failed` : gt`Checks running`}
                      </Badge>
                    ) : null}
                  </div>
                  <h3 dir="auto" className="text-sm font-medium wrap-anywhere">
                    {item.title}
                  </h3>
                  <p className="line-clamp-4 whitespace-pre-line text-sm text-muted-foreground wrap-anywhere">
                    {item.summary}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {actions(item)}
                  {busyId === item.id ? <Spinner size="sm" /> : null}
                </div>
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
      <MessageDialog request={message} open={messageOpen} onOpenChange={setMessageOpen} />
      <ConfirmDialog request={confirmation} open={confirmOpen} onOpenChange={setConfirmOpen} />
      {doneRunId === null ? null : (
        <MarkRunDoneDialog
          environmentId={environmentId}
          runId={doneRunId}
          // A run that left the queue was closed.
          status={doneItem ? "waiting_user" : "done"}
          gate={doneItem?.gate}
          open={doneOpen}
          onOpenChange={setDoneOpen}
          onChanged={onChanged}
        />
      )}
    </>
  );
}
