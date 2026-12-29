import type {
  AgentMeshGetRunDetailResult,
  AgentMeshRun,
  AgentMeshSetRunStatusValue,
  AgentMeshWorker,
} from "@t3tools/contracts/agentMesh";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, CheckIcon, SendIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentQueryView } from "../../state/query";
import {
  agentMeshInterruptWorkerCommand,
  agentMeshSetRunStatusCommand,
  agentMeshSteerWorkerCommand,
} from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { MarkRunDoneDialog, MessageDialog, type MessageRequest } from "./AgentMeshDialogs";
import {
  AgentMeshEmpty,
  RunStatusBadge,
  useCommandFailureToast,
  WORKER_STATUS,
} from "./agentMeshShared";

const SETTABLE_STATUSES = [
  { value: "running", label: msg("Mark as running") },
  { value: "waiting_user", label: msg("Mark as needing you") },
  { value: "waiting_quota", label: msg("Mark as waiting for quota") },
  { value: "paused", label: msg("Mark as paused") },
] as const;

function WorkerRow({
  worker,
  canSend,
  interrupting,
  onSend,
  onInterrupt,
}: {
  readonly worker: AgentMeshWorker;
  readonly canSend: boolean;
  readonly interrupting: boolean;
  readonly onSend: () => void;
  readonly onInterrupt: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const active = worker.status === "running" || worker.status === "waiting";
  const model = worker.model ? `${worker.provider}/${worker.model}` : worker.provider;
  return (
    <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{worker.role}</span>
          <Badge variant={WORKER_STATUS[worker.status].variant}>
            {m(WORKER_STATUS[worker.status].label)}
          </Badge>
          <span className="text-xs text-muted-foreground">{model}</span>
        </div>
        {worker.title ? <p className="text-sm wrap-anywhere">{worker.title}</p> : null}
        {worker.activity && active ? (
          <p className="truncate text-xs text-muted-foreground">{worker.activity}</p>
        ) : null}
        {worker.error ? (
          <p className="text-xs text-destructive-foreground wrap-anywhere">{worker.error}</p>
        ) : null}
        <p className="font-mono text-xs text-muted-foreground">
          {worker.sessionId}
          {worker.contextTokens && worker.contextWindow
            ? ` · ${Math.round((worker.contextTokens / worker.contextWindow) * 100)}%`
            : null}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        {canSend ? (
          <Button size="xs" variant="outline" onClick={onSend}>
            <SendIcon />
            {gt`Send message`}
          </Button>
        ) : null}
        {active ? (
          <Button size="xs" variant="outline" disabled={interrupting} onClick={onInterrupt}>
            {interrupting ? <Spinner size="sm" /> : <SquareIcon />}
            {gt`Interrupt`}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function AgentMeshRunDetail({
  environmentId,
  runId,
  listRun,
  detail,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly listRun: AgentMeshRun | undefined;
  readonly detail: EnvironmentQueryView<AgentMeshGetRunDetailResult>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const toastFailure = useCommandFailureToast();
  const steerWorker = useAtomCommand(agentMeshSteerWorkerCommand);
  const interruptWorker = useAtomCommand(agentMeshInterruptWorkerCommand);
  const setRunStatus = useAtomCommand(agentMeshSetRunStatusCommand);

  const [interrupting, setInterrupting] = useState<string | null>(null);
  const [message, setMessage] = useState<MessageRequest | null>(null);
  const [messageOpen, setMessageOpen] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);

  const run = detail.data?.run ?? listRun;

  if (!run) {
    if (detail.data) {
      return (
        <AgentMeshEmpty
          icon={<AlertTriangleIcon />}
          title={gt`Run not found`}
          description={gt`AgentMesh no longer lists this run.`}
        />
      );
    }
    return detail.error === null ? (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    ) : (
      <AgentMeshEmpty
        icon={<AlertTriangleIcon />}
        title={gt`Could not read the run`}
        description={detail.error}
      >
        <Button variant="outline" size="sm" onClick={detail.refresh}>{gt`Retry`}</Button>
      </AgentMeshEmpty>
    );
  }

  const send = (worker: AgentMeshWorker) => {
    const active = worker.status === "running" || worker.status === "waiting";
    setMessage({
      key: worker.sessionId,
      title: gt`Message ${{ role: worker.role }}`,
      description: active
        ? gt`The agent reads it during its current turn.`
        : gt`This agent is not working. Your message starts a new turn.`,
      label: gt`Message`,
      submitLabel: gt`Send`,
      submit: async (text) => {
        const result = await steerWorker({
          environmentId,
          input: { sessionId: worker.sessionId, message: text },
        });
        toastFailure(result, gt`Could not send the message`);
        onChanged();
        if (result._tag !== "Success") return false;
        toastManager.add({
          type: "success",
          title: gt`Message sent`,
          description: result.value.output,
        });
        return true;
      },
    });
    setMessageOpen(true);
  };

  const interrupt = async (worker: AgentMeshWorker) => {
    setInterrupting(worker.sessionId);
    const result = await interruptWorker({
      environmentId,
      input: { sessionId: worker.sessionId },
    });
    setInterrupting(null);
    toastFailure(result, gt`Could not interrupt the agent`);
    onChanged();
  };

  const changeStatus = async (status: AgentMeshSetRunStatusValue) => {
    const result = await setRunStatus({ environmentId, input: { runId, status } });
    toastFailure(result, gt`Could not change the status`);
    onChanged();
  };

  return (
    <ScrollArea>
      <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 dir="auto" className="text-lg font-semibold wrap-anywhere">
              {run.title}
            </h2>
            <p className="text-xs text-muted-foreground">
              {run.project} · <span className="font-mono">{run.runId}</span>
              {run.orchestrator
                ? ` · ${gt`Lead: ${{ lead: run.orchestrator }}`} (${run.orchestratorState})`
                : null}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <RunStatusBadge status={run.status} />
            {run.gate ? (
              <Badge
                variant={run.gate.state === "failed" ? "error" : "info"}
                render={<button type="button" onClick={() => setDoneOpen(true)} />}
              >
                {run.gate.state === "running"
                  ? gt`Checks running`
                  : run.gate.state === "failed"
                    ? gt`Checks failed`
                    : gt`Checks passed`}
              </Badge>
            ) : null}
            <div className="ml-auto flex gap-2">
              <Menu>
                <MenuTrigger render={<Button size="sm" variant="outline" />}>
                  {gt`Set status`}
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuGroup>
                    <MenuGroupLabel>{gt`Changes the label, not the agents`}</MenuGroupLabel>
                    {SETTABLE_STATUSES.filter((option) => option.value !== run.status).map(
                      (option) => (
                        <MenuItem
                          key={option.value}
                          onClick={() => void changeStatus(option.value)}
                        >
                          {m(option.label)}
                        </MenuItem>
                      ),
                    )}
                  </MenuGroup>
                </MenuPopup>
              </Menu>
              {run.status === "done" || run.status === "cancelled" ? null : (
                <Button size="sm" onClick={() => setDoneOpen(true)}>
                  <CheckIcon />
                  {gt`Mark done`}
                </Button>
              )}
            </div>
          </div>
          {run.note ? (
            <p className="whitespace-pre-line text-sm text-muted-foreground wrap-anywhere">
              {run.note}
            </p>
          ) : null}
        </div>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{gt`Agents`}</h3>
          {!detail.data ? (
            detail.error === null ? (
              <Spinner />
            ) : (
              <p className="text-sm text-destructive-foreground wrap-anywhere">{detail.error}</p>
            )
          ) : detail.data.workers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{gt`No agents at work on this run.`}</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {detail.data.workers.map((worker) => (
                <WorkerRow
                  key={worker.sessionId}
                  worker={worker}
                  canSend={run.status !== "cancelled"}
                  interrupting={interrupting === worker.sessionId}
                  onSend={() => send(worker)}
                  onInterrupt={() => void interrupt(worker)}
                />
              ))}
            </ul>
          )}
        </section>

        {detail.data?.report ? (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{gt`Report`}</h3>
            <pre className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-mono text-xs wrap-anywhere">
              {detail.data.report}
            </pre>
          </section>
        ) : null}
      </div>
      <MessageDialog request={message} open={messageOpen} onOpenChange={setMessageOpen} />
      <MarkRunDoneDialog
        environmentId={environmentId}
        runId={runId}
        status={run.status}
        gate={run.gate}
        open={doneOpen}
        onOpenChange={setDoneOpen}
        onChanged={onChanged}
      />
    </ScrollArea>
  );
}
