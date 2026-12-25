// Reads from one shell command how a program was started and whether that way of starting it works here.

import { baseName, splitCommand } from "../output-filters/command.ts";

/** How a program was started, without its arguments: `npm run check`, `python -m pytest`. */
export interface Invocation {
	form: string;
	/** The program or package script, the same for every way to start it. */
	tool: string;
}

export type Observation =
	/** `command` is the whole command, when it holds nothing private and is worth repeating as it is. */
	| (Invocation & { kind: "worked"; command?: string })
	/** The program could not be started this way. Says nothing about what it would have done. */
	| (Invocation & { kind: "missing"; error: string });

const LAUNCHERS = new Set(["npx", "bunx", "uvx"]);
const RUNNERS = /^(pnpm (exec|dlx)|yarn (exec|dlx)|bun x|npm exec|uv run|poetry run|pipenv run|bundle exec)$/;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
/** Programs whose first argument says what they do. */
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

/** Forms that test, build or check a project: the commands worth knowing from the start. */
const CHECKS =
	/^(npm|pnpm|yarn|bun)( run)? [\w:.-]*(test|build|check|lint|types?|typecheck|format|verify)[\w:.-]*$|^(cargo (test|build|check|clippy|fmt)|go (test|build|vet)|(make|just) (test|build|check|lint)|dotnet (test|build)|mvn (test|verify|package)|(\.\/)?gradlew? (test|build|check))$|\b(pytest|unittest|vitest|jest|mocha|playwright|tsc|eslint|biome|ruff|mypy|pyright|tox|nox)$/;

/** What a finished command shows, or undefined when it holds more than one program or proves nothing. */
export function observe(command: string, output: string, exitCode: number): Observation | undefined {
	const pipelines = splitCommand(command);
	if (!pipelines || pipelines.length > 2) return undefined;
	const [first, second] = pipelines;
	let folder = "";
	let pipeline = first;
	if (second) {
		// `cd <folder in the project> && <program>`. Another folder means nothing to other sessions.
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
	// The exit code of a pipe is the last program's.
	const isPiped = pipeline!.length > 1;
	const error = exitCode !== 0 || isPiped ? findStartError(tool, output) : undefined;
	if (error) return { kind: "missing", form, tool, error };
	if (exitCode !== 0 || isPiped) return undefined;
	const check = CHECKS.test(invocation.form) ? formatCheck(pipeline![0]!) : undefined;
	return { kind: "worked", form, tool, ...(check && { command: folder + check }) };
}

/**
 * The command with its arguments: without them it can do something else, such as run no tests and still end well.
 * Undefined when an argument is not a plain flag, name or path in the project, or could be a secret.
 */
function formatCheck(words: string[]): string | undefined {
	// How much it prints says nothing about what it does.
	const kept = words.filter((word) => !/^(-v+|-q+|--verbose|--quiet|--silent)$/.test(word));
	const isPlain = kept.every(
		(word) => /^(--?)?[\w@.][\w@./:=-]{0,60}$/.test(word) && !/^[a-z]:|\.\.|pass|token|secret|key|auth/i.test(word),
	);
	return isPlain && kept.length <= MAX_WORDS ? kept.join(" ") : undefined;
}

function readInvocation(words: string[]): Invocation | undefined {
	let rest = words;
	if (rest[0] === "timeout") {
		const duration = rest.findIndex((word, i) => i > 0 && !word.startsWith("-"));
		if (duration === -1) return undefined;
		rest = rest.slice(duration + 1);
	}
	const [first, second, third] = rest;
	// `VAR=value program`: the form alone would claim too much.
	if (!first || /^\w+=/.test(first)) return undefined;
	const name = baseName(first);
	if (LAUNCHERS.has(name)) return isWord(second) ? { form: `${name} ${second}`, tool: second } : undefined;
	if (RUNNERS.test(`${name} ${second}`)) {
		return isWord(third) ? { form: `${name} ${second} ${third}`, tool: third } : undefined;
	}
	if (PYTHON.test(name) && second === "-m") {
		return isWord(third) ? { form: `${first} -m ${third}`, tool: third } : undefined;
	}
	if (PYTHON.test(name)) return { form: first, tool: "python" };
	if (PACKAGE_MANAGERS.has(name)) {
		if (second === "run") return isWord(third) ? { form: `${name} run ${third}`, tool: third } : undefined;
		return isWord(second) ? { form: `${name} ${second}`, tool: second } : undefined;
	}
	if (WITH_SUBCOMMAND.has(name)) return isWord(second) ? { form: `${first} ${second}`, tool: name } : undefined;
	// An absolute path belongs to one machine and one checkout.
	if (/^([a-z]:|[\\/~])/i.test(first)) return undefined;
	return { form: first, tool: name };
}

function isWord(word: string | undefined): word is string {
	return word !== undefined && /^[\w@][\w@./:-]*$/.test(word);
}

/** Why the program did not start, in a few words, when the output says so about this very program. */
function findStartError(tool: string, output: string): string | undefined {
	const name = tool === "python" ? "(?:python[\\d.]*|py)" : tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const says = (pattern: string) => new RegExp(pattern, "i").test(output);
	if (says(`(^|[\\s:'"/\\\\])${name}['"]?: (command )?not found`) || says(`['"]${name}['"] is not recognized`)) {
		return "command not found";
	}
	// Windows PowerShell and PowerShell 7.
	if (says(`The term ['"]${name}['"] is not recognized`)) return "command not found";
	if (says(`No module named ['"]?${name}['"]?\\s*$`) || says(`No module named ['"]?${name}['"]?\\r?\\n`)) {
		return "no such module";
	}
	if (says(`Missing script:? ['"]?${name}['"]?`)) return "no such script";
	return undefined;
}
