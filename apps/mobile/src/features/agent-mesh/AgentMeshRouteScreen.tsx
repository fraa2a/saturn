import { useAtomValue } from "@effect/atom-react";
import { approvalResolveInput } from "@t3tools/client-runtime/state/agent-mesh";
import type { AgentMeshRunStatus } from "@t3tools/contracts/agentMesh";
import type { ApprovalItem, ApprovalsResolveInput } from "@t3tools/contracts/approvals";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { agentMeshEnvironment, useAgentMeshEnvironments } from "../../state/agentMesh";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { pushSettingsPage } from "../settings/settings-navigation";
import { Card, reportFailure } from "../workflows/WorkflowStepCard";
import { RUN_STATUS, RunStatusText } from "./agentMeshShared";

/** "open" is every run that is neither done nor cancelled. */
type RunFilter = "open" | "all" | AgentMeshRunStatus;

const STATUSES = Object.keys(RUN_STATUS) as ReadonlyArray<AgentMeshRunStatus>;

const SOURCE_LABELS = {
  agentmesh: msg("AgentMesh run"),
  workflow: msg("Workflow"),
  scheduled_task: msg("Scheduled task draft"),
} as const satisfies Record<ApprovalItem["source"], unknown>;

function ChipRow<Value extends string>(props: {
  readonly options: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
  readonly selected: Value;
  readonly onSelect: (value: Value) => void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
      {props.options.map((option) => (
        <Chip
          key={option.value}
          label={option.label}
          selected={option.value === props.selected}
          onPress={() => props.onSelect(option.value)}
        />
      ))}
    </ScrollView>
  );
}

function RunList(props: { readonly environmentId: EnvironmentId; readonly filter: RunFilter }) {
  const { environmentId, filter } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const runs = useEnvironmentQuery(
    agentMeshEnvironment.runs({
      environmentId,
      input: filter === "open" ? {} : { includeDone: true },
    }),
  );
  if (runs.data === null) {
    return runs.error === null ? (
      <EmptyState variant="plain" title={gt`Loading runs…`} detail={gt`One moment.`} />
    ) : (
      <EmptyState
        variant="plain"
        title={gt`Could not list runs`}
        detail={runs.error}
        actionLabel={gt`Retry`}
        onAction={runs.refresh}
      />
    );
  }
  const visible =
    filter === "open" || filter === "all"
      ? runs.data.runs
      : runs.data.runs.filter((run) => run.status === filter);
  if (visible.length === 0) {
    return (
      <EmptyState
        variant="plain"
        title={gt`No runs`}
        detail={
          filter === "open"
            ? gt`Runs show here when an agent starts one with AgentMesh.`
            : gt`No run has this status.`
        }
      />
    );
  }
  return (
    <ListSection separated>
      {visible.map((run) => (
        <Pressable
          key={run.runId}
          accessibilityRole="button"
          className="gap-1 px-4 py-3 active:bg-subtle"
          onPress={() =>
            pushSettingsPage(navigation, "SettingsAgentMeshRun", {
              environmentId,
              runId: run.runId,
            })
          }
        >
          <Text className="font-t3-medium text-base text-foreground" numberOfLines={2}>
            {run.title}
          </Text>
          <View className="flex-row items-center justify-between gap-2">
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
              {run.project}
            </Text>
            <RunStatusText status={run.status} />
          </View>
        </Pressable>
      ))}
    </ListSection>
  );
}

function ApprovalList({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const approvals = useEnvironmentQuery(
    agentMeshEnvironment.approvals({ environmentId, input: {} }),
  );
  const canResolve = useAtomValue(
    agentMeshEnvironment.resolveApproval.permissionAtom(environmentId),
  );
  const resolveApproval = useAtomCommand(agentMeshEnvironment.resolveApproval, {
    label: "agentmesh approval",
    reportFailure: false,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  if (approvals.data === null) {
    return approvals.error === null ? (
      <EmptyState variant="plain" title={gt`Loading approvals…`} detail={gt`One moment.`} />
    ) : (
      <EmptyState
        variant="plain"
        title={gt`Could not load approvals`}
        detail={approvals.error}
        actionLabel={gt`Retry`}
        onAction={approvals.refresh}
      />
    );
  }
  if (approvals.data.items.length === 0) {
    return (
      <EmptyState
        variant="plain"
        title={gt`Nothing needs you`}
        detail={gt`Questions from runs and workflows, and task drafts from agents, show here.`}
      />
    );
  }

  const resolve = async (item: ApprovalItem, answer?: Partial<ApprovalsResolveInput>) => {
    setBusyId(item.id);
    const result = await resolveApproval({
      environmentId,
      input: approvalResolveInput(item, answer),
    });
    setBusyId(null);
    reportFailure(gt`Could not resolve the approval`, result);
    approvals.refresh();
    if (result._tag === "Success" && result.value.output) {
      Dialog.alert(gt`Done`, result.value.output);
    }
  };
  const reply = (item: ApprovalItem) =>
    void Dialog.prompt({
      title: gt`Reply`,
      message: item.title,
      initialValue: "",
      confirmText: gt`Send`,
      onConfirm: (value) => {
        const message = value.trim();
        if (message) void resolve(item, { action: "reply", message });
      },
    });
  const answer = (item: ApprovalItem, choice: string) =>
    void Dialog.prompt({
      title: gt`Answer "${{ choice }}"`,
      message: `${item.title}\n${gt`Reason (optional)`}`,
      initialValue: "",
      confirmText: gt`Send answer`,
      onConfirm: (value) => {
        const message = value.trim();
        void resolve(item, { choice, ...(message ? { message } : {}) });
      },
    });
  const reject = (item: ApprovalItem, title: string, confirmText: string) =>
    void Dialog.confirm({
      title,
      message: item.title,
      confirmText,
      cancelText: gt({ context: "dismiss a confirmation without doing anything" })`Keep it`,
      destructive: true,
      onConfirm: () => void resolve(item, { action: "reject" }),
    });

  const actions = (item: ApprovalItem) => {
    const disabled = !canResolve || busyId !== null;
    const button = (
      label: string,
      onPress: () => void,
      tone: "primary" | "secondary" | "danger" = "secondary",
    ) => (
      <Button
        key={label}
        size="compact"
        tone={tone}
        label={label}
        disabled={disabled}
        onPress={onPress}
      />
    );
    switch (item.source) {
      case "agentmesh": {
        const { runId } = item;
        return (
          <>
            {runId === undefined ? null : (
              <Button
                size="compact"
                tone="primary"
                label={item.gate ? gt`View checks` : gt`Approve`}
                onPress={() => navigation.navigate("AgentMeshDone", { environmentId, runId })}
              />
            )}
            {item.canReply ? button(gt`Reply`, () => reply(item)) : null}
            {button(
              gt`Cancel run`,
              () => reject(item, gt`Cancel this run?`, gt`Cancel run`),
              "danger",
            )}
          </>
        );
      }
      case "workflow":
        return item.choices ? (
          item.choices.map((choice) => button(choice, () => answer(item, choice)))
        ) : (
          <>
            {button(gt`Approve`, () => void resolve(item), "primary")}
            {button(gt`Reply`, () => reply(item))}
            {button(gt`Reject`, () => void resolve(item, { action: "reject" }), "danger")}
          </>
        );
      case "scheduled_task":
        return (
          <>
            {button(gt`Turn on`, () => void resolve(item), "primary")}
            {button(gt`Delete`, () => reject(item, gt`Delete this draft?`, gt`Delete`), "danger")}
          </>
        );
    }
  };

  return (
    <View className="gap-3">
      {canResolve ? null : (
        <Text className="text-xs text-foreground-muted">
          {gt`This connection can read AgentMesh but not control it.`}
        </Text>
      )}
      {approvals.data.items.map((item) => (
        <Card key={item.id}>
          <Text className="text-xs text-foreground-muted">
            {[m(SOURCE_LABELS[item.source]), item.project].filter(Boolean).join(" · ")}
          </Text>
          {item.gate && item.gate.state !== "passed" ? (
            <Text
              className={
                item.gate.state === "failed"
                  ? "text-xs text-danger-foreground"
                  : "text-xs text-primary-text"
              }
            >
              {item.gate.state === "failed" ? gt`Checks failed` : gt`Checks running`}
            </Text>
          ) : null}
          <Text className="font-t3-medium text-base text-foreground">{item.title}</Text>
          <Text className="text-sm text-foreground-muted" numberOfLines={4}>
            {item.summary}
          </Text>
          <View className="flex-row flex-wrap items-center gap-2 pt-1">{actions(item)}</View>
        </Card>
      ))}
    </View>
  );
}

function AgentMeshWorkspace(props: {
  readonly environmentId: EnvironmentId;
  readonly environments: ReadonlyArray<{ readonly value: EnvironmentId; readonly label: string }>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<"runs" | "approvals">("runs");
  const [filter, setFilter] = useState<RunFilter>("open");
  const runs = useEnvironmentQuery(
    agentMeshEnvironment.runs({
      environmentId,
      input: filter === "open" ? {} : { includeDone: true },
    }),
  );
  const approvals = useEnvironmentQuery(
    agentMeshEnvironment.approvals({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(agentMeshEnvironment.checkWatchdog.permissionAtom(environmentId));
  const checkWatchdog = useAtomCommand(agentMeshEnvironment.checkWatchdog, {
    label: "agentmesh watchdog",
    reportFailure: false,
  });
  const pendingCount = approvals.data?.items.length ?? 0;

  const refresh = () => {
    runs.refresh();
    approvals.refresh();
  };
  const checkStalled = async () => {
    const result = await checkWatchdog({ environmentId, input: {} });
    reportFailure(gt`Could not check for stalled agents`, result);
    if (result._tag === "Success") {
      Dialog.alert(gt`Checked for stalled agents`, result.value.output);
    }
    refresh();
  };
  const filterLabel = (value: RunFilter) =>
    value === "open" ? gt`Open runs` : value === "all" ? gt`All runs` : m(RUN_STATUS[value].label);

  return (
    <SettingsScreen
      title="AgentMesh"
      actions={[
        { accessibilityLabel: gt`Refresh`, icon: "arrow.clockwise", onPress: refresh },
        {
          accessibilityLabel: gt`Check for stalled agents`,
          icon: "exclamationmark.triangle",
          onPress: () => void checkStalled(),
          disabled: !canOperate,
          overflowOnly: true,
        },
        {
          accessibilityLabel: gt`Second Brain settings`,
          icon: "brain",
          onPress: () => pushSettingsPage(navigation, "SettingsSecondBrain", { environmentId }),
          overflowOnly: true,
        },
      ]}
    >
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {props.environments.length > 1 ? (
          <ChipRow
            options={props.environments}
            selected={environmentId}
            onSelect={props.onSelectEnvironment}
          />
        ) : null}
        <SegmentedControl
          role="tab"
          options={[
            { value: "runs", label: gt`Runs` },
            {
              value: "approvals",
              label: pendingCount > 0 ? `${gt`Approvals`} (${pendingCount})` : gt`Approvals`,
            },
          ]}
          selected={tab}
          onSelect={setTab}
        />
        {tab === "runs" ? (
          <>
            <ChipRow
              options={(["open", "all", ...STATUSES] as const).map((value) => ({
                value,
                label: filterLabel(value),
              }))}
              selected={filter}
              onSelect={setFilter}
            />
            <RunList environmentId={environmentId} filter={filter} />
          </>
        ) : (
          <ApprovalList environmentId={environmentId} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

export function AgentMeshRouteScreen() {
  const gt = useGT();
  const { environments, connectedCount, checking } = useAgentMeshEnvironments();
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const environment =
    environments.find((candidate) => candidate.environmentId === picked) ?? environments[0];

  if (!environment) {
    return (
      <SettingsScreen title="AgentMesh">
        {checking ? (
          <EmptyState variant="plain" title={gt`Looking for AgentMesh…`} detail={gt`One moment.`} />
        ) : connectedCount === 0 ? (
          <EmptyState
            variant="plain"
            title={gt`No environment connected`}
            detail={gt`Connect an environment to see its AgentMesh runs.`}
          />
        ) : (
          <EmptyState
            variant="plain"
            title={gt`AgentMesh is not installed`}
            detail={gt`Install AgentMesh on your computer to see its runs here.`}
          />
        )}
      </SettingsScreen>
    );
  }
  return (
    <AgentMeshWorkspace
      key={environment.environmentId}
      environmentId={environment.environmentId}
      environments={environments.map((candidate) => ({
        value: candidate.environmentId,
        label: candidate.label,
      }))}
      onSelectEnvironment={setPicked}
    />
  );
}
