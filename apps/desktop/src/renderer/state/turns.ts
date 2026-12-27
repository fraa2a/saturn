/** Groups a conversation's messages into turns: what the user asked, the work it took, and what the agent said. */

import type { ImageContent, TextContent, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import { splitSkills } from "../../shared/skills.ts";
import type { Conversation, Item, ToolOutput } from "./conversation.ts";

export type Step =
	| {
			kind: "tool";
			id: string;
			name: string;
			args: Record<string, unknown>;
			state: "running" | "done" | "failed";
			output?: ToolOutput;
	  }
	| { kind: "thought"; id: string; text: string }
	| { kind: "command"; id: string; command: string; output: string; exitCode?: number };

export type Block =
	| { kind: "text"; id: string; text: string }
	| { kind: "work"; id: string; steps: Step[]; startedAt: number; endedAt: number }
	| { kind: "notice"; id: string; tone: "info" | "error"; text: string; detail?: string }
	/** The prompt did not reach the model: a hook of Claude Code refused it. */
	| { kind: "refused"; id: string; reason: string };

export interface Turn {
	id: string;
	user?: { entryId?: string; skills: string[]; text: string; images: ImageContent[]; sentAt: number };
	blocks: Block[];
	/** Time of the last message. */
	endedAt: number;
}

/** Opens the error of a prompt that was not sent. */
const REFUSED = "Not sent: ";

/** Turns that are over, by their first item: only the last one changes while the agent works. */
const finished = new WeakMap<Item, { length: number; turn: Turn }>();

export function groupTurns(conversation: Conversation): Turn[] {
	const { items, sending } = conversation;
	const starts = items.flatMap(({ message }, index) =>
		index === 0 || message.role === "user" || message.role === "bashExecution" ? [index] : [],
	);
	const turns = starts.map((start, position) => {
		const id = `turn-${start}`;
		const slice = items.slice(start, starts[position + 1]);
		if (position === starts.length - 1) return buildTurn(id, slice, sending ? undefined : conversation);
		const known = finished.get(slice[0]!);
		if (known?.length === slice.length) return known.turn;
		const turn = buildTurn(id, slice);
		finished.set(slice[0]!, { length: slice.length, turn });
		return turn;
	});
	if (sending) {
		const user = { skills: [], text: sending.text, images: sending.images, sentAt: Date.now() };
		turns.push({ id: `turn-${items.length}`, user, blocks: [], endedAt: Date.now() });
	}
	return turns.filter((turn) => turn.user || turn.blocks.length > 0);
}

/** `live` is the conversation when this is the turn its agent may be working on. */
function buildTurn(id: string, items: Item[], live?: Conversation): Turn {
	const turn: Turn = { id, blocks: [], endedAt: 0 };
	const tools = new Map<string, Extract<Step, { kind: "tool" }>>();

	const addStep = (step: Step, at: number) => {
		const last = turn.blocks.at(-1);
		if (last?.kind === "work") last.steps.push(step);
		else turn.blocks.push({ kind: "work", id: `work-${step.id}`, steps: [step], startedAt: at, endedAt: at });
	};
	const addContent = (content: (TextContent | ThinkingContent | ToolCall)[], messageId: string, at: number) => {
		content.forEach((block, index) => {
			const blockId = `${messageId}-${index}`;
			if (block.type === "text" && block.text.trim()) {
				endWork(turn, at);
				turn.blocks.push({ kind: "text", id: blockId, text: block.text });
			} else if (block.type === "thinking" && block.thinking.trim()) {
				addStep({ kind: "thought", id: blockId, text: block.thinking }, at);
			} else if (block.type === "toolCall") {
				const step: Extract<Step, { kind: "tool" }> = {
					kind: "tool",
					id: block.id,
					name: block.name,
					args: block.arguments,
					// A call without a result was cut off, unless the agent still works on it.
					state: live?.workingSince ? "running" : "failed",
					output: live?.running[block.id]?.output,
				};
				tools.set(block.id, step);
				addStep(step, at);
			}
		});
	};

	items.forEach(({ entryId, message }, index) => {
		const messageId = `${id}-${index}`;
		if (message.role !== "system") turn.endedAt = message.timestamp;
		switch (message.role) {
			case "user": {
				const { text, images } = splitContent(message.content);
				turn.user = { entryId, ...splitSkills(text), images, sentAt: message.timestamp };
				break;
			}
			case "assistant":
				addContent(message.content, messageId, message.timestamp);
				if (message.stopReason === "aborted") {
					turn.blocks.push({ kind: "notice", id: `${messageId}-end`, tone: "info", text: "Stopped" });
				} else if (message.stopReason === "error") {
					const text = message.errorMessage ?? "The model failed.";
					turn.blocks.push(
						text.startsWith(REFUSED)
							? { kind: "refused", id: `${messageId}-end`, reason: text.slice(REFUSED.length) }
							: { kind: "notice", id: `${messageId}-end`, tone: "error", text },
					);
				}
				break;
			case "toolResult": {
				const step = tools.get(message.toolCallId);
				if (step) {
					step.state = message.isError ? "failed" : "done";
					step.output = message;
				}
				endWork(turn, message.timestamp);
				break;
			}
			case "bashExecution": {
				const { command, output, exitCode, timestamp } = message;
				addStep({ kind: "command", id: messageId, command, output, exitCode }, timestamp);
				break;
			}
			case "compactionSummary":
			case "branchSummary": {
				const text =
					message.role === "branchSummary" ? "Continued from another branch" : "Earlier messages summarized";
				turn.blocks.push({ kind: "notice", id: messageId, tone: "info", text, detail: message.summary });
				break;
			}
			case "custom":
				if (message.display) {
					const { text } = splitContent(message.content);
					turn.blocks.push({ kind: "notice", id: messageId, tone: "info", text });
				}
				break;
		}
	});
	if (live?.streaming) addContent(live.streaming.content, `${id}-${items.length}`, live.streaming.timestamp);
	return turn;
}

/** Work lasts until the next thing that happens. */
function endWork(turn: Turn, at: number): void {
	const last = turn.blocks.at(-1);
	if (last?.kind === "work") last.endedAt = at;
}

function splitContent(content: string | (TextContent | ImageContent)[]): { text: string; images: ImageContent[] } {
	if (typeof content === "string") return { text: content, images: [] };
	return {
		text: content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n"),
		images: content.filter((block) => block.type === "image"),
	};
}

/** What the agent answered in a turn, for the clipboard. */
export function answerOf(turn: Turn): string {
	return turn.blocks
		.filter((block) => block.kind === "text")
		.map((block) => block.text)
		.join("\n\n");
}
