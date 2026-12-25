// The event through which other extensions may replace the result of a Claude Code tool before Claude reads it.

/** Channel on `pi.events`. Its data is a {@link ClaudeToolResult}. */
export const CLAUDE_TOOL_RESULT_CHANNEL = "claude-code:tool-result";

/** One successful tool call. Claude Code offers no way to replace the result of a failed one. */
export interface ClaudeToolResult {
	toolName: string;
	/** As Claude Code sends them; their shape depends on the tool. */
	input: unknown;
	response: unknown;
	/** Set by a listener, synchronously. Undefined, also as the promise's value, keeps the response. */
	replacement?: Promise<unknown>;
}
