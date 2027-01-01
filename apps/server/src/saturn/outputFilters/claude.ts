// oxlint-disable effecttsgo/node-builtin-import -- plain async code that runs outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import {
  type FilteredOutput,
  filterDocument,
  filterOutput,
  filterSearch,
  isVisualOrDesignToolName,
  withNotices,
} from "./filter.ts";
import { writeOutputFile } from "./outputFiles.ts";

type Fields = Record<string, unknown>;

const MAX_UNSAVED_LENGTH = 10_000;

export const CLAUDE_FILTER_TOOL_MATCHER = "Bash|PowerShell|Grep|mcp__.*";

export function isMcpToolName(name: string): boolean {
  return name.startsWith("mcp__");
}

export async function filterClaudeResult(
  toolName: string,
  input: unknown,
  response: unknown,
): Promise<unknown> {
  if (toolName === "Read") return undefined;
  if (isVisualOrDesignToolName(toolName)) return undefined;
  if (isMcpToolName(toolName)) return filterMcpResponse(response);
  if (!isFields(input) || !isFields(response)) return undefined;
  if (toolName === "Bash" || toolName === "PowerShell") {
    return filterShellResponse(input, response);
  }
  if (toolName === "Grep" && typeof response.content === "string") {
    const content = filterSearch(response.content);
    return content === undefined ? undefined : { ...response, content };
  }
  return undefined;
}

export function createClaudePostToolUseHook(
  onObserved?: (event: {
    readonly toolName: string;
    readonly input: unknown;
    readonly response: unknown;
  }) => void,
): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== "PostToolUse") return {};
    if (onObserved) {
      try {
        onObserved({
          toolName: hookInput.tool_name,
          input: hookInput.tool_input,
          response: hookInput.tool_response,
        });
      } catch {
        // Observation must never break tool execution.
      }
    }
    const output = await filterClaudeResult(
      hookInput.tool_name,
      hookInput.tool_input,
      hookInput.tool_response,
    ).catch(() => undefined);
    if (output === undefined) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUse" as const,
        updatedToolOutput: output,
      },
    };
  };
}

async function filterShellResponse(input: Fields, response: Fields): Promise<Fields | undefined> {
  if (response.isImage === true || response.isError === true) return undefined;
  if (typeof response.exitCode === "number" && response.exitCode !== 0) return undefined;
  if (typeof response.exit_code === "number" && response.exit_code !== 0) return undefined;
  const { command } = input;
  const { stdout, stderr, persistedOutputPath } = response;
  if (typeof command !== "string" || typeof stdout !== "string" || typeof stderr !== "string") {
    return undefined;
  }
  if (typeof persistedOutputPath === "string") {
    return filterSavedOutput(command, response, persistedOutputPath);
  }
  const shorter: Fields = {};
  const output = filterOutput(command, stdout);
  if (output) shorter.stdout = await render(output, stdout);
  const errors = filterOutput(command, stderr);
  if (errors) shorter.stderr = await render(errors, stderr);
  return output || errors ? { ...response, ...shorter } : undefined;
}

async function filterSavedOutput(
  command: string,
  response: Fields,
  filePath: string,
): Promise<Fields | undefined> {
  const filtered = filterOutput(command, await NodeFSP.readFile(filePath, "utf8"));
  if (!filtered || filtered.text.length > MAX_UNSAVED_LENGTH) return undefined;
  return {
    ...response,
    stdout: withNotices(filtered, filePath),
    persistedOutputPath: undefined,
    persistedOutputSize: undefined,
  };
}

async function filterMcpResponse(response: unknown): Promise<unknown> {
  if (typeof response === "string") {
    const filtered = filterDocument(response);
    return filtered && render(filtered, response);
  }
  if (!Array.isArray(response)) return undefined;
  let isShorter = false;
  const blocks = await Promise.all(
    response.map(async (block: unknown) => {
      if (!isFields(block) || block.type !== "text" || typeof block.text !== "string") {
        return block;
      }
      const filtered = filterDocument(block.text);
      if (!filtered) return block;
      isShorter = true;
      return { ...block, text: await render(filtered, block.text) };
    }),
  );
  return isShorter ? blocks : undefined;
}

async function render(filtered: FilteredOutput, original: string): Promise<string> {
  const filePath =
    filtered.removed.length > 0
      ? await writeOutputFile("saturn-output", ".log", original)
      : undefined;
  return withNotices(filtered, filePath);
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
