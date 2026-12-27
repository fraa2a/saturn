// Writes one Saturn assistant message from what Claude Code sends for one step: its thoughts, text and tool calls.

import type { SDKAssistantMessage, SDKPartialAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Model,
	parseStreamingJson,
	type TextContent,
	type ThinkingContent,
	type ToolCall,
} from "@earendil-works/pi-ai";
import { buildPlanUsage, type RawUsage } from "./protocol.ts";

type OpenBlock =
	| { kind: "text"; contentIndex: number }
	| { kind: "thinking"; contentIndex: number }
	| { kind: "tool"; contentIndex: number; partialJson: string };

export function createAssistantMessage(model: Model<"claude-code">): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: buildPlanUsage(undefined),
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

export class StepWriter {
	readonly output: AssistantMessage;
	/** Whether Claude is in the middle of a message that streams. */
	isStreaming = false;
	private readonly stream: AssistantMessageEventStream;
	private readonly blocks = new Map<number, OpenBlock>();
	private started = false;
	/** Whether the blocks of the next complete message already streamed. */
	private hasStreamedBlocks = false;
	private usage: RawUsage | undefined;
	private stopReason: string | undefined;

	constructor(stream: AssistantMessageEventStream, model: Model<"claude-code">) {
		this.stream = stream;
		this.output = createAssistantMessage(model);
	}

	get hasToolCalls(): boolean {
		return this.output.content.some((block) => block.type === "toolCall");
	}

	writeEvent({ event }: SDKPartialAssistantMessage): void {
		switch (event.type) {
			case "message_start":
				this.isStreaming = true;
				if (event.message.model) this.output.responseModel = event.message.model;
				this.usage = event.message.usage;
				return;
			case "message_delta":
				if (event.delta.stop_reason) this.stopReason = event.delta.stop_reason;
				this.usage = { ...this.usage, ...event.usage };
				return;
			case "message_stop":
				this.isStreaming = false;
				return;
			case "content_block_start": {
				const block = event.content_block;
				if (block.type === "text") {
					this.openText(event.index, block.text);
				} else if (block.type === "thinking") {
					this.openThinking(event.index, block.thinking);
				} else if (block.type === "tool_use") {
					const contentIndex = this.openToolCall(block.id, block.name);
					this.blocks.set(event.index, { kind: "tool", contentIndex, partialJson: "" });
				} else {
					return;
				}
				this.hasStreamedBlocks = true;
				return;
			}
			case "content_block_delta": {
				const block = this.blocks.get(event.index);
				if (!block) return;
				const { delta } = event;
				if (block.kind === "text" && delta.type === "text_delta") {
					this.addText(block.contentIndex, delta.text);
				} else if (block.kind === "thinking" && delta.type === "thinking_delta") {
					this.addThinking(block.contentIndex, delta.thinking);
				} else if (block.kind === "tool" && delta.type === "input_json_delta") {
					block.partialJson += delta.partial_json;
					this.toolCallAt(block.contentIndex).arguments = parseStreamingJson(block.partialJson);
					this.stream.push({
						type: "toolcall_delta",
						contentIndex: block.contentIndex,
						delta: delta.partial_json,
						partial: this.output,
					});
				}
				return;
			}
			case "content_block_stop":
				this.closeBlock(event.index);
				return;
		}
	}

	/** Claude Code repeats streamed blocks in a complete message, which has the final arguments of tool calls. */
	writeMessage(message: SDKAssistantMessage["message"]): void {
		if (message.model) this.output.responseModel = message.model;
		if (!this.isStreaming) {
			this.usage = message.usage ?? this.usage;
			if (message.stop_reason) this.stopReason = message.stop_reason;
		}
		for (const block of message.content) {
			if (block.type === "tool_use") {
				const known = this.output.content.findIndex(({ type }, index) => {
					return type === "toolCall" && this.toolCallAt(index).id === block.id;
				});
				const contentIndex = known === -1 ? this.openToolCall(block.id, block.name) : known;
				this.toolCallAt(contentIndex).arguments = (block.input ?? {}) as ToolCall["arguments"];
				if (known === -1) this.closeToolCall(contentIndex);
			} else if (!this.hasStreamedBlocks) {
				if (block.type === "thinking" && block.thinking) {
					this.openThinking(-1, block.thinking);
				} else if (block.type === "text" && block.text) {
					this.openText(-1, block.text);
				}
				this.closeBlock(-1);
			}
		}
		this.closeBlocks();
		this.hasStreamedBlocks = false;
	}

	writeText(text: string): void {
		this.openText(-1, text);
		this.closeBlock(-1);
	}

	/** Ends the message at its tool calls: Saturn waits for their results, then asks for the next step. */
	endWithTools(): void {
		this.end("toolUse");
	}

	/** Takes the usage of the whole turn, for a Claude Code that reports none for the step. */
	addMissingUsage(turnUsage: RawUsage): void {
		this.usage ??= turnUsage;
	}

	/** Ends the message as the answer of the turn. */
	endTurn(): void {
		this.end(this.stopReason === "max_tokens" ? "length" : "stop");
	}

	fail(reason: "error" | "aborted", errorMessage: string): void {
		this.closeBlocks();
		this.output.usage = buildPlanUsage(this.usage);
		this.output.stopReason = reason;
		this.output.errorMessage = errorMessage;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	private end(reason: "stop" | "length" | "toolUse"): void {
		this.closeBlocks();
		this.start();
		this.output.usage = buildPlanUsage(this.usage);
		this.output.stopReason = reason;
		this.stream.push({ type: "done", reason, message: this.output });
		this.stream.end();
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private openText(index: number, text: string): void {
		this.start();
		const contentIndex = this.output.content.push({ type: "text", text: "" }) - 1;
		this.blocks.set(index, { kind: "text", contentIndex });
		this.stream.push({ type: "text_start", contentIndex, partial: this.output });
		if (text) this.addText(contentIndex, text);
	}

	private addText(contentIndex: number, delta: string): void {
		(this.output.content[contentIndex] as TextContent).text += delta;
		this.stream.push({ type: "text_delta", contentIndex, delta, partial: this.output });
	}

	private openThinking(index: number, thinking: string): void {
		this.start();
		const contentIndex = this.output.content.push({ type: "thinking", thinking: "" }) - 1;
		this.blocks.set(index, { kind: "thinking", contentIndex });
		this.stream.push({ type: "thinking_start", contentIndex, partial: this.output });
		if (thinking) this.addThinking(contentIndex, thinking);
	}

	private addThinking(contentIndex: number, delta: string): void {
		(this.output.content[contentIndex] as ThinkingContent).thinking += delta;
		this.stream.push({ type: "thinking_delta", contentIndex, delta, partial: this.output });
	}

	private openToolCall(id: string, name: string): number {
		this.start();
		const contentIndex = this.output.content.push({ type: "toolCall", id, name, arguments: {} }) - 1;
		this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
		return contentIndex;
	}

	private toolCallAt(contentIndex: number): ToolCall {
		return this.output.content[contentIndex] as ToolCall;
	}

	private closeToolCall(contentIndex: number): void {
		const toolCall = this.toolCallAt(contentIndex);
		this.stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: this.output });
	}

	private closeBlock(index: number): void {
		const block = this.blocks.get(index);
		if (!block) return;
		this.blocks.delete(index);
		const { contentIndex } = block;
		const partial = this.output;
		if (block.kind === "tool") {
			this.closeToolCall(contentIndex);
		} else if (block.kind === "text") {
			const content = (partial.content[contentIndex] as TextContent).text;
			this.stream.push({ type: "text_end", contentIndex, content, partial });
		} else {
			const content = (partial.content[contentIndex] as ThinkingContent).thinking;
			this.stream.push({ type: "thinking_end", contentIndex, content, partial });
		}
	}

	private closeBlocks(): void {
		for (const index of [...this.blocks.keys()]) this.closeBlock(index);
	}
}
