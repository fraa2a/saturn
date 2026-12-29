import { useAtomValue } from "@effect/atom-react";
import type { AgentMeshSetRunStatusValue, AgentMeshWorker } from "@t3tools/contracts/agentMesh";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { agentMeshEnvironment } from "../../state/agentMesh";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { Card, reportFailure } from "../workflows/WorkflowStepCard";
import { WORKFLOW_TONE_CLASS } from "../workflows/WorkflowsScreen";
import { RunStatusText, WORKER_STATUS } from "./agentMeshShared";

export type AgentMeshRunParams = {
  readonly environmentId: string;
  readonly runId: string;
};

const SETTABLE_STATUSES = [
  { value: "running", label: msg("Mark as running") },
  { value: "waiting_user", label: msg("Mark as needing you") },
  { value: "waiting_quota", label: msg("Mark as waiting for quota") },
  { value: "paused", label: msg("Mark as paused") },
] as const;

function WorkerCard(props: {
  readonly worker: AgentMeshWorker;
  readonly canSend: boolean;
  readonly canOperate: boolean;
  readonly interrupting: boolean;
  readonly onSend: () => void;
  readonly onInterrupt: () => void;
}) {
  const { worker } = props;
  const gt = useGT();
  const m = useMessages();
  const active = worker.status === "running" || worker.status === "waiting";
  const model = worker.model ? `${worker.provider}/${worker.model}` : worker.provider;
  return (
    <Card>
      <View className="flex-row items-center justify-between gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
          {worker.role}
        </Text>
        <Text
          className={cn(
            "font-t3-medium text-xs",
            WORKFLOW_TONE_CLASS[WORKER_STATUS[worker.status].tone],
          )}
        >
          {m(WORKER_STATUS[worker.status].label)}
        </Text>
      </View>
      <Text className="text-xs text-foreground-muted">{model}</Text>
      {worker.title ? <Text className="text-sm text-foreground">{worker.title}</Text> : null}
      {worker.activity && active ? (
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {worker.activity}
        </Text>
      ) : null}
      {worker.error ? <Text className="text-xs text-danger-foreground">{worker.error}</Text> : null}
      <Text selectable className="font-mono text-2xs text-foreground-muted">
        {worker.sessionId}
        {worker.contextTokens && worker.contextWindow
          ? ` · ${Math.round((worker.contextTokens / worker.contextWindow) * 100)}%`
          : null}
      </Text>
      {props.canSend || active ? (
        <View className="flex-row flex-wrap gap-2 pt-1">
          {props.canSend ? (
            <Button
              size="compact"
              label={gt`Send message`}
              disabled={!props.canOperate}
              onPress={props.onSend}
            />
          ) : null}
          {active ? (
            <Button
              size="compact"
              icon="stop.fill"
              label={gt`Interrupt`}
              disabled={!props.canOperate}
              loading={props.interrupting}
              onPress={props.onInterrupt}
            />
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

export function AgentMeshRunRouteScreen({ route }: StaticScreenProps<AgentMeshRunParams>) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const { runId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const detail = useEnvironmentQuery(
    agentMeshEnvironment.runDetail({ environmentId, input: { runId } }),
  );
  const canOperate = useAtomValue(agentMeshEnvironment.setRunStatus.permissionAtom(environmentId));
  const steerWorker = useAtomCommand(agentMeshEnvironment.steerWorker, {
    label: "agentmesh message",
    reportFailure: false,
  });
  const interruptWorker = useAtomCommand(agentMeshEnvironment.interruptWorker, {
    label: "agentmesh interrupt",
    reportFailure: false,
  });
  const setRunStatus = useAtomCommand(agentMeshEnvironment.setRunStatus, {
    label: "agentmesh status",
    reportFailure: false,
  });
  const [interrupting, setInterrupting] = useState<string | null>(null);

  const run = detail.data?.run ?? null;

  const send = (worker: AgentMeshWorker) => {
    const active = worker.status === "running" || worker.status === "waiting";
    void Dialog.prompt({
      title: gt`Message ${{ role: worker.role }}`,
      message: active
        ? gt`The agent reads it during its current turn.`
        : gt`This agent is not working. Your message starts a new turn.`,
      initialValue: "",
      confirmText: gt`Send`,
      onConfirm: (value) => {
        const message = value.trim();
        if (!message) return;
        void steerWorker({
          environmentId,
          input: { sessionId: worker.sessionId, message },
        }).then((result) => {
          reportFailure(gt`Could not send the message`, result);
          if (result._tag === "Success") Dialog.alert(gt`Message sent`, result.value.output);
          detail.refresh();
        });
      },
    });
  };
  const interrupt = async (worker: AgentMeshWorker) => {
    setInterrupting(worker.sessionId);
    const result = await interruptWorker({
      environmentId,
      input: { sessionId: worker.sessionId },
    });
    setInterrupting(null);
    reportFailure(gt`Could not interrupt the agent`, result);
    detail.refresh();
  };
  const changeStatus = async (status: AgentMeshSetRunStatusValue) => {
    const result = await setRunStatus({ environmentId, input: { runId, status } });
    reportFailure(gt`Could not change the status`, result);
    detail.refresh();
  };
  const pickStatus = () =>
    void Dialog.choose(
      gt`Changes the label, not the agents`,
      SETTABLE_STATUSES.filter((option) => option.value !== run?.status).map((option) => ({
        text: m(option.label),
        onPress: () => void changeStatus(option.value),
      })),
    );
  const openDone = () => navigation.navigate("AgentMeshDone", { environmentId, runId });

  return (
    <SettingsScreen
      title={gt({ context: "noun, page title for one workflow run" })`Run`}
      actions={[
        { accessibilityLabel: gt`Refresh`, icon: "arrow.clockwise", onPress: detail.refresh },
      ]}
    >
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {detail.data === null ? (
          detail.error === null ? (
            <EmptyState variant="plain" title={gt`Loading the run…`} detail={gt`One moment.`} />
          ) : (
            <EmptyState
              variant="plain"
              title={gt`Could not read the run`}
              detail={detail.error}
              actionLabel={gt`Retry`}
              onAction={detail.refresh}
            />
          )
        ) : run === null ? (
          <EmptyState
            variant="plain"
            title={gt`Run not found`}
            detail={gt`AgentMesh no longer lists this run.`}
          />
        ) : (
          <>
            <View className="gap-1 px-1">
              <Text className="font-t3-bold text-lg text-foreground">{run.title}</Text>
              <Text selectable className="text-xs text-foreground-muted">
                {`${run.project} · ${run.runId}`}
                {run.orchestrator
                  ? ` · ${gt`Lead: ${{ lead: run.orchestrator }}`} (${run.orchestratorState})`
                  : null}
              </Text>
              <RunStatusText status={run.status} />
              {run.note ? (
                <Text className="pt-1 text-sm text-foreground-muted">{run.note}</Text>
              ) : null}
            </View>
            <View className="flex-row flex-wrap gap-2">
              {run.status === "done" || run.status === "cancelled" ? null : (
                <Button
                  size="compact"
                  tone="primary"
                  icon="checkmark"
                  label={gt`Mark done`}
                  disabled={!canOperate}
                  onPress={openDone}
                />
              )}
              {run.gate ? (
                <Button
                  size="compact"
                  tone={run.gate.state === "failed" ? "danger" : "secondary"}
                  label={
                    run.gate.state === "running"
                      ? gt`Checks running`
                      : run.gate.state === "failed"
                        ? gt`Checks failed`
                        : gt`Checks passed`
                  }
                  onPress={openDone}
                />
              ) : null}
              <Button
                size="compact"
                label={gt`Set status`}
                disabled={!canOperate}
                onPress={pickStatus}
              />
            </View>
            {canOperate ? null : (
              <Text className="text-xs text-foreground-muted">
                {gt`This connection can read AgentMesh but not control it.`}
              </Text>
            )}
            <Text className="px-1 pt-2 font-t3-medium text-sm text-foreground">{gt`Agents`}</Text>
            {detail.data.workers.length === 0 ? (
              <Text className="px-1 text-sm text-foreground-muted">
                {gt`No agents at work on this run.`}
              </Text>
            ) : (
              detail.data.workers.map((worker) => (
                <WorkerCard
                  key={worker.sessionId}
                  worker={worker}
                  canSend={run.status !== "cancelled"}
                  canOperate={canOperate}
                  interrupting={interrupting === worker.sessionId}
                  onSend={() => send(worker)}
                  onInterrupt={() => void interrupt(worker)}
                />
              ))
            )}
            {detail.data.report ? (
              <>
                <Text className="px-1 pt-2 font-t3-medium text-sm text-foreground">
                  {gt`Report`}
                </Text>
                <Card>
                  <Text selectable className="font-mono text-xs text-foreground">
                    {detail.data.report}
                  </Text>
                </Card>
              </>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
