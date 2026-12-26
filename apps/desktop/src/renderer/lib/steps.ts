/** Names the agent's steps in plain words. Tools of extensions and MCP servers show under their own name. */

import type { Step } from "../state/turns.ts";
import { shortPath } from "./format.ts";

export interface StepLabel {
	verb: string;
	/** What the step was about: a file, a command, a search. */
	target?: string;
	/** Whether the target is code or a path. */
	code: boolean;
}

/** Present and past of the verbs of known tools, with the argument that says what they were about. */
const TOOLS: Record<string, { now: string; past: string; argument: string }> = {
	bash: { now: "Running", past: "Ran", argument: "command" },
	powershell: { now: "Running", past: "Ran", argument: "command" },
	read: { now: "Reading", past: "Read", argument: "path" },
	edit: { now: "Editing", past: "Edited", argument: "path" },
	write: { now: "Writing", past: "Wrote", argument: "path" },
	grep: { now: "Searching for", past: "Searched for", argument: "pattern" },
	find: { now: "Finding", past: "Found files like", argument: "pattern" },
	ls: { now: "Listing", past: "Listed", argument: "path" },
};

export function labelStep(step: Step, cwd: string): StepLabel {
	if (step.kind === "thought") return { verb: "Thought", target: firstLine(step.text), code: false };
	if (step.kind === "command") return { verb: "Ran", target: step.command.trim().split("\n", 1)[0], code: true };
	const tool = TOOLS[step.name];
	const isRunning = step.state === "running";
	if (!tool) return { verb: isRunning ? "Using" : "Used", target: step.name, code: false };
	const target = step.args[tool.argument];
	return {
		verb: isRunning ? tool.now : tool.past,
		// The arguments arrive as the model writes them.
		target:
			typeof target !== "string"
				? undefined
				: tool.argument === "path"
					? shortPath(target, cwd)
					: target.trim().split("\n", 1)[0],
		code: true,
	};
}

/** The first line without its Markdown marks: thoughts often open with a title in bold. */
function firstLine(text: string): string {
	return text
		.trim()
		.split("\n", 1)[0]!
		.replace(/^[*#\s]+|[*\s]+$/gu, "");
}
