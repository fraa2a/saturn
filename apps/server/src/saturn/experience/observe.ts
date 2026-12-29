import { baseName, splitCommand } from "../outputFilters/command.ts";

export interface Invocation {
  readonly form: string;
  readonly tool: string;
}

export type Observation =
  | (Invocation & { readonly kind: "worked"; readonly command?: string })
  | (Invocation & { readonly kind: "missing"; readonly error: string });

const LAUNCHERS = new Set(["npx", "bunx", "uvx"]);
const RUNNERS =
  /^(pnpm (exec|dlx)|yarn (exec|dlx)|bun x|npm exec|uv run|poetry run|pipenv run|bundle exec)$/;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const WITH_SUBCOMMAND = new Set([
  "cargo",
  "go",
  "make",
  "just",
  "dotnet",
  "mvn",
  "gradle",
  "gradlew",
  "./gradlew",
  "deno",
]);
const PYTHON = /^(python[\d.]*|py)$/;
const MAX_WORDS = 10;

const CHECKS =
  /^(npm|pnpm|yarn|bun)( run)? [\w:.-]*(test|build|check|lint|types?|typecheck|format|verify)[\w:.-]*$|^(cargo (test|build|check|clippy|fmt)|go (test|build|vet)|(make|just) (test|build|check|lint)|dotnet (test|build)|mvn (test|verify|package)|(\.\/)?gradlew? (test|build|check))$|\b(pytest|unittest|vitest|jest|mocha|playwright|tsc|eslint|biome|ruff|mypy|pyright|tox|nox)$/;

const GIT_COMMIT = /\bgit\b[^;&|\n]*\scommit\b/;

export function isGitCommitCommand(command: string): boolean {
  return GIT_COMMIT.test(command);
}

export function observe(
  command: string,
  output: string,
  exitCode: number,
): Observation | undefined {
  const pipelines = splitCommand(command);
  if (!pipelines || pipelines.length > 2) return undefined;
  const [first, second] = pipelines;
  let folder = "";
  let pipeline = first;
  if (second) {
    const [name, target, ...rest] = first?.[0] ?? [];
    if (name !== "cd" || !target || rest.length > 0 || !/&&/.test(command)) return undefined;
    if (!/^[\w.][\w./-]*$/.test(target) || target.startsWith("..")) return undefined;
    folder = `cd ${target} && `;
    pipeline = second;
  }
  const invocation = pipeline?.[0] && readInvocation(pipeline[0]);
  if (!invocation) return undefined;
  const { tool } = invocation;
  const form = folder + invocation.form;
  const isPiped = pipeline!.length > 1;
  const error = exitCode !== 0 || isPiped ? findStartError(tool, output) : undefined;
  if (error) return { kind: "missing", form, tool, error };
  if (exitCode !== 0 || isPiped) return undefined;
  const check = CHECKS.test(invocation.form) ? formatCheck(pipeline![0]!) : undefined;
  return { kind: "worked", form, tool, ...(check ? { command: folder + check } : {}) };
}

function formatCheck(words: Array<string>): string | undefined {
  const kept = words.filter((word) => !/^(-v+|-q+|--verbose|--quiet|--silent)$/.test(word));
  const isPlain = kept.every(
    (word) =>
      /^(--?)?[\w@.][\w@./:=-]{0,60}$/.test(word) &&
      !/^[a-z]:|\.\.|pass|token|secret|key|auth/i.test(word),
  );
  return isPlain && kept.length <= MAX_WORDS ? kept.join(" ") : undefined;
}

function readInvocation(words: Array<string>): Invocation | undefined {
  let rest = words;
  if (rest[0] === "timeout") {
    const duration = rest.findIndex((word, i) => i > 0 && !word.startsWith("-"));
    if (duration === -1) return undefined;
    rest = rest.slice(duration + 1);
  }
  const [first, second, third] = rest;
  if (!first || /^\w+=/.test(first)) return undefined;
  const name = baseName(first);
  if (LAUNCHERS.has(name))
    return isWord(second) ? { form: `${name} ${second}`, tool: second } : undefined;
  if (RUNNERS.test(`${name} ${second}`)) {
    return isWord(third) ? { form: `${name} ${second} ${third}`, tool: third } : undefined;
  }
  if (PYTHON.test(name) && second === "-m") {
    return isWord(third) ? { form: `${first} -m ${third}`, tool: third } : undefined;
  }
  if (PYTHON.test(name)) return { form: first, tool: "python" };
  if (PACKAGE_MANAGERS.has(name)) {
    if (second === "run") {
      return isWord(third) ? { form: `${name} run ${third}`, tool: third } : undefined;
    }
    return isWord(second) ? { form: `${name} ${second}`, tool: second } : undefined;
  }
  if (WITH_SUBCOMMAND.has(name)) {
    return isWord(second) ? { form: `${first} ${second}`, tool: name } : undefined;
  }
  if (/^([a-z]:|[\\/~])/i.test(first)) return undefined;
  return { form: first, tool: name };
}

function isWord(word: string | undefined): word is string {
  return word !== undefined && /^[\w@][\w@./:-]*$/.test(word);
}

function findStartError(tool: string, output: string): string | undefined {
  const name =
    tool === "python" ? "(?:python[\\d.]*|py)" : tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const says = (pattern: string) => new RegExp(pattern, "i").test(output);
  if (
    says(`(^|[\\s:'"/\\\\])${name}['"]?: (command )?not found`) ||
    says(`['"]${name}['"] is not recognized`)
  ) {
    return "command not found";
  }
  if (says(`The term ['"]${name}['"] is not recognized`)) return "command not found";
  if (
    says(`No module named ['"]?${name}['"]?\\s*$`) ||
    says(`No module named ['"]?${name}['"]?\\r?\\n`)
  ) {
    return "no such module";
  }
  if (says(`Missing script:? ['"]?${name}['"]?`)) return "no such script";
  return undefined;
}
