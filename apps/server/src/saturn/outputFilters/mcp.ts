import { isVisualOrDesignToolName } from "./filter.ts";
import { filterServerToolOutput } from "./index.ts";

interface McpTextBlock {
  readonly type: "text";
  readonly text: string;
  readonly [key: string]: unknown;
}

interface McpCallToolResultLike {
  readonly isError?: boolean;
  readonly content: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTextBlock(value: unknown): value is McpTextBlock {
  return isObjectRecord(value) && value.type === "text" && typeof value.text === "string";
}

function isMcpCallToolResultLike(value: unknown): value is McpCallToolResultLike {
  return isObjectRecord(value) && Array.isArray(value.content);
}

/**
 * Compresses large JSON or HTML text blocks inside an MCP CallToolResult using
 * Saturn's output filters while skipping visual, browser, DOM and design tools
 * whose markup, styles or tokens must remain lossless.
 */
export async function compressMcpToolResult<T>(result: T, toolName?: string): Promise<T> {
  if (!isMcpCallToolResultLike(result) || result.isError === true) {
    return result;
  }
  if (isVisualOrDesignToolName(toolName)) {
    return result;
  }

  let changed = false;
  const nextContent = await Promise.all(
    result.content.map(async (block) => {
      if (!isTextBlock(block)) return block;
      const compressed = await filterServerToolOutput({ kind: "mcp", output: block.text }).catch(
        () => undefined,
      );
      if (compressed === undefined || compressed === block.text) return block;
      changed = true;
      return { ...block, text: compressed };
    }),
  );

  if (!changed) return result;
  return Object.assign(Object.create(Object.getPrototypeOf(result)), result, {
    content: nextContent,
  }) as T;
}
