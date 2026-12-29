// oxlint-disable effecttsgo/node-builtin-import -- plain async check called from provider callbacks, outside any Effect context.
/**
 * Saturn's guard over agents' tool calls, held in the server process. A call is blocked, or held
 * until the agent records why with `echo saturn-guard-ack <token> "<why>"` and retries it once.
 */
import * as NodeCrypto from "node:crypto";

import { evaluate, makeCall, unwrapShell, type Call, type GuardTool, type Rule } from "./policy.ts";

const TOKEN_TTL_MS = 10 * 60_000;
const MIN_REASON_LENGTH = 8;

/** What Saturn knows of a thread beyond what a provider reports with each tool call. */
export interface GuardThread {
  readonly projectDir?: string | undefined;
  readonly extraRoots?: ReadonlyArray<string> | undefined;
  readonly role?: "worker" | "reviewer" | undefined;
  readonly worktree?: string | undefined;
}

interface ThreadFacts {
  readonly runtimeMode: string;
  readonly worktreePath: string | null;
  readonly lineage: { readonly relationshipToParent: string | null };
}

const threads = new Map<string, GuardThread>();

/**
 * A delegated task held to approvals its root thread does not ask for is a reviewer; one with a
 * checkout of its own is a worker.
 */
export function registerGuardThread(input: {
  readonly threadId: string;
  readonly thread: ThreadFacts;
  readonly root: ThreadFacts | undefined;
  readonly cwd: string | null;
  readonly extraRoots: ReadonlyArray<string> | undefined;
}): void {
  const { thread, root } = input;
  const delegated = thread.lineage.relationshipToParent === "subagent" && root !== undefined;
  const reviewer =
    delegated &&
    thread.runtimeMode === "approval-required" &&
    root.runtimeMode !== "approval-required";
  const worker =
    delegated && thread.worktreePath !== null && thread.worktreePath !== root.worktreePath;
  threads.set(input.threadId, {
    projectDir: input.cwd ?? undefined,
    extraRoots: input.extraRoots,
    role: reviewer ? "reviewer" : worker ? "worker" : undefined,
    worktree: worker ? thread.worktreePath : undefined,
  });
}

const SHELL_TOOLS = new Set(["Bash", "PowerShell", "Monitor", "run_command"]);
const FILE_TOOLS: Record<string, readonly [GuardTool, string]> = {
  Read: ["Read", "file_path"],
  Edit: ["Edit", "file_path"],
  Write: ["Write", "file_path"],
  MultiEdit: ["MultiEdit", "file_path"],
  NotebookEdit: ["NotebookEdit", "notebook_path"],
  read_file: ["Read", "Path"],
  write_file: ["Write", "Path"],
  edit_file: ["Edit", "Path"],
};
const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm;

interface ToolUse {
  readonly tool: GuardTool;
  readonly subject: string;
}

/** The commands and files a tool call touches, under any provider's tool names. */
function toolUses(toolName: string, input: Record<string, unknown>): ReadonlyArray<ToolUse> {
  const text = (key: string) => {
    const value = input[key];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  if (SHELL_TOOLS.has(toolName)) {
    const command = text("command") ?? text("CommandLine");
    return command ? [{ tool: "Bash", subject: command }] : [];
  }
  if (toolName === "apply_patch") {
    return [...(text("command") ?? "").matchAll(PATCH_FILE)].map((match) => ({
      tool: "Edit",
      subject: match[1]!,
    }));
  }
  const file = Object.hasOwn(FILE_TOOLS, toolName) ? FILE_TOOLS[toolName] : undefined;
  const path = file && text(file[1]);
  return file && path ? [{ tool: file[0], subject: path }] : [];
}

interface Pending {
  readonly threadId: string;
  readonly key: string;
  readonly expires: number;
  confirmed: boolean;
}

const tokens = new Map<string, Pending>();

const ACK = /^\s*echo\s+saturn-guard-ack\b/i;
// No quoting, expansion or chaining in any shell, so allowing this command runs only an echo.
const ACK_FORM =
  /^\s*echo\s+saturn-guard-ack\s+([0-9a-f]{8})\s+(?:"([^"'$`\\;&|<>\r\n]*)"|'([^"'$`\\;&|<>\r\n]*)'|([^"'$`\\;&|<>()\r\n]+))\s*$/i;

function confirm(threadId: string, command: string): string | undefined {
  const match = ACK_FORM.exec(command);
  if (!match) {
    return `Saturn guard: run the confirmation on its own, as echo saturn-guard-ack <token> "<why>", with a reason in plain words: no inner quotes, $, backquotes, backslashes, ; & | < >.`;
  }
  const [, token = "", double, single, bare] = match;
  const pending = tokens.get(token.toLowerCase());
  if (!pending || pending.threadId !== threadId || pending.expires < now()) {
    return "Saturn guard: unknown or expired token. Retry the action to get a new one.";
  }
  if ((double ?? single ?? bare ?? "").trim().length < MIN_REASON_LENGTH) {
    return `Saturn guard: say why in at least ${MIN_REASON_LENGTH} characters.`;
  }
  pending.confirmed = true;
  return undefined;
}

// oxlint-disable-next-line effecttsgo/global-date -- token expiry, outside any Effect context.
const now = () => Date.now();

/** Spends a confirmation of exactly this call, or returns the token that will confirm it. */
function redeem(threadId: string, key: string): { allowed: true } | { token: string } {
  let waiting: string | undefined;
  for (const [token, pending] of tokens) {
    if (pending.expires < now()) tokens.delete(token);
    else if (pending.key === key) {
      if (pending.confirmed) {
        tokens.delete(token);
        return { allowed: true };
      }
      waiting = token;
    }
  }
  if (waiting) return { token: waiting };
  const token = NodeCrypto.randomBytes(4).toString("hex");
  tokens.set(token, { threadId, key, expires: now() + TOKEN_TTL_MS, confirmed: false });
  return { token };
}

const blocked = (rule: Rule) => `Saturn guard [${rule.id}]: ${rule.explain}`;

const thinkTwice = (rule: Rule, token: string) =>
  `Saturn guard, think twice [${rule.id}]: ${rule.explain}\n` +
  `If this is really the right action, run this on its own:\n` +
  `  echo saturn-guard-ack ${token} "<one line: why this is right here>"\n` +
  `then retry the exact same action. The token is valid for 10 minutes.`;

/** Why this tool call must not run now, or undefined when it may. */
export async function guardToolCall(request: {
  readonly threadId: string;
  /** Where the provider says the command runs; relative paths start here. */
  readonly cwd: string | undefined;
  readonly toolName: string;
  readonly toolInput: unknown;
}): Promise<string | undefined> {
  const input = (request.toolInput ?? {}) as Record<string, unknown>;
  const thread = threads.get(request.threadId) ?? {};
  const uses = toolUses(request.toolName, input);
  const cwd = request.cwd ?? thread.projectDir ?? process.cwd();

  const [first] = uses;
  if (first?.tool === "Bash") {
    const command = unwrapShell(first.subject);
    if (ACK.test(command)) return confirm(request.threadId, command);
  }

  const held: Array<{ rule: Rule; call: Call }> = [];
  for (const use of uses) {
    const call = makeCall({ ...thread, ...use, cwd });
    const rule = await evaluate(call);
    if (rule?.tier === "block") return blocked(rule);
    if (rule) held.push({ rule, call });
  }
  const [stop] = held;
  if (!stop) return undefined;

  const key = NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        request.threadId,
        request.toolName,
        // A retry may word a command's description differently; the command is the action.
        first?.tool === "Bash" ? first.subject : input,
        cwd,
        thread.role,
        thread.worktree,
        held.map(({ rule, call }) => [rule.id, call.subject]),
        await stop.call.git("branch", "--show-current"),
        await stop.call.git("rev-parse", "HEAD"),
      ]),
    )
    .digest("hex");
  const answer = redeem(request.threadId, key);
  return "allowed" in answer ? undefined : thinkTwice(stop.rule, answer.token);
}
