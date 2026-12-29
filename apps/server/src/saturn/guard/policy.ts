// oxlint-disable effecttsgo/node-builtin-import -- synchronous path math and git reads behind a plain async check, outside any Effect context.
/**
 * What an agent's tool call may do. Block rules are evaluated before confirm rules and the first
 * match wins. Ported from AgentMesh's policy (policy.py, policy_default.toml).
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as HostProcess from "@t3tools/shared/HostProcess";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const isWindows = HostProcess.Platform.defaultValue() === "win32";

export type GuardTool = "Bash" | "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "Read";

export interface GuardContext {
  readonly tool: GuardTool;
  /** The shell command, or the file path for file tools. */
  readonly subject: string;
  readonly cwd: string;
  /** A delegated task with its own worktree is a worker; a delegated task held to read-only is a reviewer. */
  readonly role?: "worker" | "reviewer" | undefined;
  readonly worktree?: string | undefined;
  /** The session's folder, which names the project even after the shell has moved elsewhere. */
  readonly projectDir?: string | undefined;
  /** Other folders of the workspace, part of the project for deletes. */
  readonly extraRoots?: ReadonlyArray<string> | undefined;
  /** The temporary folder; only tests set it. */
  readonly scratch?: string | undefined;
}

export interface Rule {
  readonly id: string;
  readonly tier: "block" | "confirm";
  readonly explain: string;
  readonly tools: ReadonlyArray<GuardTool>;
  readonly pattern?: RegExp;
  readonly role?: "worker" | "reviewer";
  readonly check?: (call: Call) => boolean | Promise<boolean>;
}

/** A context with its command as rules read it and its git answers cached. */
export interface Call extends GuardContext {
  readonly command: string;
  readonly git: (...args: ReadonlyArray<string>) => Promise<string | undefined>;
}

const SHELLS = new Set(["bash", "sh", "zsh", "powershell", "pwsh", "cmd"]);
const SHELL_COMMAND_FLAGS = new Set(["-c", "-lc", "-command", "/c"]);
// git and its global options, up to the subcommand: `git push`, `git -C <dir> push`, `git --no-pager push`.
const GIT = String.raw`\bgit(?:\.exe)?(?:\s+(?:-c\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)|--?[a-z][\w-]*(?:=[^\s;&|]+)?))*\s+`;
const git = (rest: string) => new RegExp(GIT + rest, "i");

const PROSE_COMMAND = new RegExp(
  GIT +
    String.raw`commit\b|\bagentmesh(?:\.exe)?["']?\s+(?:brain|plan|notify|ack|handoff|task|run(?!\s+prove)|agent|review)\b`,
  "gi",
);
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n(.*?)^\s*\2\b/msy;
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/gs;
const LINE_CONTINUATION = /[\\`]\r?\n/g;

/** Words of a command line. With `posix`, quotes and escapes are applied; otherwise words keep them. */
export function splitWords(command: string, posix: boolean): Array<string> | undefined {
  const words: Array<string> = [];
  let word = "";
  let started = false;
  let quote = "";
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote) {
      if (posix && quote === '"' && char === "\\" && /["\\]/.test(command[index + 1] ?? "")) {
        word += command[(index += 1)];
      } else if (char === quote) {
        quote = "";
        if (!posix) word += char;
      } else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
      if (!posix) word += char;
    } else if (posix && char === "\\") {
      word += command[(index += 1)] ?? "";
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) return undefined;
  if (started) words.push(word);
  return words;
}

/** The script inside `powershell.exe -Command "..."` or `bash -lc '...'`, the form Codex reports commands in. */
export function unwrapShell(command: string): string {
  const args = splitWords(command, true);
  if (!args || args.length < 3 || !SHELL_COMMAND_FLAGS.has(args.at(-2)!.toLowerCase())) {
    return command;
  }
  const shell = NodePath.win32
    .basename(args[0]!)
    .toLowerCase()
    .replace(/\.exe$/, "");
  return SHELLS.has(shell) ? args.at(-1)! : command;
}

const substitutes = (text: string) => text.includes("$(") || text.includes("`");

/** Where the command running at `start` ends: the first separator outside quotes and heredocs. */
function commandEnd(text: string, start: number): number {
  let quote = "";
  let position = start;
  while (position < text.length) {
    const char = text[position]!;
    if (char === "\\" && quote !== "'") {
      position += 2;
      continue;
    }
    if (char === "<" && quote !== "'") {
      HEREDOC.lastIndex = position;
      if (HEREDOC.exec(text)) {
        position = HEREDOC.lastIndex;
        continue;
      }
    }
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === "'" || char === '"') quote = char;
    else if (";|&\n".includes(char)) return position;
    position += 1;
  }
  return text.length;
}

/**
 * The command with the text given to `git commit` and `agentmesh` emptied: a message that mentions
 * `rm -rf` deletes nothing. Double-quoted text that runs a substitution stays.
 */
function withoutProse(command: string): string {
  const emptyHeredocs = (text: string) =>
    text.replace(
      new RegExp(HEREDOC.source, "gms"),
      (whole, quote: string, _word: string, body: string) =>
        !quote && substitutes(body) ? whole : " ",
    );
  const emptyQuoted = (text: string) =>
    text.replace(QUOTED, (whole) => (whole[0] === '"' && substitutes(whole) ? whole : '""'));
  const parts: Array<string> = [];
  const prose = new RegExp(PROSE_COMMAND.source, "gi");
  let position = 0;
  for (;;) {
    prose.lastIndex = position;
    const match = prose.exec(command);
    if (!match) break;
    const after = match.index + match[0].length;
    const end = commandEnd(command, after);
    parts.push(
      command.slice(position, after),
      emptyQuoted(emptyHeredocs(command.slice(after, end))),
    );
    position = end;
  }
  return parts.join("") + command.slice(position);
}

export const readCommand = (subject: string) =>
  withoutProse(unwrapShell(subject).replace(LINE_CONTINUATION, " "));

const DELETE_COMMAND = /^(rm|remove-item|ri|rd|rmdir|del|erase)$/i;
const SEGMENT_SPLIT = /&&|\|\||[;|\n]/;
const PROTECTED_BRANCHES = new Set(["main", "master"]);
const HOME_NAMES = ["$HOME", "$env:USERPROFILE", "%USERPROFILE%", "${HOME}"];
const SCRATCH_NAMES = [
  "$env:TEMP",
  "$env:TMP",
  "%TEMP%",
  "%TMP%",
  "$TMPDIR",
  "${TMPDIR}",
  "$TEMP",
  "$TMP",
];
const WINDOWS_DRIVE = /^(?:[a-z]:|\\\\)/i;

const splitArgs = (segment: string) =>
  (splitWords(segment, false) ?? segment.split(/\s+/).filter(Boolean)).map((word) =>
    word.replace(/^['"]+|['"]+$/g, ""),
  );

const scratchDir = (call: GuardContext) => call.scratch ?? NodeOS.tmpdir();

function expandPath(arg: string, call: GuardContext): string {
  for (const [names, folder] of [
    [HOME_NAMES, NodeOS.homedir()],
    [SCRATCH_NAMES, scratchDir(call)],
  ] as const) {
    for (const name of names) {
      const head = arg.slice(0, name.length);
      if (head.toLowerCase() === name.toLowerCase() && !/^\w/.test(arg.slice(name.length))) {
        arg = folder + arg.slice(name.length);
      }
    }
  }
  if (isWindows && arg.startsWith("/")) {
    // Git Bash paths: /tmp is the temporary folder, /c/x is C:/x.
    arg = arg
      .replace(/^\/tmp(?=\/|$)/, () => scratchDir(call))
      .replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:/");
  }
  arg = arg.replace(/^~(?=$|[\\/])/, () => NodeOS.homedir());
  // A Windows drive or UNC path stays independent of a POSIX working directory.
  if (!isWindows && WINDOWS_DRIVE.test(arg)) return NodePath.win32.normalize(arg);
  return NodePath.resolve(call.cwd, arg);
}

/** Symlinks resolved as far as the path exists, and case folded where the file system ignores it. */
function canonical(path: string): string {
  if (!isWindows && WINDOWS_DRIVE.test(path)) return NodePath.win32.normalize(path).toLowerCase();
  let head = NodePath.resolve(path);
  const tail: Array<string> = [];
  for (;;) {
    try {
      head = NodeFS.realpathSync.native(head);
      break;
    } catch {
      const parent = NodePath.dirname(head);
      if (parent === head) break;
      tail.unshift(NodePath.basename(head));
      head = parent;
    }
  }
  const joined = NodePath.join(head, ...tail);
  return isWindows ? joined.toLowerCase() : joined;
}

function isWithin(path: string, root: string): boolean {
  const target = canonical(path);
  const base = canonical(root);
  return target === base || target.startsWith(base.replace(/[\\/]+$/, "") + NodePath.sep);
}

const samePath = (left: string, right: string) => canonical(left) === canonical(right);

function deleteTargets(call: Call): Array<string> {
  const targets: Array<string> = [];
  for (const segment of call.command.split(SEGMENT_SPLIT)) {
    const args = splitArgs(segment.trim());
    if (!args[0] || !DELETE_COMMAND.test(args[0])) continue;
    let skipNext = false;
    for (const arg of args.slice(1)) {
      if (skipNext) {
        skipNext = false;
        continue;
      }
      const low = arg.toLowerCase();
      if (low === "-path" || low === "-literalpath") continue;
      if (low === "-erroraction" || low === "-ea") {
        skipNext = true;
        continue;
      }
      if (arg.startsWith("-") || (arg.startsWith("/") && arg.length === 2)) continue;
      targets.push(expandPath(arg, call));
    }
  }
  return targets;
}

// Deleting the project root itself counts as outside: it removes the whole project.
const inProject = (target: string, root: string) =>
  isWithin(target, root) && !samePath(target, root);

/** Something in the temporary folder, neither the folder itself nor one that holds the project. */
function inScratch(target: string, root: string, call: GuardContext): boolean {
  const scratch = scratchDir(call);
  return isWithin(target, scratch) && !isWithin(scratch, target) && !isWithin(root, target);
}

async function projectRoots(call: Call): Promise<ReadonlyArray<string>> {
  const folder = call.projectDir ?? call.cwd;
  const root = (await call.git("-C", folder, "rev-parse", "--show-toplevel")) ?? folder;
  return [root, ...(call.extraRoots ?? [])];
}

const DELETE_WORD = /(?<!git )(?<![\w./-])(rm|remove-item|ri|rd|rmdir|del|erase)(?![\w./-])/i;
const MOVE_COMMAND = /^(cd|chdir|pushd|popd|set-location|push-location|sl)$/i;
// Variables, brace lists and subshells: what they stand for is not known here.
const UNREAD = /[${}%()`]/;

/** A worktree apart from the main checkout, so what git never saved in it is the worker's own. */
async function isLinkedWorktree(call: Call): Promise<boolean> {
  const dirs = await call.git(
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
    "--git-common-dir",
  );
  const [gitDir, commonDir] = dirs?.split(/\r?\n/) ?? [];
  return gitDir !== undefined && commonDir !== undefined && !samePath(gitDir, commonDir);
}

/**
 * Every target is something git never saved in the worker's own worktree: builds, dependencies,
 * scratch files. False whenever the command leaves a doubt about what it deletes.
 */
async function ownLeftovers(call: Call, targets: ReadonlyArray<string>): Promise<boolean> {
  const worktree = call.worktree;
  if (call.role !== "worker" || worktree === undefined || targets.length === 0) return false;
  if (!(await isLinkedWorktree(call))) return false;
  for (const segment of call.command.split(SEGMENT_SPLIT)) {
    const args = splitArgs(segment.trim());
    if (args[0] && MOVE_COMMAND.test(args[0])) {
      const moved = args.slice(1).map((arg) => canonical(expandPath(arg, call)));
      if (moved.length !== 1 || moved[0] !== canonical(call.cwd)) return false;
    }
    if (
      DELETE_WORD.test(segment) &&
      (UNREAD.test(segment) || !DELETE_COMMAND.test(args[0] ?? ""))
    ) {
      return false;
    }
  }
  for (const target of targets) {
    if (
      !isWithin(target, worktree) ||
      isWithin(worktree, target) ||
      target.split(/[\\/]/).some((part) => part.toLowerCase() === ".git")
    ) {
      return false;
    }
    const name = NodePath.relative(worktree, target).replaceAll("\\", "/");
    if ((await call.git("ls-files", "--", `:(top,icase)${name}`)) !== "") return false;
  }
  return true;
}

async function deletesOutsideProject(call: Call) {
  const roots = await projectRoots(call);
  return deleteTargets(call).some(
    (target) => !roots.some((root) => inProject(target, root) || inScratch(target, root, call)),
  );
}

async function deletesInsideProject(call: Call) {
  const targets = deleteTargets(call);
  if (targets.length === 0) return true;
  const roots = await projectRoots(call);
  return (
    targets.some((target) => roots.some((root) => inProject(target, root))) &&
    !(await ownLeftovers(call, targets))
  );
}

async function pushTargetsProtected(call: Call) {
  for (const segment of call.command.split(SEGMENT_SPLIT)) {
    const args = splitArgs(segment.trim());
    if (!args.includes("push")) continue;
    const positional = args.slice(args.indexOf("push") + 1).filter((arg) => !arg.startsWith("-"));
    // The first positional argument is the remote.
    const refspecs = positional.slice(1);
    if (refspecs.length === 0) {
      if (PROTECTED_BRANCHES.has((await call.git("branch", "--show-current")) ?? "")) return true;
      continue;
    }
    for (const spec of refspecs) {
      const destination = spec
        .replace(/^\++/, "")
        .split(":")
        .at(-1)!
        .replace(/^refs\/heads\//, "");
      if (PROTECTED_BRANCHES.has(destination)) return true;
    }
  }
  return false;
}

const worktreeDirty = async (call: Call) => Boolean(await call.git("status", "--porcelain"));

const MERGE = git(String.raw`merge\b`);
const SWITCH = new RegExp(
  GIT +
    String.raw`(?:checkout|switch)\s+(?:(?:-[bBc]|--create|--force-create)\s+)?([^\s;&|-][^\s;&|]*)`,
  "g",
);

/** A merge lands on the last checkout or switch before it in the same command, else on the current branch. */
async function mergesIntoProtected(call: Call) {
  if (/\bgh\s+pr\s+merge\b/i.test(call.command)) return true;
  const merge = MERGE.exec(call.command);
  const before = merge ? call.command.slice(0, merge.index) : call.command;
  const switched = [...before.matchAll(SWITCH)].at(-1)?.[1];
  return PROTECTED_BRANCHES.has(switched ?? (await call.git("branch", "--show-current")) ?? "");
}

/** Outside the worker's worktree and the temporary folder. A main checkout that sits in there stays outside. */
function writesOutsideWorktree(call: Call) {
  const worktree = call.worktree;
  if (worktree === undefined) return true;
  const target = expandPath(call.subject, call);
  const parent = NodePath.dirname(worktree);
  const mainCheckout = NodePath.basename(parent) === ".wt" ? NodePath.dirname(parent) : worktree;
  const scratch = isWithin(target, scratchDir(call)) && !isWithin(target, mainCheckout);
  return !isWithin(target, worktree) && !scratch;
}

function writesAgentConfig(call: Call) {
  const claude = NodePath.join(NodeOS.homedir(), ".claude");
  const codex = NodePath.join(NodeOS.homedir(), ".codex");
  const target = expandPath(call.subject, call);
  return [
    ...[
      "settings.json",
      "settings.local.json",
      "CLAUDE.md",
      "plugins",
      "skills",
      "agents",
      "hooks",
    ].map((name) => NodePath.join(claude, name)),
    ...["config.toml", "AGENTS.md", "rules", "skills"].map((name) => NodePath.join(codex, name)),
    NodePath.join(NodeOS.homedir(), ".gitconfig"),
  ].some((path) => isWithin(target, path));
}

const WRITE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"] as const;
const RECURSIVE_DELETE =
  /(?<!git )(?<!-)\b(rm|remove-item|ri|rd|rmdir|del)\b[^|;&\n]*\s(-[fivd]*r[fivdr]*|-rec\w*|--recursive|\/s)\b/i;

export const RULES: ReadonlyArray<Rule> = [
  {
    id: "delete-outside-project",
    tier: "block",
    tools: ["Bash"],
    pattern: RECURSIVE_DELETE,
    check: deletesOutsideProject,
    explain:
      "Recursive delete of a path outside the current project and the temporary folder. Not allowed for agents.",
  },
  {
    id: "disk-operations",
    tier: "block",
    tools: ["Bash"],
    pattern:
      /(\bformat(\.com)?\s+[a-z]:|\bdiskpart\b|\bformat-volume\b|\bclear-disk\b|\binitialize-disk\b|\bremove-partition\b|\bmkfs(\.\w+)?\b|\bdd\b[^|;&]*\bof=\/dev\/)/i,
    explain: "Disk or partition operation. Not allowed for agents.",
  },
  {
    id: "force-push-protected",
    tier: "block",
    tools: ["Bash"],
    pattern: git(String.raw`push\b[^|;&]*(\s--force(-with-lease)?\b|\s-f\b|\s\+\S)`),
    check: pushTargetsProtected,
    explain: "Force push to main or master rewrites shared history. Not allowed for agents.",
  },
  {
    id: "credential-files-shell",
    tier: "block",
    tools: ["Bash"],
    pattern:
      /\b(cat|type|get-content|gc|less|more|head|tail|bat|cp|copy|copy-item|base64|certutil|xxd|od|strings|scp|curl|select-string|sls|grep|rg|findstr|code|notepad)\b[^|;&]*(\.credentials\.json|\.codex[\\/]auth\.json|\bid_(rsa|ed25519|ecdsa|dsa)\b(?!\.pub)|polar-release-key)/i,
    explain: "Reading or printing credential files is not allowed for agents.",
  },
  {
    id: "credential-files-tools",
    tier: "block",
    tools: ["Read", "Edit", "Write", "MultiEdit"],
    pattern:
      /(\.credentials\.json$|[\\/]\.codex[\\/]auth\.json$|[\\/]id_(rsa|ed25519|ecdsa|dsa)$|polar-release-key)/i,
    explain: "Reading or changing credential files is not allowed for agents.",
  },
  {
    id: "reviewer-read-only",
    tier: "block",
    role: "reviewer",
    tools: WRITE_TOOLS,
    explain: "The reviewer works read-only. Report the fix as a finding instead.",
  },
  {
    id: "reviewer-no-git-writes",
    tier: "block",
    role: "reviewer",
    tools: ["Bash"],
    pattern: git(
      String.raw`(commit|push|merge|rebase|reset|checkout|switch|stash|cherry-pick|tag)\b`,
    ),
    explain: "The reviewer must not change the repository it is reviewing.",
  },
  {
    id: "worker-outside-worktree",
    tier: "block",
    role: "worker",
    tools: WRITE_TOOLS,
    check: writesOutsideWorktree,
    explain:
      "Workers write only inside their own worktree, or in the temporary folder for throwaway files.",
  },
  {
    id: "delete-inside-project",
    tier: "confirm",
    tools: ["Bash"],
    pattern: RECURSIVE_DELETE,
    check: deletesInsideProject,
    explain:
      "Recursive delete inside the project. Files that are not committed cannot be recovered.",
  },
  {
    id: "push",
    tier: "confirm",
    tools: ["Bash"],
    pattern: git(String.raw`push\b`),
    explain: "Push publishes commits to the remote, where other people and CI see them.",
  },
  {
    id: "pull-request",
    tier: "confirm",
    tools: ["Bash"],
    pattern: /\bgh\s+pr\s+create\b/i,
    explain: "Opens a public pull request on GitHub.",
  },
  {
    id: "merge-protected",
    tier: "confirm",
    tools: ["Bash"],
    pattern: new RegExp(
      `(${GIT}merge(?!-)\\b(?![^|;&]*\\s--(abort|quit))|\\bgh\\s+pr\\s+merge\\b)`,
      "i",
    ),
    check: mergesIntoProtected,
    explain: "Merges into main or master change the line everyone builds from.",
  },
  {
    id: "delete-branch-or-worktree",
    tier: "confirm",
    tools: ["Bash"],
    pattern: new RegExp(
      `(${GIT}branch\\b[^|;&]*\\s-(d|-delete)\\b|${GIT}push\\b[^|;&]*(\\s--delete|\\s:\\S)|${GIT}worktree\\s+(remove|prune)\\b)`,
      "i",
    ),
    explain: "Deletes a branch or worktree. Unmerged commits on it may be lost.",
  },
  {
    id: "discard-unsaved-work",
    tier: "confirm",
    tools: ["Bash"],
    pattern: git(
      String.raw`(reset\b[^|;&]*--hard|clean\b[^|;&]*\s-[a-z]*f|checkout\s+(--\s+)?\.(?=[\s;&|]|$)|restore\b(?![^|;&]*\s--staged)[^|;&]*\s\.(?=[\s;&|]|$))`,
    ),
    check: worktreeDirty,
    explain: "This discards uncommitted changes in the working tree. They cannot be recovered.",
  },
  {
    id: "reset-hard-clean",
    tier: "confirm",
    tools: ["Bash"],
    pattern: git(String.raw`(reset\b[^|;&]*--hard|clean\b[^|;&]*\s-[a-z]*f)`),
    explain:
      "Moves the branch or removes untracked and ignored files. Commits after the target become unreachable.",
  },
  {
    id: "global-packages",
    tier: "confirm",
    tools: ["Bash"],
    pattern:
      /(\bnpm\b[^|;&]*\s(i|install|add)\b[^|;&]*\s(-g|--global)\b|\bpnpm\b[^|;&]*\sadd\b[^|;&]*\s(-g|--global)\b|\buv\s+tool\s+install\b|\bpipx\s+install\b|\bcargo\s+install\b|\b(winget|choco|scoop)\s+install\b|\bpip\b[^|;&]*\sinstall\b[^|;&]*--user\b)/i,
    explain: "Installs software for the whole user account, outside the project.",
  },
  {
    id: "agent-or-git-config-shell",
    tier: "confirm",
    tools: ["Bash"],
    pattern: new RegExp(
      `(${GIT}config\\b(?![^|;&]*\\s(--get|--list|-l)\\b)[^|;&]*--(global|system)\\b|\\bclaude\\s+(config|plugin|mcp)\\s+(set|add|install|remove|uninstall)\\b|\\bcodex\\s+(mcp|plugin)\\s+(add|install|remove)\\b)`,
      "i",
    ),
    explain: "Changes Claude, Codex or git configuration for every project.",
  },
  {
    id: "agent-or-git-config-files",
    tier: "confirm",
    tools: ["Edit", "Write", "MultiEdit"],
    check: writesAgentConfig,
    explain: "Changes Claude, Codex or git configuration for every project.",
  },
  {
    id: "database-migrations",
    tier: "confirm",
    tools: ["Bash"],
    pattern:
      /(\bprisma\s+migrate\s+(deploy|dev|reset)\b|\balembic\s+(upgrade|downgrade)\b|\bdiesel\s+migration\s+(run|redo|revert)\b|\bsqlx\s+migrate\s+(run|revert)\b|\bdb:migrate\b|manage\.py\s+migrate\b|\bgoose\b[^|;&]*\s(up|down|reset)\b|\bdrizzle-kit\s+(push|migrate)\b)/i,
    explain: "Database migrations change data and schema; some cannot be undone.",
  },
];

export function makeCall(context: GuardContext): Call {
  const answers = new Map<string, Promise<string | undefined>>();
  return {
    ...context,
    command: context.tool === "Bash" ? readCommand(context.subject) : context.subject,
    git: (...args) => {
      const key = args.join("\0");
      let answer = answers.get(key);
      if (!answer) {
        answer = execFile("git", [...args], {
          cwd: context.cwd,
          timeout: 10_000,
          windowsHide: true,
        }).then(
          ({ stdout }) => stdout.trim(),
          () => undefined,
        );
        answers.set(key, answer);
      }
      return answer;
    },
  };
}

async function applies(rule: Rule, call: Call): Promise<boolean> {
  if (!rule.tools.includes(call.tool)) return false;
  if (rule.role && rule.role !== call.role) return false;
  if (rule.pattern && !rule.pattern.test(call.command)) return false;
  return rule.check ? await rule.check(call) : true;
}

/** The rule that stops this call, or undefined when nothing does. */
export async function evaluate(call: Call): Promise<Rule | undefined> {
  for (const tier of ["block", "confirm"] as const) {
    for (const rule of RULES) {
      if (rule.tier === tier && (await applies(rule, call))) return rule;
    }
  }
  return undefined;
}
