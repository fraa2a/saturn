import type {
  AgentMeshRun,
  AgentMeshRunStatus,
  AgentMeshSetRunStatusValue,
} from "@t3tools/contracts/agentMesh";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BrainCircuitIcon,
  CheckIcon,
  ClockIcon,
  CpuIcon,
  FolderCogIcon,
  InboxIcon,
  PauseCircleIcon,
  PlayIcon,
  RefreshCwIcon,
  SendIcon,
  SquareIcon,
  UserCheckIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { isElectron } from "~/env";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import {
  agentMeshCheckWatchdogCommand,
  agentMeshInterruptWorkerCommand,
  agentMeshMarkRunDoneCommand,
  agentMeshRunDetailQuery,
  agentMeshRunsQuery,
  agentMeshSetRunStatusCommand,
  agentMeshSteerWorkerCommand,
  approvalsListQuery,
} from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ApprovalQueuePanel } from "./ApprovalQueuePanel";
import { BusinessBrainDialog } from "./BusinessBrainDialog";

const STATUS_FILTERS: ReadonlyArray<{
  readonly value: "all" | AgentMeshRunStatus;
  readonly label: string;
}> = [
  { value: "all", label: "All" },
  { value: "running", label: "Running" },
  { value: "waiting_user", label: "Waiting User" },
  { value: "waiting_quota", label: "Waiting Quota" },
  { value: "in_review", label: "In Review" },
  { value: "paused", label: "Paused" },
  { value: "done", label: "Done" },
];

const EMPTY_APPROVALS_INPUT = {};

function statusLabel(status: AgentMeshRunStatus): string {
  switch (status) {
    case "running":
      return "Running";
    case "waiting_user":
      return "Waiting User";
    case "waiting_quota":
      return "Waiting Quota";
    case "in_review":
      return "In Review";
    case "paused":
      return "Paused";
    case "done":
      return "Done";
  }
}

function statusBadgeVariant(
  status: AgentMeshRunStatus,
): "info" | "warning" | "secondary" | "outline" | "success" {
  switch (status) {
    case "running":
      return "info";
    case "waiting_user":
    case "waiting_quota":
      return "warning";
    case "in_review":
      return "secondary";
    case "paused":
      return "outline";
    case "done":
      return "success";
  }
}

function formatTimestamp(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function AgentMeshPage() {
  const search = useSearch({ from: "/_chat/agentmesh" });
  const navigate = useNavigate();
  const activeTab = search.tab === "approvals" ? "approvals" : "runs";
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const defaultWorkspaceRoot = projects[0]?.workspaceRoot;

  const [statusFilter, setStatusFilter] = useState<"all" | AgentMeshRunStatus>("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  const [statusReason, setStatusReason] = useState("");
  const [brainDialogOpen, setBrainDialogOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const runsInput = useMemo(() => ({ includeDone: true }), []);
  const runsAtom =
    environmentId === null ? null : agentMeshRunsQuery({ environmentId, input: runsInput });
  const runsQuery = useEnvironmentQuery(runsAtom);

  const approvalsAtom =
    environmentId === null
      ? null
      : approvalsListQuery({ environmentId, input: EMPTY_APPROVALS_INPUT });
  const approvalsQuery = useEnvironmentQuery(approvalsAtom);
  const pendingApprovalCount = approvalsQuery.data?.items.length ?? 0;

  const filteredRuns = useMemo(() => {
    const runs = runsQuery.data?.runs ?? [];
    if (statusFilter === "all") return runs;
    return runs.filter((run) => run.status === statusFilter);
  }, [runsQuery.data?.runs, statusFilter]);

  const effectiveSelectedRunId =
    selectedRunId && filteredRuns.some((run) => run.runId === selectedRunId)
      ? selectedRunId
      : (filteredRuns[0]?.runId ?? null);

  const detailInput = useMemo(
    () => (effectiveSelectedRunId ? { runId: effectiveSelectedRunId } : null),
    [effectiveSelectedRunId],
  );
  const detailAtom =
    environmentId !== null && detailInput !== null
      ? agentMeshRunDetailQuery({ environmentId, input: detailInput })
      : null;
  const detailQuery = useEnvironmentQuery(detailAtom);

  const steerWorker = useAtomCommand(agentMeshSteerWorkerCommand);
  const interruptWorker = useAtomCommand(agentMeshInterruptWorkerCommand);
  const markRunDone = useAtomCommand(agentMeshMarkRunDoneCommand);
  const setRunStatus = useAtomCommand(agentMeshSetRunStatusCommand);
  const checkWatchdog = useAtomCommand(agentMeshCheckWatchdogCommand);

  const switchTab = (tab: "runs" | "approvals") => {
    void navigate({ to: "/agentmesh", search: tab === "approvals" ? { tab } : {}, replace: true });
  };

  const refreshAll = () => {
    runsQuery.refresh();
    detailQuery.refresh();
    approvalsQuery.refresh();
  };

  const handleSteer = async (sessionId: string) => {
    if (environmentId === null) return;
    const message = steerDrafts[sessionId]?.trim();
    if (!message) return;
    setBusyAction(`steer:${sessionId}`);
    try {
      const result = await steerWorker({ environmentId, input: { sessionId, message } });
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: "Steer message sent",
          description: result.value.output,
        });
        setSteerDrafts((prev) => {
          const next = { ...prev };
          delete next[sessionId];
          return next;
        });
        detailQuery.refresh();
      } else {
        toastManager.add({
          type: "error",
          title: "Failed to steer worker",
          description: "AgentMesh could not deliver the steer message.",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleInterrupt = async (sessionId: string) => {
    if (environmentId === null) return;
    setBusyAction(`interrupt:${sessionId}`);
    try {
      const result = await interruptWorker({ environmentId, input: { sessionId } });
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: "Worker interrupted",
          description: result.value.output,
        });
        detailQuery.refresh();
      } else {
        toastManager.add({
          type: "error",
          title: "Interrupt failed",
          description: "Could not interrupt worker session.",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleMarkDone = async (run: AgentMeshRun) => {
    if (environmentId === null) return;
    setBusyAction(`done:${run.runId}`);
    try {
      const result = await markRunDone({
        environmentId,
        input: { runId: run.runId },
      });
      if (result._tag === "Success") {
        toastManager.add({
          type: result.value.ok ? "success" : "warning",
          title: result.value.ok ? "Completion gate passed" : "Completion gate blocked",
          description: result.value.output,
        });
        setStatusReason("");
        refreshAll();
      } else {
        toastManager.add({
          type: "error",
          title: "Mark Done failed",
          description: "Could not run the AgentMesh v2 completion gate.",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetRunStatus = async (run: AgentMeshRun, status: AgentMeshSetRunStatusValue) => {
    if (environmentId === null) return;
    setBusyAction(`status:${run.runId}:${status}`);
    try {
      const trimmedReason = statusReason.trim();
      const result = await setRunStatus({
        environmentId,
        input: {
          runId: run.runId,
          status,
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        },
      });
      if (result._tag === "Success") {
        toastManager.add({
          type: result.value.ok ? "success" : "warning",
          title:
            status === "running"
              ? "Run resumed"
              : status === "waiting_user"
                ? "Run set to waiting for user"
                : "Run status updated",
          description: result.value.output,
        });
        setStatusReason("");
        refreshAll();
      } else {
        toastManager.add({
          type: "error",
          title: "Status update failed",
          description: "Could not update AgentMesh run status.",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckWatchdog = async () => {
    if (environmentId === null) return;
    setBusyAction("watchdog");
    try {
      const result = await checkWatchdog({ environmentId, input: {} });
      if (result._tag === "Success") {
        toastManager.add({
          type: result.value.ok ? "info" : "warning",
          title: "Watchdog check complete",
          description: result.value.output || "All tracked runs checked.",
        });
        refreshAll();
      } else {
        toastManager.add({
          type: "error",
          title: "Watchdog check failed",
          description: "Could not run agentmesh watchdog check.",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const selectedRun =
    detailQuery.data?.run ??
    filteredRuns.find((run) => run.runId === effectiveSelectedRunId) ??
    null;
  const lastUpdatedLabel = formatTimestamp(runsQuery.data?.fetchedAt);

  return (
    <SidebarInset className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <WorkspacePageHeader electron={isElectron} className="justify-between border-b border-border">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <CpuIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-semibold text-foreground">AgentMesh v2</h1>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-0.5">
            <Button
              size="xs"
              variant={activeTab === "runs" ? "default" : "ghost"}
              onClick={() => switchTab("runs")}
            >
              Runs
            </Button>
            <Button
              size="xs"
              variant={activeTab === "approvals" ? "default" : "ghost"}
              onClick={() => switchTab("approvals")}
              className="gap-1.5"
            >
              <InboxIcon className="size-3" />
              <span>Approvals</span>
              {pendingApprovalCount > 0 ? (
                <Badge variant="warning" size="sm">
                  {pendingApprovalCount}
                </Badge>
              ) : null}
            </Button>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={environmentId === null || busyAction === "watchdog"}
            onClick={() => void handleCheckWatchdog()}
          >
            <ActivityIcon className="size-3.5" />
            <span className="hidden md:inline">Check Watchdog</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigate({
                to: "/settings/general",
                hash: "second-brain",
              })
            }
          >
            <FolderCogIcon className="size-3.5" />
            <span className="hidden lg:inline">Second Brain</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => setBrainDialogOpen(true)}>
            <BrainCircuitIcon className="size-3.5" />
            <span className="hidden sm:inline">Business Brain</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={refreshAll}>
            <RefreshCwIcon className="size-3.5" />
          </Button>
        </div>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 sm:p-6">
          {activeTab === "approvals" ? (
            <ApprovalQueuePanel environmentId={environmentId} />
          ) : environmentId === null ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-sm text-muted-foreground">
              <CpuIcon className="size-8 opacity-40" />
              <p>Connect to an environment to inspect AgentMesh v2 runs.</p>
            </div>
          ) : runsQuery.isPending && runsQuery.data === null ? (
            <div className="flex items-center justify-center py-16">
              <Spinner />
            </div>
          ) : runsQuery.data && !runsQuery.data.available ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border p-10 text-center">
              <AlertTriangleIcon className="size-7 text-amber-500" />
              <h2 className="text-sm font-semibold text-foreground">AgentMesh CLI unavailable</h2>
              <p className="max-w-md text-xs text-muted-foreground">
                {runsQuery.data.unavailableReason ??
                  "Install the agentmesh CLI and make sure it is on PATH to control live runs."}
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {STATUS_FILTERS.map((filter) => (
                    <Button
                      key={filter.value}
                      size="xs"
                      variant={statusFilter === filter.value ? "default" : "outline"}
                      onClick={() => setStatusFilter(filter.value)}
                    >
                      {filter.label}
                    </Button>
                  ))}
                </div>
                {lastUpdatedLabel ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                    <ClockIcon className="size-3" />
                    <span>Updated {lastUpdatedLabel}</span>
                  </span>
                ) : null}
              </div>

              {filteredRuns.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border py-14 text-center">
                  <CpuIcon className="size-7 text-muted-foreground/50" />
                  <p className="text-sm font-medium text-foreground">No matching runs</p>
                  <p className="text-xs text-muted-foreground">
                    Start a run with AgentMesh v2 or switch the status filter above.
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
                  <div className="flex flex-col gap-2">
                    {filteredRuns.map((run) => {
                      const active = run.runId === effectiveSelectedRunId;
                      return (
                        <button
                          key={run.runId}
                          type="button"
                          onClick={() => setSelectedRunId(run.runId)}
                          className={`flex flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? "border-primary bg-accent/40"
                              : "border-border bg-card hover:bg-accent/20"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-muted-foreground">
                              {run.project}
                            </span>
                            <Badge variant={statusBadgeVariant(run.status)} size="sm">
                              {statusLabel(run.status)}
                            </Badge>
                          </div>
                          <p className="line-clamp-2 text-sm font-medium text-foreground">
                            {run.title}
                          </p>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span className="font-mono">{run.runId}</span>
                            <span className="truncate">{run.orchestrator}</span>
                          </div>
                          {run.note ? (
                            <p className="line-clamp-1 text-[11px] text-muted-foreground/80">
                              {run.note}
                            </p>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  {selectedRun ? (
                    <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={statusBadgeVariant(selectedRun.status)} size="sm">
                              {statusLabel(selectedRun.status)}
                            </Badge>
                            <span className="font-mono text-xs text-muted-foreground">
                              {selectedRun.runId}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {selectedRun.project}
                            </span>
                            {selectedRun.rawStatus !== selectedRun.status ? (
                              <Badge variant="outline" size="sm">
                                {selectedRun.rawStatus}
                              </Badge>
                            ) : null}
                          </div>
                          <h2 className="text-base font-semibold text-foreground">
                            {selectedRun.title}
                          </h2>
                          <p className="text-xs text-muted-foreground">
                            Orchestrator: {selectedRun.orchestrator} ({selectedRun.orchestratorState}
                            )
                          </p>
                          {selectedRun.note ? (
                            <p className="text-xs text-muted-foreground">
                              Note: {selectedRun.note}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      {selectedRun.status !== "done" ? (
                        <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
                          <p className="text-xs font-medium text-foreground">
                            AgentMesh v2 Run Controls
                          </p>
                          <Input
                            value={statusReason}
                            placeholder="Optional status reason (for Wait for User / Resume / Pause)..."
                            onChange={(event) => setStatusReason(event.currentTarget.value)}
                          />
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              size="sm"
                              disabled={busyAction === `done:${selectedRun.runId}`}
                              onClick={() => void handleMarkDone(selectedRun)}
                            >
                              <CheckIcon className="size-3.5" />
                              <span>Mark Done (Gate)</span>
                            </Button>
                            {selectedRun.status === "waiting_user" ||
                            selectedRun.status === "paused" ||
                            selectedRun.status === "waiting_quota" ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busyAction === `status:${selectedRun.runId}:running`}
                                onClick={() => void handleSetRunStatus(selectedRun, "running")}
                              >
                                <PlayIcon className="size-3.5" />
                                <span>Resume</span>
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyAction === `status:${selectedRun.runId}:waiting_user`}
                                onClick={() =>
                                  void handleSetRunStatus(selectedRun, "waiting_user")
                                }
                              >
                                <UserCheckIcon className="size-3.5" />
                                <span>Wait for User</span>
                              </Button>
                            )}
                            {selectedRun.status !== "paused" ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyAction === `status:${selectedRun.runId}:paused`}
                                onClick={() => void handleSetRunStatus(selectedRun, "paused")}
                              >
                                <PauseCircleIcon className="size-3.5" />
                                <span>Pause</span>
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-col gap-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          Workers ({detailQuery.data?.workers.length ?? 0})
                        </h3>
                        {detailQuery.isPending && detailQuery.data === null ? (
                          <div className="flex items-center justify-center py-6">
                            <Spinner />
                          </div>
                        ) : (detailQuery.data?.workers.length ?? 0) === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            No worker sessions linked to this run yet.
                          </p>
                        ) : (
                          <div className="grid gap-2.5">
                            {detailQuery.data?.workers.map((worker) => {
                              const draft = steerDrafts[worker.sessionId] ?? "";
                              return (
                                <div
                                  key={worker.sessionId}
                                  className="flex flex-col gap-2 rounded-lg border border-border p-3"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-medium text-foreground">
                                        {worker.sessionId}
                                      </span>
                                      <Badge variant="outline" size="sm">
                                        {worker.provider}/{worker.role}
                                      </Badge>
                                      <Badge variant="secondary" size="sm">
                                        {worker.status}
                                      </Badge>
                                      {worker.taskId ? (
                                        <Badge variant="outline" size="sm">
                                          Task {worker.taskId}
                                        </Badge>
                                      ) : null}
                                    </div>
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={busyAction === `interrupt:${worker.sessionId}`}
                                      onClick={() => void handleInterrupt(worker.sessionId)}
                                    >
                                      <SquareIcon className="size-3" />
                                      <span>Interrupt</span>
                                    </Button>
                                  </div>
                                  {worker.contextSummary ? (
                                    <p className="text-[11px] text-muted-foreground">
                                      Context: {worker.contextSummary}
                                    </p>
                                  ) : null}
                                  {worker.error ? (
                                    <p className="text-xs text-destructive">{worker.error}</p>
                                  ) : null}
                                  <div className="flex gap-2">
                                    <Input
                                      value={draft}
                                      placeholder="Send steer message to worker..."
                                      onChange={(event) => {
                                        const value = event.currentTarget.value;
                                        setSteerDrafts((prev) => ({
                                          ...prev,
                                          [worker.sessionId]: value,
                                        }));
                                      }}
                                      onKeyDown={(event) => {
                                        if (event.key === "Enter" && draft.trim().length > 0) {
                                          event.preventDefault();
                                          void handleSteer(worker.sessionId);
                                        }
                                      }}
                                      className="flex-1"
                                    />
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      disabled={
                                        busyAction === `steer:${worker.sessionId}` ||
                                        draft.trim().length === 0
                                      }
                                      onClick={() => void handleSteer(worker.sessionId)}
                                    >
                                      <SendIcon className="size-3.5" />
                                      <span>Steer</span>
                                    </Button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {detailQuery.data?.summaryText ? (
                        <div className="flex flex-col gap-1.5">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Run Summary
                          </h3>
                          <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap text-foreground">
                            {detailQuery.data.summaryText}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>

      <BusinessBrainDialog
        open={brainDialogOpen}
        onOpenChange={setBrainDialogOpen}
        environmentId={environmentId}
        defaultWorkspaceRoot={defaultWorkspaceRoot}
      />
    </SidebarInset>
  );
}
