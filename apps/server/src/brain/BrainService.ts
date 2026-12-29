import {
  BrainError,
  type BrainGetConfigInput,
  type BrainGetConfigResult,
  type BrainSaveSkillInput,
  type BrainSaveSkillResult,
  type BrainSetVaultPathInput,
  type BrainSetVaultPathResult,
  type BrainSyncInput,
  type BrainSyncResult,
} from "@t3tools/contracts/brain";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import { clearBrainContextCache } from "../saturn/experience/brainSync.ts";

const AGENTMESH_COMMAND = "agentmesh";
const CLI_TIMEOUT = "15 seconds";

function sanitizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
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

const decodeConfigShow = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ brain: Schema.Struct({ vault_path: Schema.String }) })),
);

/** Reads `agentmesh config show` (JSON) and `agentmesh brain status` (one "key: value" per line). */
export function parseBrainConfigOutput(
  configStdout: string,
  statusStdout: string,
): BrainGetConfigResult {
  const config = decodeConfigShow(configStdout);
  const line = (pattern: RegExp) => pattern.exec(statusStdout)?.[1]?.trim();
  const vaultPath = Option.isSome(config)
    ? config.value.brain.vault_path
    : line(/^vault: (.*) \((?:NOT )?available\)\r?$/m);
  const gitSync = line(/^git sync: (.*)$/m) ?? "";
  const pending = line(/^pending git sync: yes \((.*)\)\r?$/m);
  return {
    available: true,
    vaultPath: vaultPath || null,
    gitSyncEnabled: gitSync.startsWith("enabled"),
    gitStatus: pending ? `${gitSync}, pending: ${pending}` : gitSync,
    queuedWrites: Number(line(/^queued writes: (\d+)/m) ?? 0),
    conflicts: Number(line(/^conflicts: (\d+)/m) ?? 0),
  };
}

export class BrainService extends Context.Service<
  BrainService,
  {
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
>()("t3/brain/BrainService") {}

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
    const now = yield* Clock.currentTimeMillis;
    const tempPath = `${targetPath}.saturn-tmp-${process.pid}-${now}`;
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
        fileSystem
          .writeFileString(targetPath, content)
          .pipe(Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore))),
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

  const saveAsSkill: BrainService["Service"]["saveAsSkill"] = Effect.fn("BrainService.saveAsSkill")(
    function* (input) {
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
    },
  );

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
        !("unavailable" in configResult) &&
        configResult.code !== 0 &&
        !("unavailable" in statusResult) &&
        statusResult.code !== 0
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
    saveAsSkill,
    getConfig,
    setVaultPath,
    sync,
  });
});

export const layer = Layer.effect(BrainService, make).pipe(Layer.provide(ProcessRunner.layer));
