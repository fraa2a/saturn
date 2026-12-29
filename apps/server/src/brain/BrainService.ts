import {
  BrainError,
  type BrainGetConfigInput,
  type BrainGetConfigResult,
  type BrainSaveSkillInput,
  type BrainSaveSkillResult,
  type BrainSetVaultPathInput,
  type BrainSetVaultPathResult,
  type BrainSyncInput,
  type BrainSyncInstructionsInput,
  type BrainSyncInstructionsResult,
  type BrainSyncResult,
} from "@t3tools/contracts/brain";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ProcessRunner from "../processRunner.ts";
import { clearBrainContextCache } from "../saturn/experience/brainSync.ts";

const AGENTMESH_COMMAND = "agentmesh";
const CLI_TIMEOUT = "15 seconds";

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

function parseBrainConfigOutput(configStdout: string, statusStdout: string): BrainGetConfigResult {
  let vaultPath: string | null = null;
  let gitSyncEnabled = false;
  let gitStatus = "";
  let queuedWrites = 0;
  let conflicts = 0;

  const trimmedConfig = configStdout.trim();
  if (trimmedConfig.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmedConfig) as Record<string, unknown>;
      const brain =
        typeof parsed.brain === "object" && parsed.brain !== null
          ? (parsed.brain as Record<string, unknown>)
          : undefined;
      if (typeof brain?.vault_path === "string" && brain.vault_path.trim().length > 0) {
        vaultPath = brain.vault_path.trim();
      } else if (typeof parsed["brain.vault_path"] === "string") {
        vaultPath = parsed["brain.vault_path"].trim() || null;
      }
      if (typeof brain?.git_sync === "boolean") {
        gitSyncEnabled = brain.git_sync;
      } else if (typeof parsed["brain.git_sync"] === "boolean") {
        gitSyncEnabled = parsed["brain.git_sync"];
      }
    } catch {
      // Fall through to line-based parsing.
    }
  }

  for (const rawLine of configStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const vaultMatch = line.match(/^(?:brain\.)?vault_path\s*[:=]\s*(.+)$/i);
    if (vaultMatch && vaultPath === null) {
      const candidate = vaultMatch[1]!.trim().replace(/^["']|["']$/g, "");
      if (candidate && candidate !== "null" && candidate !== "none") {
        vaultPath = candidate;
      }
    }
    const gitSyncMatch = line.match(/^(?:brain\.)?git_sync(?:_enabled)?\s*[:=]\s*(.+)$/i);
    if (gitSyncMatch) {
      const val = gitSyncMatch[1]!.trim().toLowerCase().replace(/^["']|["']$/g, "");
      gitSyncEnabled = val === "true" || val === "1" || val === "yes" || val === "on" || val === "enabled";
    }
  }

  const statusLines: Array<string> = [];
  for (const rawLine of statusStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const vaultMatch = line.match(/^vault(?:\s+path)?\s*[:=]\s*(.+)$/i);
    if (vaultMatch && vaultPath === null) {
      const candidate = vaultMatch[1]!.trim().replace(/^["']|["']$/g, "");
      if (candidate && candidate !== "null" && candidate !== "none") {
        vaultPath = candidate;
      }
    }
    const gitMatch = line.match(/^git(?:\s+status)?\s*[:=]\s*(.+)$/i);
    if (gitMatch) {
      gitStatus = gitMatch[1]!.trim();
      if (/enabled|clean|synced|ahead|behind/i.test(gitStatus) && !/disabled|off/i.test(gitStatus)) {
        gitSyncEnabled = true;
      }
    }
    const queuedMatch = line.match(/queued(?:\s+writes?)?\s*[:=]?\s*(\d+)/i);
    if (queuedMatch) {
      queuedWrites = Number.parseInt(queuedMatch[1]!, 10) || 0;
    }
    const conflictMatch = line.match(/conflicts?\s*[:=]?\s*(\d+)/i);
    if (conflictMatch) {
      conflicts = Number.parseInt(conflictMatch[1]!, 10) || 0;
    }
    statusLines.push(line);
  }

  if (!gitStatus && statusLines.length > 0) {
    gitStatus = statusLines.join(" | ").slice(0, 240);
  }

  return {
    available: true,
    vaultPath,
    gitSyncEnabled,
    gitStatus: gitStatus || "idle",
    queuedWrites,
    conflicts,
  };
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
    readonly getConfig: (
      input: BrainGetConfigInput,
    ) => Effect.Effect<BrainGetConfigResult, BrainError>;
    readonly setVaultPath: (
      input: BrainSetVaultPathInput,
    ) => Effect.Effect<BrainSetVaultPathResult, BrainError>;
    readonly sync: (input: BrainSyncInput) => Effect.Effect<BrainSyncResult, BrainError>;
  }
>()("saturn/brain/BrainService") {}

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const runner = yield* ProcessRunner.ProcessRunner;

  const runCli = (args: ReadonlyArray<string>) =>
    runner.run({
      command: AGENTMESH_COMMAND,
      args,
      timeout: CLI_TIMEOUT,
      outputMode: "truncate",
      maxOutputBytes: 1024 * 1024,
    });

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

  const getConfig: BrainService["Service"]["getConfig"] = Effect.fn("BrainService.getConfig")(
    function* (_input) {
      const [configResult, statusResult] = yield* Effect.all(
        [
          runCli(["config", "show"]).pipe(
            Effect.catch((error) => Effect.succeed({ unavailable: error })),
          ),
          runCli(["brain", "status"]).pipe(
            Effect.catch((error) => Effect.succeed({ unavailable: error })),
          ),
        ],
        { concurrency: "unbounded" },
      );

      if ("unavailable" in configResult && "unavailable" in statusResult) {
        return {
          available: false,
          vaultPath: null,
          gitSyncEnabled: false,
          gitStatus: "AgentMesh CLI unavailable",
          queuedWrites: 0,
          conflicts: 0,
        } satisfies BrainGetConfigResult;
      }

      const configStdout =
        !("unavailable" in configResult) && configResult.code === 0 ? configResult.stdout : "";
      const statusStdout =
        !("unavailable" in statusResult) && statusResult.code === 0 ? statusResult.stdout : "";

      if (
        (!("unavailable" in configResult) && configResult.code !== 0) &&
        (!("unavailable" in statusResult) && statusResult.code !== 0)
      ) {
        const stderr = statusResult.stderr.trim() || configResult.stderr.trim();
        return {
          available: false,
          vaultPath: null,
          gitSyncEnabled: false,
          gitStatus: stderr || "Brain unavailable",
          queuedWrites: 0,
          conflicts: 0,
        } satisfies BrainGetConfigResult;
      }

      return parseBrainConfigOutput(configStdout, statusStdout);
    },
  );

  const setVaultPath: BrainService["Service"]["setVaultPath"] = Effect.fn(
    "BrainService.setVaultPath",
  )(function* (input) {
    const resolvedPath = path.resolve(input.vaultPath);
    const result = yield* runCli(["config", "set", "brain.vault_path", resolvedPath]).pipe(
      Effect.mapError(
        (cause) =>
          new BrainError({
            message: `Failed to set Second Brain vault path: ${cause.message}`,
            cause,
          }),
      ),
    );
    const combined = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
    if (result.code !== 0) {
      return yield* new BrainError({
        message: combined || `agentmesh config set exited with code ${String(result.code)}.`,
      });
    }
    clearBrainContextCache();
    return {
      ok: true,
      vaultPath: resolvedPath,
      message: combined || `Second Brain vault path set to ${resolvedPath}.`,
    } satisfies BrainSetVaultPathResult;
  });

  const sync: BrainService["Service"]["sync"] = Effect.fn("BrainService.sync")(function* (_input) {
    const result = yield* runCli(["brain", "sync"]).pipe(
      Effect.mapError(
        (cause) =>
          new BrainError({
            message: `Failed to sync Second Brain: ${cause.message}`,
            cause,
          }),
      ),
    );
    const combined = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
    if (result.code !== 0) {
      return yield* new BrainError({
        message: combined || `agentmesh brain sync exited with code ${String(result.code)}.`,
      });
    }
    clearBrainContextCache();
    return {
      ok: true,
      output: combined || "Second Brain synced.",
    } satisfies BrainSyncResult;
  });

  return BrainService.of({
    syncWorkspaceInstructions,
    saveAsSkill,
    getConfig,
    setVaultPath,
    sync,
  });
});

export const layer = Layer.effect(BrainService, make).pipe(Layer.provide(ProcessRunner.layer));
