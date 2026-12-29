import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { agentMeshEnvironment } from "../../state/agentMesh";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { Card, reportFailure } from "../workflows/WorkflowStepCard";

export type SecondBrainParams = { readonly environmentId: string };

export function SecondBrainRouteScreen({ route }: StaticScreenProps<SecondBrainParams>) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const query = useEnvironmentQuery(agentMeshEnvironment.brainConfig({ environmentId, input: {} }));
  const canOperate = useAtomValue(agentMeshEnvironment.brainSync.permissionAtom(environmentId));
  const setVaultPath = useAtomCommand(agentMeshEnvironment.brainSetVaultPath, {
    label: "second brain directory",
    reportFailure: false,
  });
  const syncBrain = useAtomCommand(agentMeshEnvironment.brainSync, {
    label: "second brain sync",
    reportFailure: false,
  });
  const [draftPath, setDraftPath] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "sync" | null>(null);

  const config = query.data;
  const inputValue = draftPath ?? config?.vaultPath ?? "";
  const vaultPath = inputValue.trim();
  const unsaved = vaultPath.length > 0 && vaultPath !== (config?.vaultPath ?? "");

  const save = async () => {
    setBusy("save");
    const result = await setVaultPath({ environmentId, input: { vaultPath } });
    setBusy(null);
    reportFailure(gt`Could not update Second Brain directory`, result);
    if (result._tag !== "Success") return;
    Dialog.alert(
      result.value.ok
        ? gt`Second Brain directory updated`
        : gt`Could not update Second Brain directory`,
      result.value.message || result.value.vaultPath,
    );
    if (result.value.ok) {
      setDraftPath(null);
      query.refresh();
    }
  };
  const sync = async () => {
    setBusy("sync");
    const result = await syncBrain({ environmentId, input: {} });
    setBusy(null);
    reportFailure(gt`Second Brain sync failed`, result);
    if (result._tag !== "Success") return;
    Dialog.alert(
      result.value.ok ? gt`Second Brain synced` : gt`Sync finished with warnings`,
      result.value.output || gt`Completed sync check.`,
    );
    query.refresh();
  };

  return (
    <SettingsScreen title={gt`Second Brain`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {config === null ? (
          query.error === null ? (
            <EmptyState
              variant="plain"
              title={gt`Loading Second Brain configuration...`}
              detail={gt`One moment.`}
            />
          ) : (
            <EmptyState
              variant="plain"
              title={gt`Second Brain unavailable`}
              detail={query.error}
              actionLabel={gt`Retry`}
              onAction={query.refresh}
            />
          )
        ) : !config.available ? (
          <EmptyState
            variant="plain"
            title={gt`Second Brain unavailable`}
            detail={gt`The agentmesh CLI on the host did not answer.`}
            actionLabel={gt`Retry`}
            onAction={query.refresh}
          />
        ) : (
          <>
            <Card>
              <Text className="font-t3-medium text-base text-foreground">
                {gt`Vault directory`}
              </Text>
              <Text className="text-sm text-foreground-muted">
                {gt`Local folder where shared Second Brain notes, decisions, and memory live.`}
              </Text>
              <TextInput
                value={inputValue}
                onChangeText={setDraftPath}
                editable={canOperate && busy !== "save"}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={gt`Second Brain directory path`}
              />
              <Button
                size="compact"
                tone="primary"
                label={gt`Save`}
                disabled={!canOperate || !unsaved || busy !== null}
                loading={busy === "save"}
                onPress={() => void save()}
              />
            </Card>
            <Card>
              <Text className="font-t3-medium text-base text-foreground">
                {gt`Git sync status`}
              </Text>
              <Text className="text-sm text-foreground-muted">
                {config.gitStatus
                  ? config.gitStatus
                  : config.gitSyncEnabled
                    ? gt`Git sync is enabled for this vault.`
                    : gt`Git sync is not configured for this vault.`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {[
                  config.gitSyncEnabled ? gt`Git Sync On` : gt`Git Sync Off`,
                  gt`Queued writes: ${{ count: config.queuedWrites }}`,
                  gt`Conflicts: ${{ count: config.conflicts }}`,
                ].join(" · ")}
              </Text>
              <Button
                size="compact"
                label={gt`Sync Now`}
                disabled={!canOperate || busy !== null}
                loading={busy === "sync"}
                onPress={() => void sync()}
              />
            </Card>
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
