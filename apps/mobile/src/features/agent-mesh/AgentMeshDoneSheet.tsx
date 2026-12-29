import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { agentMeshEnvironment } from "../../state/agentMesh";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Card, reportFailure } from "../workflows/WorkflowStepCard";
import type { AgentMeshRunParams } from "./AgentMeshRunRouteScreen";

/** "Mark done": the completion checks, their output, and closing without them. */
export function AgentMeshDoneSheet({ route }: StaticScreenProps<AgentMeshRunParams>) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const { runId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const detail = useEnvironmentQuery(
    agentMeshEnvironment.runDetail({ environmentId, input: { runId } }),
  );
  const canOperate = useAtomValue(agentMeshEnvironment.markRunDone.permissionAtom(environmentId));
  const markRunDone = useAtomCommand(agentMeshEnvironment.markRunDone, {
    label: "agentmesh mark done",
    reportFailure: false,
  });
  const [busy, setBusy] = useState<"check" | "skip" | null>(null);

  const run = detail.data?.run ?? null;
  const gate = run?.gate;
  const running = gate?.state === "running" || busy === "check";
  const closed = run?.status === "done";

  const close = async (skipGate: boolean) => {
    setBusy(skipGate ? "skip" : "check");
    const result = await markRunDone({ environmentId, input: { runId, skipGate } });
    setBusy(null);
    reportFailure(gt`Could not close the run`, result);
    detail.refresh();
    if (result._tag === "Success" && skipGate) navigation.goBack();
  };

  const description =
    detail.data === null
      ? (detail.error ?? gt`Loading the run…`)
      : run === null
        ? gt`AgentMesh no longer lists this run.`
        : running
          ? gt`The checks are running. They can take a while, and they carry on if you close this window.`
          : gate?.state === "failed"
            ? gt`The completion checks did not pass.`
            : gate?.state === "passed"
              ? gt`The completion checks passed.`
              : closed
                ? gt`This run is closed.`
                : gt`AgentMesh can run the project's build, tests and review before it closes the run.`;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Mark run done`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScreenScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-4 pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <Text accessibilityLiveRegion="polite" className="text-sm text-foreground">
            {description}
          </Text>
          {running ? (
            <View className="items-center py-4">
              <AppActivityIndicator colorClassName="accent-foreground-muted" />
            </View>
          ) : gate?.output ? (
            <Card>
              <Text selectable className="font-mono text-xs text-foreground">
                {gate.output}
              </Text>
            </Card>
          ) : null}
          {run === null || closed || running ? null : (
            <>
              <Button
                fullWidth
                tone="primary"
                label={gate ? gt`Run checks again` : gt`Run checks and close`}
                disabled={!canOperate || busy !== null}
                onPress={() => void close(false)}
              />
              <Button
                fullWidth
                label={gt`Close without checks`}
                disabled={!canOperate || busy !== null}
                loading={busy === "skip"}
                onPress={() => void close(true)}
              />
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
