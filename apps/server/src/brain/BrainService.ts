import {
  BrainError,
  type BrainSaveSkillInput,
  type BrainSaveSkillResult,
  type BrainSyncInstructionsInput,
  type BrainSyncInstructionsResult,
} from "@t3tools/contracts/brain";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

const INSTRUCTION_FILENAMES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md"] as const;

function sanitizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function sanitizeDepartmentName(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/\.\./g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .trim();
}

function formatSkillMarkdown(input: {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}): string {
  const safeName = input.name.replace(/\r?\n/g, " ").trim();
  const safeDescription = input.description.replace(/\r?\n/g, " ").trim();
  const body = input.instructions.trim();
  return `---\nname: ${safeName}\ndescription: ${safeDescription}\n---\n\n${body}\n`;
}

export class BrainService extends Context.Service<
  BrainService,
  {
    readonly syncWorkspaceInstructions: (
      input: BrainSyncInstructionsInput,
    ) => Effect.Effect<BrainSyncInstructionsResult, BrainError>;
    readonly saveAsSkill: (
      input: BrainSaveSkillInput,
    ) => Effect.Effect<BrainSaveSkillResult, BrainError>;
  }
>()("saturn/brain/BrainService") {}

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;

  const writeAtomic = Effect.fn("BrainService.writeAtomic")(function* (
    targetPath: string,
    content: string,
  ) {
    const dir = path.dirname(targetPath);
    yield* fileSystem.makeDirectory(dir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new BrainError({
            message: `Failed to create directory ${dir}.`,
            cause,
          }),
      ),
    );
    const tempPath = `${targetPath}.saturn-tmp-${process.pid}-${Date.now()}`;
    yield* fileSystem.writeFileString(tempPath, content).pipe(
      Effect.mapError(
        (cause) =>
          new BrainError({
            message: `Failed to write temporary file for ${targetPath}.`,
            cause,
          }),
      ),
    );
    yield* fileSystem.rename(tempPath, targetPath).pipe(
      Effect.catch(() =>
        // On Windows, renaming over an existing file can fail on some filesystems; fall back cleanly.
        fileSystem.writeFileString(targetPath, content).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
        ),
      ),
      Effect.mapError(
        (cause) =>
          new BrainError({
            message: `Failed to write ${targetPath}.`,
            cause,
          }),
      ),
    );
  });

  const syncWorkspaceInstructions: BrainService["Service"]["syncWorkspaceInstructions"] =
    Effect.fn("BrainService.syncWorkspaceInstructions")(function* (input) {
      const workspaceRoot = path.resolve(input.workspaceRoot);
      const stat = yield* fileSystem.stat(workspaceRoot).pipe(
        Effect.mapError(
          (cause) =>
            new BrainError({
              message: `Workspace root does not exist: ${workspaceRoot}`,
              cause,
            }),
        ),
      );
      if (stat.type !== "Directory") {
        return yield* new BrainError({
          message: `Workspace root is not a directory: ${workspaceRoot}`,
        });
      }

      const normalizedContent = input.content.endsWith("\n")
        ? input.content
        : `${input.content}\n`;

      const writtenFiles: Array<string> = [];
      for (const fileName of INSTRUCTION_FILENAMES) {
        const filePath = path.join(workspaceRoot, fileName);
        yield* writeAtomic(filePath, normalizedContent);
        writtenFiles.push(filePath);
      }

      const createdDepartments: Array<string> = [];
      const seenDepartments = new Set<string>();
      for (const rawDepartment of input.departments ?? []) {
        const deptName = sanitizeDepartmentName(rawDepartment);
        if (!deptName || seenDepartments.has(deptName.toLowerCase())) continue;
        seenDepartments.add(deptName.toLowerCase());

        const deptDir = path.join(workspaceRoot, deptName);
        const relative = path.relative(workspaceRoot, deptDir);
        if (relative.startsWith("..") || path.isAbsolute(relative)) continue;

        yield* fileSystem.makeDirectory(deptDir, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new BrainError({
                message: `Failed to create department folder ${deptName}.`,
                cause,
              }),
          ),
        );

        const readmePath = path.join(deptDir, "README.md");
        const exists = yield* fileSystem.exists(readmePath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          const starter = `# ${deptName}\n\nDepartment notes, workflows, and decisions for ${deptName}.\n`;
          yield* writeAtomic(readmePath, starter);
        }
        createdDepartments.push(deptDir);
      }

      return {
        workspaceRoot,
        writtenFiles,
        createdDepartments,
      } satisfies BrainSyncInstructionsResult;
    });

  const saveAsSkill: BrainService["Service"]["saveAsSkill"] = Effect.fn(
    "BrainService.saveAsSkill",
  )(function* (input) {
    const slug = sanitizeSlug(input.slug);
    if (!slug) {
      return yield* new BrainError({
        message: "Skill slug must contain at least one letter or number.",
      });
    }

    let baseRoot: string;
    if (input.scope === "global") {
      baseRoot = homeDirectory;
    } else {
      if (!input.workspaceRoot) {
        return yield* new BrainError({
          message: "Workspace root is required when saving a workspace-scoped skill.",
        });
      }
      baseRoot = path.resolve(input.workspaceRoot);
    }

    const skillDir = path.join(baseRoot, ".agents", "skills", slug);
    const skillPath = path.join(skillDir, "SKILL.md");
    const markdown = formatSkillMarkdown({
      name: input.name,
      description: input.description,
      instructions: input.instructions,
    });

    yield* writeAtomic(skillPath, markdown);

    return {
      path: skillPath,
      slug,
      scope: input.scope,
    } satisfies BrainSaveSkillResult;
  });

  return BrainService.of({
    syncWorkspaceInstructions,
    saveAsSkill,
  });
});

export const layer = Layer.effect(BrainService, make);
