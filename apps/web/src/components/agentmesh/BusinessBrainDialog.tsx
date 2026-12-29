import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BrainCircuitIcon, CheckCircle2Icon, FolderPlusIcon } from "lucide-react";
import { useState } from "react";
import { brainSyncInstructionsCommand } from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

const DEFAULT_DEPARTMENTS = ["Engineering", "Operations", "Product", "Growth", "Finance"];

function buildDefaultInstructions(companyName: string, departments: ReadonlyArray<string>): string {
  const heading = companyName.trim() || "Business Brain Workspace";
  const deptLines =
    departments.length > 0
      ? departments.map((dept) => `- ${dept}/: notes, playbooks, and decisions for ${dept}.`).join("\n")
      : "- Add department folders as your workspace grows.";

  return `# ${heading}

## Purpose
This workspace is the shared operating memory for all AI agents (Claude, Codex, Gemini, and Saturn).
CLAUDE.md, AGENTS.md, and GEMINI.md are kept in sync from a single source.

## Workspace Structure
${deptLines}

## Guided Onboarding Interview
When asked to onboard or update this workspace, interview the owner with concise questions covering:
1. Core mission, customers, and active priorities for this quarter.
2. Recurring workflows that should be turned into reusable skills under .agents/skills/.
3. Decision boundaries: what agents can ship directly vs what requires human approval.
4. Tools, repositories, and key documents each department owns.

## Operating Rules
- Keep responses concise and grounded in files inside this workspace.
- Record durable decisions and playbooks in the relevant department folder.
- Ask for approval before taking external or irreversible actions.
`;
}

export function BusinessBrainDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly defaultWorkspaceRoot?: string | undefined;
}) {
  const { open, onOpenChange, environmentId, defaultWorkspaceRoot } = props;
  const syncInstructions = useAtomCommand(brainSyncInstructionsCommand);
  const [workspaceRoot, setWorkspaceRoot] = useState(defaultWorkspaceRoot ?? "");
  const [companyName, setCompanyName] = useState("");
  const [selectedDepartments, setSelectedDepartments] = useState<string[]>([
    "Engineering",
    "Operations",
    "Product",
  ]);
  const [customDepartment, setCustomDepartment] = useState("");
  const [content, setContent] = useState(() =>
    buildDefaultInstructions("", ["Engineering", "Operations", "Product"]),
  );
  const [submitting, setSubmitting] = useState(false);
  const [lastSyncedFiles, setLastSyncedFiles] = useState<ReadonlyArray<string> | null>(null);

  const toggleDepartment = (dept: string) => {
    setSelectedDepartments((prev) =>
      prev.includes(dept) ? prev.filter((item) => item !== dept) : [...prev, dept],
    );
  };

  const addCustomDepartment = () => {
    const trimmed = customDepartment.trim();
    if (!trimmed) return;
    if (!selectedDepartments.includes(trimmed)) {
      setSelectedDepartments((prev) => [...prev, trimmed]);
    }
    setCustomDepartment("");
  };

  const regenerateTemplate = () => {
    setContent(buildDefaultInstructions(companyName, selectedDepartments));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (environmentId === null) {
      toastManager.add({
        type: "error",
        title: "No connected environment",
        description: "Connect to a Saturn environment first.",
      });
      return;
    }
    const trimmedRoot = workspaceRoot.trim();
    if (!trimmedRoot) {
      toastManager.add({
        type: "error",
        title: "Workspace path required",
        description: "Enter the absolute path to your workspace folder.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await syncInstructions({
        environmentId,
        input: {
          workspaceRoot: trimmedRoot,
          content,
          departments: selectedDepartments,
        },
      });
      if (result._tag === "Success") {
        setLastSyncedFiles(result.value.writtenFiles);
        toastManager.add({
          type: "success",
          title: "Business Brain synced",
          description: `Synced CLAUDE.md, AGENTS.md, and GEMINI.md (${result.value.createdDepartments.length} department folders ready).`,
        });
      } else {
        toastManager.add({
          type: "error",
          title: "Sync failed",
          description: "Verify the workspace path exists and is writable.",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BrainCircuitIcon className="size-4" />
            <span>Business Brain Setup</span>
          </DialogTitle>
          <DialogDescription>
            Create department folders and atomically sync identical CLAUDE.md, AGENTS.md, and
            GEMINI.md instruction files from one source.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form id="business-brain-setup-form" onSubmit={handleSubmit} className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="brain-workspace-root">Workspace folder</Label>
              <Input
                id="brain-workspace-root"
                placeholder="C:\Users\you\Workspace or /Users/you/workspace"
                value={workspaceRoot}
                onChange={(event) => setWorkspaceRoot(event.currentTarget.value)}
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="brain-company-name">Workspace or company name</Label>
              <div className="flex gap-2">
                <Input
                  id="brain-company-name"
                  placeholder="Acme Corp"
                  value={companyName}
                  onChange={(event) => setCompanyName(event.currentTarget.value)}
                />
                <Button type="button" variant="outline" size="sm" onClick={regenerateTemplate}>
                  Refresh template
                </Button>
              </div>
            </div>

            <div className="grid gap-2">
              <Label>Department folders</Label>
              <div className="flex flex-wrap gap-1.5">
                {Array.from(new Set([...DEFAULT_DEPARTMENTS, ...selectedDepartments])).map(
                  (dept) => {
                    const active = selectedDepartments.includes(dept);
                    return (
                      <Button
                        key={dept}
                        type="button"
                        size="xs"
                        variant={active ? "default" : "outline"}
                        onClick={() => toggleDepartment(dept)}
                      >
                        {dept}
                      </Button>
                    );
                  },
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="Add custom department..."
                  value={customDepartment}
                  onChange={(event) => setCustomDepartment(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addCustomDepartment();
                    }
                  }}
                />
                <Button type="button" variant="outline" size="sm" onClick={addCustomDepartment}>
                  <FolderPlusIcon className="size-3.5" />
                  <span>Add</span>
                </Button>
              </div>
            </div>

            <div className="grid gap-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="brain-instructions-content">
                  Unified instructions (CLAUDE.md, AGENTS.md, GEMINI.md)
                </Label>
                <Badge variant="secondary" size="sm">
                  3 files synced
                </Badge>
              </div>
              <Textarea
                id="brain-instructions-content"
                rows={10}
                value={content}
                onChange={(event) => setContent(event.currentTarget.value)}
                className="font-mono text-xs"
              />
            </div>

            {lastSyncedFiles ? (
              <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <CheckCircle2Icon className="size-3.5 text-emerald-500" />
                  <span>Synced files</span>
                </div>
                {lastSyncedFiles.map((file) => (
                  <span key={file} className="truncate font-mono text-muted-foreground">
                    {file}
                  </span>
                ))}
              </div>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button type="submit" form="business-brain-setup-form" disabled={submitting}>
            {submitting ? "Syncing..." : "Sync Business Brain"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
