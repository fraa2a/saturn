export { stripAnsi } from "./ansi.ts";
export {
  CLAUDE_FILTER_TOOL_MATCHER,
  createClaudePostToolUseHook,
  filterClaudeResult,
  isMcpToolName,
} from "./claude.ts";
export { getOutputFilterCliPath, runOutputFilterCli, type OutputFilterCliOptions } from "./cli.ts";
export { baseName, findProgram, findScriptProgram, splitCommand, type Program } from "./command.ts";
export {
  filterDocument,
  filterOutput,
  filterSearch,
  isVisualOrDesignToolName,
  withNotices,
  type FilteredOutput,
} from "./filter.ts";
export { compactJson, type CompactJson, type JsonObject, type JsonValue } from "./json.ts";
export { isLogFile, shortenLog, type ShortLog } from "./log.ts";
export { compressMcpToolResult } from "./mcp.ts";
export { writeOutputFile } from "./outputFiles.ts";
export { isPage, readPage } from "./page.ts";
export { KEEP_LINE, PROGRAM_RULES, type LineRule, type ProgramRule } from "./rules.ts";
export { groupByFile } from "./search.ts";

import { filterDocument, filterOutput, filterSearch, withNotices } from "./filter.ts";
import { isLogFile, shortenLog } from "./log.ts";
import { writeOutputFile } from "./outputFiles.ts";

export type ServerToolOutputInput =
  | { readonly kind: "shell"; readonly command: string; readonly output: string }
  | { readonly kind: "mcp"; readonly output: string }
  | { readonly kind: "search"; readonly output: string }
  | { readonly kind: "log"; readonly filePath: string; readonly output: string };

/** Runs server-side shell, MCP, search, or log outputs through the Saturn output filter pipeline. */
export async function filterServerToolOutput(
  input: ServerToolOutputInput,
): Promise<string | undefined> {
  switch (input.kind) {
    case "shell": {
      const filtered = filterOutput(input.command, input.output);
      if (!filtered) return undefined;
      const savedPath =
        filtered.removed.length > 0
          ? await writeOutputFile("saturn-output", ".log", input.output)
          : undefined;
      return withNotices(filtered, savedPath);
    }
    case "mcp": {
      const filtered = filterDocument(input.output);
      if (!filtered) return undefined;
      const savedPath =
        filtered.removed.length > 0
          ? await writeOutputFile("saturn-output", ".log", input.output)
          : undefined;
      return withNotices(filtered, savedPath);
    }
    case "search":
      return filterSearch(input.output);
    case "log": {
      if (!isLogFile(input.filePath)) return undefined;
      const shortened = shortenLog(input.output);
      if (!shortened) return undefined;
      return `${shortened.text}\n\n[Left out: ${shortened.leftOut} routine log lines. Every error, warning, 4xx/5xx status, and rare line is shown. Read with offset/limit for exact lines.]`;
    }
  }
}
