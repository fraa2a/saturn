import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrainSaveSkillScope } from "@t3tools/contracts/brain";
import { SparklesIcon } from "lucide-react";
import { useState } from "react";
import { brainSaveAsSkillCommand } from "../../state/saturn";
import { useAtomCommand } from "../../state/use-atom-command";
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

function toSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function SaveAsSkillDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | null | undefined;
  readonly initialName?: string | undefined;
  readonly initialInstructions?: string | undefined;
}) {
  const { open, onOpenChange, environmentId, workspaceRoot, initialName, initialInstructions } =
    props;
  const saveSkill = useAtomCommand(brainSaveAsSkillCommand);
  const [name, setName] = useState(initialName ?? "");
  const [slug, setSlug] = useState(() => toSlug(initialName ?? ""));
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<BrainSaveSkillScope>(
    workspaceRoot ? "workspace" : "global",
  );
  const [instructions, setInstructions] = useState(
    initialInstructions ??
      `# ${initialName || "Reusable Skill"}\n\n## When to use\nDescribe when an agent should load this skill.\n\n## Steps\n1. Inspect relevant context.\n2. Execute the workflow.\n3. Verify the output.\n`,
  );
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedSlug = toSlug(slug || trimmedName);
    const trimmedDesc = description.trim();
    const trimmedBody = instructions.trim();

    if (!trimmedName || !trimmedSlug || !trimmedDesc || !trimmedBody) {
      toastManager.add({
        type: "error",
        title: "Missing fields",
        description: "Fill in skill name, slug, description, and instructions.",
      });
      return;
    }

    if (scope === "workspace" && !workspaceRoot) {
      toastManager.add({
        type: "error",
        title: "No workspace selected",
        description: "Switch to Global scope or open a thread inside a project workspace.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await saveSkill({
        environmentId,
        input: {
          slug: trimmedSlug,
          name: trimmedName,
          description: trimmedDesc,
          instructions: trimmedBody,
          scope,
          ...(scope === "workspace" && workspaceRoot ? { workspaceRoot } : {}),
        },
      });
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: "Skill saved",
          description: result.value.path,
        });
        onOpenChange(false);
      } else {
        toastManager.add({
          type: "error",
          title: "Failed to save skill",
          description: "Could not write SKILL.md to disk.",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SparklesIcon className="size-4" />
            <span>Save as Skill</span>
          </DialogTitle>
          <DialogDescription>
            Write a reusable SKILL.md into .agents/skills so any agent can invoke this workflow.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form id="save-as-skill-form" onSubmit={handleSubmit} className="grid gap-3">
            <div className="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="skill-name">Skill name</Label>
                <Input
                  id="skill-name"
                  placeholder="Weekly Ops Digest"
                  value={name}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    setName(next);
                    if (!slugEdited) setSlug(toSlug(next));
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="skill-slug">Slug</Label>
                <Input
                  id="skill-slug"
                  placeholder="weekly-ops-digest"
                  value={slug}
                  onChange={(event) => {
                    setSlugEdited(true);
                    setSlug(event.currentTarget.value);
                  }}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="skill-description">Description</Label>
              <Input
                id="skill-description"
                placeholder="When should agents trigger this skill?"
                value={description}
                onChange={(event) => setDescription(event.currentTarget.value)}
              />
            </div>

            <div className="grid gap-1.5">
              <Label>Destination</Label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={scope === "workspace" ? "default" : "outline"}
                  disabled={!workspaceRoot}
                  onClick={() => setScope("workspace")}
                >
                  Workspace (.agents/skills)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={scope === "global" ? "default" : "outline"}
                  onClick={() => setScope("global")}
                >
                  Global (~/.agents/skills)
                </Button>
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="skill-instructions">SKILL.md instructions</Label>
              <Textarea
                id="skill-instructions"
                rows={8}
                value={instructions}
                onChange={(event) => setInstructions(event.currentTarget.value)}
                className="font-mono text-xs"
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="save-as-skill-form" disabled={submitting}>
            {submitting ? "Saving..." : "Save SKILL.md"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
