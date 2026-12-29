import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";

import { guardToolCall } from "./guard.ts";

/** A PreToolUse hook runs in every permission mode, for the agent and its native subagents. */
export const claudeGuardHook =
  (threadId: string): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const reason = await guardToolCall({
      threadId,
      cwd: input.cwd,
      toolName: input.tool_name,
      toolInput: input.tool_input,
    });
    if (reason === undefined) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    };
  };
