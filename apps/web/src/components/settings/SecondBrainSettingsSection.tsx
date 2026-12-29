import {
  AlertTriangleIcon,
  FolderIcon,
  GitBranchIcon,
  RefreshCwIcon,
  SaveIcon,
} from "lucide-react";
import { useState } from "react";
import { useGT } from "gt-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import {
  brainConfigQuery,
  brainSetVaultPathCommand,
  brainSyncCommand,
} from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const EMPTY_BRAIN_CONFIG_INPUT = {};

export function SecondBrainSettingsSection() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const configAtom =
    environmentId === null
      ? null
      : brainConfigQuery({ environmentId, input: EMPTY_BRAIN_CONFIG_INPUT });
  const configQuery = useEnvironmentQuery(configAtom);
  const setVaultPath = useAtomCommand(brainSetVaultPathCommand);
  const syncBrain = useAtomCommand(brainSyncCommand);

  const [draftPath, setDraftPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const config = configQuery.data;
  const currentVaultPath = config?.vaultPath ?? "";
  const inputValue = draftPath ?? currentVaultPath;
  const trimmedInput = inputValue.trim();
  const hasUnsavedChange = trimmedInput.length > 0 && trimmedInput !== currentVaultPath;

  const handleSaveVaultPath = async () => {
    if (environmentId === null || trimmedInput.length === 0) return;
    setSaving(true);
    try {
      const result = await setVaultPath({
        environmentId,
        input: { vaultPath: trimmedInput },
      });
      if (result._tag === "Success") {
        toastManager.add({
          type: result.value.ok ? "success" : "error",
          title: result.value.ok
            ? gt`Second Brain directory updated`
            : gt`Could not update Second Brain directory`,
          description: result.value.message || result.value.vaultPath,
        });
        if (result.value.ok) {
          setDraftPath(null);
          configQuery.refresh();
        }
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not update Second Brain directory`,
          description: gt`Check that the path is valid and accessible on the host.`,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSyncNow = async () => {
    if (environmentId === null) return;
    setSyncing(true);
    try {
      const result = await syncBrain({ environmentId, input: {} });
      if (result._tag === "Success") {
        toastManager.add({
          type: result.value.ok ? "success" : "warning",
          title: result.value.ok ? gt`Second Brain synced` : gt`Sync finished with warnings`,
          description: result.value.output || gt`Completed sync check.`,
        });
        configQuery.refresh();
      } else {
        toastManager.add({
          type: "error",
          title: gt`Second Brain sync failed`,
          description: gt`Could not run agentmesh brain sync.`,
        });
      }
    } finally {
      setSyncing(false);
    }
  };

  return (
    <SettingsSection
      id="second-brain"
      title={gt`Second Brain`}
      description={gt`Configure the shared Second Brain directory and monitor Git sync status.`}
    >
      {environmentId === null ? (
        <SettingsRow
          title={gt`Second Brain directory`}
          description={gt`Connect to a primary environment to configure your Second Brain vault.`}
        />
      ) : configQuery.isPending && config === null ? (
        <SettingsRow
          title={gt`Second Brain directory`}
          description={gt`Loading Second Brain configuration...`}
          control={<Spinner size="sm" />}
        />
      ) : config !== null && !config.available ? (
        <SettingsRow
          title={gt`Second Brain unavailable`}
          description={gt`Install the agentmesh CLI on the host to manage your Second Brain vault.`}
          control={
            <Button size="sm" variant="outline" onClick={() => configQuery.refresh()}>
              <RefreshCwIcon className="size-3.5" />
              <span>{gt`Retry`}</span>
            </Button>
          }
        />
      ) : (
        <>
          <SettingsRow
            id="second-brain-directory"
            title={gt`Vault directory`}
            description={gt`Local folder where shared Second Brain notes, decisions, and memory live.`}
            status={
              <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative flex flex-1 items-center">
                  <FolderIcon className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
                  <Input
                    value={inputValue}
                    onChange={(event) => setDraftPath(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && hasUnsavedChange && !saving) {
                        event.preventDefault();
                        void handleSaveVaultPath();
                      }
                    }}
                    placeholder={gt`e.g. C:\\Users\\you\\SecondBrain or ~/second-brain`}
                    aria-label={gt`Second Brain directory path`}
                    className="pl-8 font-mono text-xs"
                  />
                </div>
                <Button
                  size="sm"
                  disabled={saving || !hasUnsavedChange}
                  onClick={() => void handleSaveVaultPath()}
                >
                  {saving ? <Spinner size="sm" /> : <SaveIcon className="size-3.5" />}
                  <span>{gt`Save`}</span>
                </Button>
              </div>
            }
          />
          <SettingsRow
            id="second-brain-sync"
            title={gt`Git sync status`}
            description={
              config?.gitStatus
                ? config.gitStatus
                : config?.gitSyncEnabled
                  ? gt`Git sync is enabled for this vault.`
                  : gt`Git sync is not configured for this vault.`
            }
            status={
              config ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge variant={config.gitSyncEnabled ? "success" : "secondary"} size="sm">
                    <GitBranchIcon className="size-3" />
                    <span>{config.gitSyncEnabled ? gt`Git Sync On` : gt`Git Sync Off`}</span>
                  </Badge>
                  <Badge variant={config.queuedWrites > 0 ? "info" : "outline"} size="sm">
                    {gt`Queued writes: ${{ count: config.queuedWrites }}`}
                  </Badge>
                  {config.conflicts > 0 ? (
                    <Badge variant="warning" size="sm">
                      <AlertTriangleIcon className="size-3" />
                      <span>{gt`Conflicts: ${{ count: config.conflicts }}`}</span>
                    </Badge>
                  ) : (
                    <Badge variant="outline" size="sm">
                      {gt`Conflicts: 0`}
                    </Badge>
                  )}
                </div>
              ) : null
            }
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={syncing || environmentId === null}
                onClick={() => void handleSyncNow()}
              >
                {syncing ? (
                  <Spinner size="sm" />
                ) : (
                  <RefreshCwIcon className="size-3.5" />
                )}
                <span>{gt`Sync Now`}</span>
              </Button>
            }
          />
        </>
      )}
    </SettingsSection>
  );
}
