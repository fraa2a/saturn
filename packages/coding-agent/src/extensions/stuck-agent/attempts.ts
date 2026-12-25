// Follows the attempts of one prompt and says when the same failure keeps coming back.

import { stripVTControlCharacters } from "node:util";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Snapshot } from "./worktree.ts";

/** How often one failure must come back before the agent counts as stuck. */
export const REPEATS = 3;
/** Shorter failures, such as a search without matches, say too little to compare. */
const MIN_FAILURE_LENGTH = 12;
const MAX_ERROR_LENGTH = 1500;
const MAX_ATTEMPTS_LENGTH = 2500;
const MAX_ATTEMPT_LENGTH = 300;

interface Failure {
	/** The failure without what changes between equal ones: numbers, colours, spacing. */
	signature: string;
	tool: string;
	text: string;
}

interface Turn {
	entryIds: string[];
	attempts: string[];
	failures: Failure[];
	/** The files before the turn, where Saturn may restore them. */
	filesBefore: Snapshot | undefined;
}

export interface Stuck {
	/** Everything from the first of the equal failures on. */
	entryIds: string[];
	tool: string;
	error: string;
	attempts: string[];
	filesBefore: Snapshot | undefined;
}

/** The turns since the prompt. */
export class Attempts {
	private readonly turns: Turn[] = [];

	/** Adds a finished turn and returns the way back when one of its failures came up for the last allowed time. */
	add(
		message: AssistantMessage,
		results: ToolResultMessage[],
		entryIds: string[],
		filesBefore: Snapshot | undefined,
	): Stuck | undefined {
		const failures = results.flatMap((result) => readFailure(result) ?? []);
		const attempts = message.content.flatMap((part) =>
			part.type === "toolCall" ? [describeCall(part.name, part.arguments)] : [],
		);
		this.turns.push({ entryIds, attempts, failures, filesBefore });
		for (const failure of failures) {
			const isSame = (turn: Turn) => turn.failures.some(({ signature }) => signature === failure.signature);
			if (this.turns.filter(isSame).length < REPEATS) continue;
			const first = this.turns.findIndex(isSame);
			const dropped = this.turns.slice(first);
			return {
				entryIds: dropped.flatMap((turn) => turn.entryIds),
				tool: failure.tool,
				error: failure.text,
				attempts: dropped.flatMap((turn) => turn.attempts),
				filesBefore: dropped[0]!.filesBefore,
			};
		}
		return undefined;
	}
}

function readFailure(result: ToolResultMessage): Failure | undefined {
	if (!result.isError) return undefined;
	const text = stripVTControlCharacters(
		result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
	)
		.replace(/\n*Command exited with code \d+\s*$/, "")
		.trim();
	if (text.length < MIN_FAILURE_LENGTH) return undefined;
	const plain = text
		.replace(/0x[\da-f]+|\b[\da-f]{7,}\b|\d+([.,]\d+)*/gi, "#")
		.replace(/\s+/g, " ")
		.toLowerCase();
	return { signature: `${result.toolName} ${plain}`, tool: result.toolName, text };
}

/** A tool call in one short line: its arguments, the long ones cut. */
function describeCall(name: string, args: Record<string, unknown>): string {
	const values = Object.values(args).map((value) => (typeof value === "string" ? value : JSON.stringify(value)));
	return `${name}: ${cut(values.join(" | ").replace(/\s+/g, " "), MAX_ATTEMPT_LENGTH)}`;
}

function cut(text: string, length: number): string {
	return text.length <= length ? text : `${text.slice(0, length)}...`;
}

/** The note the agent goes on with: what failed, what was tried, and where the files stand. */
export function formatNote(stuck: Stuck, filesRestored: boolean): string {
	const { error, attempts } = stuck;
	// The end of a long output usually holds the error.
	const shownError = error.length <= MAX_ERROR_LENGTH ? error : `...${error.slice(-MAX_ERROR_LENGTH)}`;
	const lines: string[] = [];
	let length = 0;
	for (const attempt of [...new Set(attempts)]) {
		length += attempt.length;
		if (length > MAX_ATTEMPTS_LENGTH) break;
		lines.push(`- ${attempt}`);
	}
	const files = filesRestored
		? "The files are back as they were before these attempts."
		: "The changes of these attempts are still in the files: look at them before you go on, and undo what did not help.";
	return `The same error came back ${REPEATS} times, so Saturn went back to before it. The attempts are no longer in this conversation.

The error, from ${stuck.tool}:
${shownError}

What was tried without success:
${lines.join("\n")}

${files} Do not repeat these attempts. Find out why they failed, then take a different approach.`;
}
