import type { AgentMeshGate, AgentMeshRunStatus } from "@t3tools/contracts/agentMesh";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useState } from "react";

import { agentMeshMarkRunDoneCommand } from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useCommandFailureToast } from "./agentMeshShared";

export interface MessageRequest {
  /** Changes with each new request, so a draft never carries over to another one. */
  readonly key: string;
  readonly title: string;
  readonly description: string;
  readonly label: string;
  readonly submitLabel: string;
  readonly optional?: boolean;
  /** Resolves to whether the message was accepted. */
  readonly submit: (message: string) => Promise<boolean>;
}

function MessageForm({
  request,
  onDone,
}: {
  readonly request: MessageRequest;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const message = draft.trim();
  const ready = !busy && (request.optional === true || message.length > 0);

  const send = async () => {
    if (!ready) return;
    setBusy(true);
    const accepted = await request.submit(message);
    setBusy(false);
    if (accepted) onDone();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{request.title}</DialogTitle>
        <DialogDescription>{request.description}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <Textarea
          aria-label={request.label}
          placeholder={request.label}
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void send();
            }
          }}
        />
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{gt`Cancel`}</DialogClose>
        <Button disabled={!ready} onClick={() => void send()}>
          {busy ? <Spinner size="sm" /> : null}
          {request.submitLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

export function MessageDialog({
  request,
  open,
  onOpenChange,
}: {
  readonly request: MessageRequest | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        {request ? (
          <MessageForm key={request.key} request={request} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

export interface ConfirmRequest {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly confirm: () => void;
}

export function ConfirmDialog({
  request,
  open,
  onOpenChange,
}: {
  readonly request: ConfirmRequest | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{request?.title}</AlertDialogTitle>
          <AlertDialogDescription>{request?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            {gt({ context: "dismiss a confirmation without doing anything" })`Keep it`}
          </AlertDialogClose>
          <AlertDialogClose render={<Button variant="destructive" />} onClick={request?.confirm}>
            {request?.confirmLabel}
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function MarkRunDoneDialog({
  environmentId,
  runId,
  status,
  gate,
  open,
  onOpenChange,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly status: AgentMeshRunStatus;
  readonly gate: AgentMeshGate | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const toastFailure = useCommandFailureToast();
  const markRunDone = useAtomCommand(agentMeshMarkRunDoneCommand);
  const [busy, setBusy] = useState<"check" | "skip" | null>(null);

  const running = gate?.state === "running" || busy === "check";
  const closed = status === "done";

  const close = async (skipGate: boolean) => {
    setBusy(skipGate ? "skip" : "check");
    const result = await markRunDone({ environmentId, input: { runId, skipGate } });
    setBusy(null);
    toastFailure(result, gt`Could not close the run`);
    onChanged();
    if (result._tag === "Success" && skipGate) {
      toastManager.add({ type: "success", title: gt`Run closed` });
      onOpenChange(false);
    }
  };

  const description = running
    ? gt`The checks are running. They can take a while, and they carry on if you close this window.`
    : gate?.state === "failed"
      ? gt`The completion checks did not pass.`
      : gate?.state === "passed"
        ? gt`The completion checks passed.`
        : closed
          ? gt`This run is closed.`
          : gt`AgentMesh can run the project's build, tests and review before it closes the run.`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Mark run done`}</DialogTitle>
          <DialogDescription>
            <span role="status">{description}</span>
          </DialogDescription>
        </DialogHeader>
        {running ? (
          <DialogPanel>
            <div className="flex justify-center py-4">
              <Spinner />
            </div>
          </DialogPanel>
        ) : gate?.output ? (
          <DialogPanel>
            <pre className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-mono text-xs wrap-anywhere">
              {gate.output}
            </pre>
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{gt`Close`}</DialogClose>
          {closed || running ? null : (
            <>
              <Button variant="outline" disabled={busy !== null} onClick={() => void close(true)}>
                {busy === "skip" ? <Spinner size="sm" /> : null}
                {gt`Close without checks`}
              </Button>
              <Button disabled={busy !== null} onClick={() => void close(false)}>
                {gate ? gt`Run checks again` : gt`Run checks and close`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
