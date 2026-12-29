import type { AgentMeshRunStatus } from "@t3tools/contracts/agentMesh";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CpuIcon,
  EllipsisIcon,
  RefreshCwIcon,
  UnplugIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import {
  agentMeshCheckWatchdogCommand,
  agentMeshRunDetailQuery,
  agentMeshRunsQuery,
  approvalsListQuery,
  useAgentMeshInstalled,
} from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AgentMeshRunDetail } from "./AgentMeshRunDetail";
import {
  AgentMeshEmpty,
  RUN_STATUS,
  RunStatusBadge,
  useCommandFailureToast,
} from "./agentMeshShared";
import { ApprovalQueuePanel } from "./ApprovalQueuePanel";

/** "open" is every run that is neither done nor cancelled. */
type RunFilter = "open" | "all" | AgentMeshRunStatus;

const STATUSES = Object.keys(RUN_STATUS) as ReadonlyArray<AgentMeshRunStatus>;

function PageHeader({ children }: { readonly children?: ReactNode }) {
  const gt = useGT();
  return (
    <WorkspacePageHeader electron={isElectron} className="border-b">
      <WorkspaceBreadcrumb ariaLabel={gt`AgentMesh breadcrumb`} className="flex-1">
        <WorkspaceBreadcrumbItem current>
          <h1 className="truncate">AgentMesh</h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {children}
    </WorkspacePageHeader>
  );
}

function AgentMeshWorkspace({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const toastFailure = useCommandFailureToast();
  const search = useSearch({ from: "/_chat/agentmesh" });
  const navigate = useNavigate();
  const wide = useMediaQuery("md");
  const checkWatchdog = useAtomCommand(agentMeshCheckWatchdogCommand);
  const [filter, setFilter] = useState<RunFilter>("open");

  const tab = search.tab ?? "runs";
  const runId = search.run ?? null;

  const runs = useEnvironmentQuery(
    agentMeshRunsQuery({ environmentId, input: filter === "open" ? {} : { includeDone: true } }),
  );
  const detail = useEnvironmentQuery(
    runId === null ? null : agentMeshRunDetailQuery({ environmentId, input: { runId } }),
  );
  const approvals = useEnvironmentQuery(approvalsListQuery({ environmentId, input: {} }));

  const refresh = () => {
    runs.refresh();
    detail.refresh();
    approvals.refresh();
  };

  const selectRun = (next: string | null) =>
    void navigate({ to: "/agentmesh", search: next === null ? {} : { run: next }, replace: true });

  const checkStalled = async () => {
    const result = await checkWatchdog({ environmentId, input: {} });
    toastFailure(result, gt`Could not check for stalled agents`);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Checked for stalled agents`,
        description: result.value.output,
      });
    }
    refresh();
  };

  const filterLabel = (value: RunFilter) =>
    value === "open" ? gt`Open runs` : value === "all" ? gt`All runs` : m(RUN_STATUS[value].label);

  const allRuns = runs.data?.runs ?? [];
  const visibleRuns =
    filter === "open" || filter === "all"
      ? allRuns
      : allRuns.filter((run) => run.status === filter);
  const pendingCount = approvals.data?.items.length ?? 0;

  const list =
    runs.data === null ? (
      runs.error === null ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : (
        <AgentMeshEmpty
          icon={<AlertTriangleIcon />}
          title={gt`Could not list runs`}
          description={runs.error}
        >
          <Button variant="outline" size="sm" onClick={runs.refresh}>{gt`Retry`}</Button>
        </AgentMeshEmpty>
      )
    ) : visibleRuns.length === 0 ? (
      <AgentMeshEmpty
        icon={<CpuIcon />}
        title={gt`No runs`}
        description={
          filter === "open"
            ? gt`Runs show here when an agent starts one with AgentMesh.`
            : gt`No run has this status.`
        }
      />
    ) : (
      <ScrollArea>
        <ul className="flex flex-col gap-1 p-2">
          {visibleRuns.map((run) => (
            <li key={run.runId}>
              <button
                type="button"
                aria-current={run.runId === runId ? "true" : undefined}
                onClick={() => selectRun(run.runId)}
                className={cn(
                  "flex w-full cursor-pointer flex-col items-start gap-1 rounded-md px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                  run.runId === runId ? "bg-accent" : "hover:bg-accent/50",
                )}
              >
                <span dir="auto" className="line-clamp-2 text-sm font-medium wrap-anywhere">
                  {run.title}
                </span>
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-xs text-muted-foreground">{run.project}</span>
                  <RunStatusBadge status={run.status} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    );

  const showList = wide || runId === null;
  const showDetail = wide || runId !== null;

  return (
    <>
      <PageHeader>
        <ToggleGroup
          aria-label={gt`AgentMesh view`}
          size="sm"
          value={[tab]}
          onValueChange={(next) => {
            if (next[0] === "approvals") {
              void navigate({ to: "/agentmesh", search: { tab: "approvals" }, replace: true });
            } else if (next[0] === "runs") {
              selectRun(null);
            }
          }}
        >
          <Toggle value="runs">{gt`Runs`}</Toggle>
          <Toggle value="approvals">
            {gt`Approvals`}
            {pendingCount > 0 ? (
              <Badge variant="warning" size="sm">
                {pendingCount}
              </Badge>
            ) : null}
          </Toggle>
        </ToggleGroup>
        {wide ? (
          <Button size="icon-sm" variant="ghost" aria-label={gt`Refresh`} onClick={refresh}>
            <RefreshCwIcon />
          </Button>
        ) : null}
        <Menu>
          <MenuTrigger
            render={<Button size="icon-sm" variant="ghost" aria-label={gt`More actions`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {wide ? null : <MenuItem onClick={refresh}>{gt`Refresh`}</MenuItem>}
            <MenuItem onClick={() => void checkStalled()}>{gt`Check for stalled agents`}</MenuItem>
            <MenuItem
              onClick={() => void navigate({ to: "/settings/general", hash: "second-brain" })}
            >
              {gt`Second Brain settings`}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </PageHeader>

      {tab === "approvals" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <ApprovalQueuePanel
            environmentId={environmentId}
            approvals={approvals}
            onChanged={refresh}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {showList ? (
            <div className="flex min-h-0 w-full flex-col md:w-80 md:shrink-0 md:border-r">
              <div className="border-b p-2">
                <Select
                  value={filter}
                  onValueChange={(value) => {
                    if (value !== null) setFilter(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Filter runs by status`}>
                    <SelectValue>{filterLabel(filter)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {(["open", "all", ...STATUSES] as const).map((value) => (
                      <SelectItem key={value} value={value}>
                        {filterLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              {list}
            </div>
          ) : null}
          {showDetail ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {runId === null ? (
                <AgentMeshEmpty
                  icon={<CpuIcon />}
                  title={gt`Select a run`}
                  description={gt`Its agents and report show here.`}
                />
              ) : (
                <>
                  {wide ? null : (
                    <div className="border-b p-1">
                      <Button size="sm" variant="ghost" onClick={() => selectRun(null)}>
                        <ArrowLeftIcon />
                        {gt`Back to the list`}
                      </Button>
                    </div>
                  )}
                  <AgentMeshRunDetail
                    key={runId}
                    environmentId={environmentId}
                    runId={runId}
                    listRun={allRuns.find((run) => run.runId === runId)}
                    detail={detail}
                    onChanged={refresh}
                  />
                </>
              )}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

export function AgentMeshPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const installed = useAgentMeshInstalled();

  if (installed === false) return <Navigate to="/" replace />;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {environmentId === null ? (
          <>
            <PageHeader />
            <AgentMeshEmpty
              icon={<UnplugIcon />}
              title={gt`No environment connected`}
              description={gt`Connect an environment to see its AgentMesh runs.`}
            />
          </>
        ) : installed === null ? (
          <>
            <PageHeader />
            <div className="flex flex-1 items-center justify-center">
              <Spinner />
            </div>
          </>
        ) : (
          <AgentMeshWorkspace environmentId={environmentId} />
        )}
      </div>
    </SidebarInset>
  );
}
