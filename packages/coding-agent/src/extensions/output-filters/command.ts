// Finds which program's output a shell command shows, or none when that is not certain.

/** Programs that print nothing or a few plain lines no rule matches, so they may stand beside another program. */
const NEUTRAL = new Set(["cd", "pushd", "popd", "export", "unset", "set", "mkdir", "true", "echo", "pwd", "ls", "wc"]);
/** Programs that pass on part of the lines they read. */
const PASS_THROUGH = new Set(["head", "tail", "cat", "tee", "Out-String", "Out-Host"]);
const LAUNCHERS = new Set(["npx", "bunx", "time", "sudo", "env", "command"]);
/** `<launcher> <subcommand> <program>` forms. */
const RUNNERS = /^(pnpm (exec|dlx)|yarn (exec|dlx)|bun x|npm exec|uv run|poetry run|pipenv run|bundle exec)$/;

export interface Program {
	name: string;
	/** The first argument that is not an option. */
	subcommand: string | undefined;
}

/**
 * The one program whose output the command shows. Undefined when several programs print, or when the command uses
 * something this simple reading cannot follow, such as substitutions or loops.
 */
export function findProgram(command: string): Program | undefined {
	const pipelines = splitCommand(command);
	if (!pipelines) return undefined;
	let found: Program | undefined;
	for (const pipeline of pipelines) {
		const program = lastPrinting(pipeline);
		if (program === "unknown") return undefined;
		if (program === "neutral") continue;
		if (found && found.name !== program.name) return undefined;
		found ??= program;
	}
	return found;
}

/** The program that runs in a package script, read from the `> command` line npm and pnpm print before its output. */
export function findScriptProgram(output: string): Program | undefined {
	const header = /^\s*> [^\n]+\n(?:> [^\n]*\n)*> ([^\n]+)\n/.exec(output.replaceAll("\r\n", "\n"));
	return header ? findProgram(header[1]!) : undefined;
}

/** Splits a command into pipelines of words, or undefined when it holds syntax that is not followed. */
export function splitCommand(command: string): string[][][] | undefined {
	const pipelines: string[][][] = [[[]]];
	let word: string | undefined;
	const words = () => pipelines.at(-1)!.at(-1)!;
	const endWord = () => {
		if (word !== undefined) words().push(word);
		word = undefined;
	};
	for (let i = 0; i < command.length; i++) {
		const char = command[i]!;
		if (char === "'" || char === '"') {
			const end = command.indexOf(char, i + 1);
			if (end === -1) return undefined;
			const text = command.slice(i + 1, end);
			if (char === '"' && /[`\\]|\$\(/.test(text)) return undefined;
			word = (word ?? "") + text;
			i = end;
		} else if (char === " " || char === "\t") {
			endWord();
		} else if (char === ">" || (char === "&" && command[i + 1] === ">")) {
			// A redirection: its file descriptor and target are not arguments.
			if (word !== undefined && !/^\d$/.test(word)) endWord();
			word = undefined;
			const target = /^&?>>?\s*(&\d|"[^"]*"|'[^']*'|[^\s;|&"']+)/.exec(command.slice(i));
			if (!target) return undefined;
			i += target[0].length - 1;
		} else if (char === "&" && command[i + 1] === "&") {
			endWord();
			pipelines.push([[]]);
			i++;
		} else if (char === "|") {
			endWord();
			if (command[i + 1] === "|") {
				pipelines.push([[]]);
				i++;
			} else pipelines.at(-1)!.push([]);
		} else if (char === ";" || char === "\n" || char === "\r") {
			endWord();
			pipelines.push([[]]);
		} else if ("&<(){}`#".includes(char) || (char === "$" && command[i + 1] === "(")) {
			return undefined;
		} else {
			word = (word ?? "") + char;
		}
	}
	endWord();
	return pipelines.filter((pipeline) => pipeline.some((part) => part.length > 0));
}

function lastPrinting(pipeline: string[][]): Program | "neutral" | "unknown" {
	for (let i = pipeline.length - 1; i >= 0; i--) {
		const program = readProgram(pipeline[i]!);
		if (!program) return "unknown";
		if (i > 0 && PASS_THROUGH.has(program.name)) continue;
		return NEUTRAL.has(program.name) ? "neutral" : program;
	}
	return "unknown";
}

function readProgram(words: string[]): Program | undefined {
	let i = 0;
	for (; i < words.length; i++) {
		const word = words[i]!;
		if (/^\w+=/.test(word) || LAUNCHERS.has(word)) continue;
		if (word === "timeout") {
			// `timeout [options] <duration> <command>`
			while (words[i + 1]?.startsWith("-")) i++;
			i++;
			continue;
		}
		if (i > 0 && word.startsWith("-")) continue;
		if (RUNNERS.test(`${word} ${words[i + 1]}`)) {
			i++;
			continue;
		}
		break;
	}
	const first = words[i];
	if (first === undefined) return undefined;
	const rest = words.slice(i + 1);
	const name = baseName(first);
	if (name === "node" || name === "python" || name === "python3" || name === "py") return readScript(rest);
	if (name === "git" && rest[0] === "grep") return { name: "grep", subcommand: undefined };
	return { name, subcommand: rest.find((word) => !word.startsWith("-") && !word.startsWith("+")) };
}

/** `node node_modules/<package>/...` and `python -m <module>` run that package. */
function readScript(args: string[]): Program | undefined {
	const [script, ...rest] = args;
	const subcommand = rest.find((word) => !word.startsWith("-"));
	if (script === "-m" && rest[0]) return { name: rest[0], subcommand: rest[1] };
	const name = script && /node_modules[\\/](?:\.bin[\\/])?([\w.-]+)/.exec(script)?.[1];
	if (!name) return undefined;
	return { name: name === "typescript" ? "tsc" : baseName(name), subcommand };
}

/** A program's name without its folder and Windows extension. */
export function baseName(path: string): string {
	return path
		.split(/[\\/]/)
		.at(-1)!
		.replace(/\.(exe|cmd|bat|ps1)$/i, "");
}
