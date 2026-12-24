/** Loads the Claude Agent SDK runner only when a Claude Code model or auth check is used (see sdk-runner.ts). */
export const loadClaudeCodeSdkRunner = () => import("./sdk-runner.ts");
