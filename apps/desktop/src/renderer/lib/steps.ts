/** Names the agent's steps in plain words. Tools of extensions and MCP servers show under their own name. */

import type { Step } from "../state/turns.ts";
import type { IconName } from "../ui/Icon.tsx";
import { shortPath } from "./format.ts";

export interface StepLabel {
	icon: IconName;
	verb: string;
	/** What the step was about: a file, a command, a search. */
	target?: string;
	/** Whether the target is code or a path. */
	code: boolean;
}

interface Tool {
	icon: IconName;
	now: string;
	past: string;
	/** The arguments that say what the step was about, the first one present. */
	about: string[];
	target: "path" | "code" | "words";
	/** What it did and to how many of what: "ran 3 commands". */
	tally: [verb: string, noun: string];
}

const RUN: Tool = {
	icon: "prompt",
	now: "Running",
	past: "Ran",
	about: ["command"],
	target: "code",
	tally: ["ran", "command"],
};
const EDIT: Tool = {
	icon: "pencil",
	now: "Editing",
	past: "Edited",
	about: ["path", "file_path", "notebook_path"],
	target: "path",
	tally: ["edited", "file"],
};
const FIND: Tool = {
	icon: "folder",
	now: "Finding",
	past: "Found files like",
	about: ["pattern"],
	target: "code",
	tally: ["searched", "pattern"],
};
const AGENT: Tool = {
	icon: "spinner-planet",
	now: "Agent",
	past: "Agent",
	about: ["description", "task"],
	target: "words",
	tally: ["started", "agent"],
};
const PLAN: Tool = {
	icon: "view-list",
	now: "Planning",
	past: "Updated the plan",
	about: ["subject"],
	target: "words",
	tally: ["updated", "task"],
};

/** Tools of Saturn and of Claude Code, in lower case. */
const TOOLS: Record<string, Tool> = {
	bash: RUN,
	powershell: RUN,
	read: {
		icon: "document",
		now: "Reading",
		past: "Read",
		about: ["path", "file_path"],
		target: "path",
		tally: ["read", "file"],
	},
	edit: EDIT,
	multiedit: EDIT,
	notebookedit: EDIT,
	write: { ...EDIT, icon: "document-add", now: "Writing", past: "Wrote", tally: ["wrote", "file"] },
	grep: {
		icon: "search",
		now: "Searching for",
		past: "Searched for",
		about: ["pattern"],
		target: "code",
		tally: ["searched", "pattern"],
	},
	find: FIND,
	glob: FIND,
	ls: { icon: "folder", now: "Listing", past: "Listed", about: ["path"], target: "path", tally: ["listed", "folder"] },
	agent: AGENT,
	task: AGENT,
	subagent: AGENT,
	webfetch: {
		icon: "globe",
		now: "Opening",
		past: "Opened",
		about: ["url"],
		target: "words",
		tally: ["opened", "page"],
	},
	websearch: {
		icon: "globe",
		now: "Searching the web for",
		past: "Searched the web for",
		about: ["query"],
		target: "words",
		tally: ["looked up", "topic"],
	},
	skill: {
		icon: "book-open",
		now: "Using the skill",
		past: "Used the skill",
		about: ["skill"],
		target: "words",
		tally: ["used", "skill"],
	},
	toolsearch: {
		icon: "search",
		now: "Looking for tools",
		past: "Looked for tools",
		about: ["query"],
		target: "words",
		tally: ["used", "tool"],
	},
	askuserquestion: {
		icon: "user-asking",
		now: "Asking you",
		past: "Asked you",
		about: [],
		target: "words",
		tally: ["asked", "question"],
	},
	todowrite: PLAN,
	taskcreate: PLAN,
	taskupdate: PLAN,
	exitplanmode: PLAN,
};

export function labelStep(step: Step, cwd: string): StepLabel {
	if (step.kind === "thought") return { icon: "bulb", verb: "Thought", target: firstLine(step.text), code: false };
	if (step.kind === "command") return { icon: "prompt", verb: "Ran", target: firstOf(step.command), code: true };
	const isRunning = step.state === "running";
	const tool = TOOLS[step.name.toLowerCase()];
	if (!tool) return { icon: "flash", verb: isRunning ? "Using" : "Used", target: nameTool(step.name), code: false };
	// The arguments arrive as the model writes them.
	const about = tool.about.map((name) => step.args[name]).find((value) => typeof value === "string");
	return {
		icon: tool.icon,
		verb: isRunning ? tool.now : tool.past,
		target: about === undefined ? undefined : tool.target === "path" ? shortPath(about, cwd) : firstOf(about),
		code: tool.target !== "words",
	};
}

/** Claude Code names a tool of an MCP server `mcp__server__tool`. */
function nameTool(name: string): string {
	const [prefix, server, ...tool] = name.split("__");
	return prefix === "mcp" && tool.length > 0 ? `${server}: ${tool.join(" ").replaceAll("_", " ")}` : name;
}

function firstOf(text: string): string {
	return text.trim().split("\n", 1)[0]!;
}

/** The first line without its Markdown marks: thoughts often open with a title in bold. */
function firstLine(text: string): string {
	return firstOf(text).replace(/^[*#\s]+|[*\s]+$/gu, "");
}

/** How many steps of each kind, in the order the kinds first came: "Read 4 files, ran 2 commands". */
export function tallySteps(steps: Step[]): string {
	const counts = new Map<string, { verb: string; noun: string; count: number }>();
	for (const step of steps) {
		if (step.kind === "thought") continue;
		const [verb, noun] =
			step.kind === "command" ? RUN.tally : (TOOLS[step.name.toLowerCase()]?.tally ?? ["used", "tool"]);
		const key = `${verb} ${noun}`;
		const entry = counts.get(key) ?? { verb, noun, count: 0 };
		entry.count += 1;
		counts.set(key, entry);
	}
	if (counts.size === 0) return "Thought";
	const text = [...counts.values()]
		.map(({ verb, noun, count }) => `${verb} ${count} ${noun}${count === 1 ? "" : "s"}`)
		.join(", ");
	return text[0]!.toUpperCase() + text.slice(1);
}

/** Lines a step added and removed, for steps that changed a file. */
export function countChanges(step: Step): { additions: number; deletions: number } | undefined {
	if (step.kind !== "tool" || step.state !== "done") return undefined;
	const patch = (step.output?.details as { patch?: unknown } | undefined)?.patch;
	if (typeof patch !== "string") return undefined;
	const lines = patch.split("\n");
	return {
		additions: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++ ")).length,
		deletions: lines.filter((line) => line.startsWith("-") && !line.startsWith("--- ")).length,
	};
}
