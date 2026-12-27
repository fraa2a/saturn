// The calls Claude Code runs itself: Saturn shows them as steps and waits for their results here.

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { EditToolDetails } from "../../core/tools/edit.ts";

/** The result of an agent that goes on in the background only says that it started. */
export interface BackgroundStart {
	isBackground: true;
}

type ToolDetails = EditToolDetails | BackgroundStart | undefined;
type ToolResult = AgentToolResult<ToolDetails>;

interface ToolRun {
	result?: ToolResult;
	wake: (() => void)[];
}

export class ClaudeToolCalls {
	private readonly runs = new Map<string, ToolRun>();
	private isClosed = false;

	add(id: string): void {
		if (!this.runs.has(id)) this.runs.set(id, { wake: [] });
	}

	/** Takes the results a message of Claude Code brings. */
	handleResults(message: SDKUserMessage): void {
		const { content } = message.message;
		if (typeof content === "string") return;
		for (const block of content) {
			if (block.type !== "tool_result") continue;
			this.settle(block.tool_use_id, {
				content: readContent(block.content),
				details: readDetails(message.tool_use_result),
				...(block.is_error && { isError: true }),
			});
		}
	}

	/** Claude Code is gone: nothing else will answer. */
	close(): void {
		this.isClosed = true;
		for (const [id, run] of this.runs) if (!run.result) this.settle(id, NO_RESULT);
	}

	/** The tool behind a call of Claude Code. `stop` ends the turn when Saturn's run is aborted. */
	find(id: string, name: string, stop: () => void): AgentTool<typeof ARGUMENTS> | undefined {
		if (!this.runs.has(id)) return undefined;
		return {
			name,
			label: name,
			description: "Run by Claude Code.",
			parameters: ARGUMENTS,
			execute: (_id, _args, signal) => this.waitFor(id, signal, stop),
		};
	}

	private settle(id: string, result: ToolResult): void {
		const run = this.runs.get(id);
		// Subagents have calls of their own, which are not steps of this conversation.
		if (!run) return;
		run.result = result;
		for (const wake of run.wake.splice(0)) wake();
	}

	private async waitFor(id: string, signal: AbortSignal | undefined, stop: () => void): Promise<ToolResult> {
		const run = this.runs.get(id)!;
		if (!run.result && !this.isClosed) {
			await new Promise<void>((resolve) => {
				const onAbort = () => {
					stop();
					resolve();
				};
				run.wake.push(() => {
					signal?.removeEventListener("abort", onAbort);
					resolve();
				});
				if (signal?.aborted) onAbort();
				else signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
		return run.result ?? NO_RESULT;
	}
}

const ARGUMENTS = Type.Object({}, { additionalProperties: true });

const NO_RESULT: ToolResult = {
	content: [{ type: "text", text: "Stopped before it finished." }],
	details: undefined,
	isError: true,
};

type ResultBlock = Extract<Exclude<SDKUserMessage["message"]["content"], string>[number], { type: "tool_result" }>;

function readContent(content: ResultBlock["content"]): (TextContent | ImageContent)[] {
	if (content === undefined) return [];
	if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
	return content.flatMap((block): (TextContent | ImageContent)[] => {
		if (block.type === "text") return [{ type: "text", text: block.text }];
		if (block.type === "image" && block.source.type === "base64") {
			return [{ type: "image", data: block.source.data, mimeType: block.source.media_type }];
		}
		return [];
	});
}

/** One hunk of the patch that Claude Code reports for a changed file. */
interface PatchHunk {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	lines: string[];
}

/** What a tool reports beside its text. The change of a file takes the form of Saturn's own edit tool. */
function readDetails(output: unknown): ToolDetails {
	// Wire input: its shape depends on the tool.
	if (typeof output !== "object" || output === null) return undefined;
	if ("status" in output && output.status === "async_launched") return { isBackground: true };
	if (!("structuredPatch" in output)) return undefined;
	const hunks = output.structuredPatch;
	if (!Array.isArray(hunks) || hunks.length === 0) return undefined;
	return formatPatch(hunks as PatchHunk[]);
}

function formatPatch(hunks: readonly PatchHunk[]): EditToolDetails {
	const last = hunks.at(-1)!;
	const width = String(Math.max(last.oldStart + last.oldLines, last.newStart + last.newLines)).length;
	const diff: string[] = [];
	const patch: string[] = [];
	let firstChangedLine: number | undefined;
	for (const hunk of hunks) {
		if (diff.length > 0) diff.push(` ${"".padStart(width)} ...`);
		patch.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines);
		let oldLine = hunk.oldStart;
		let newLine = hunk.newStart;
		for (const line of hunk.lines) {
			const sign = line[0];
			// "\ No newline at end of file".
			if (sign === "\\") continue;
			if (sign !== " ") firstChangedLine ??= newLine;
			diff.push(`${sign}${String(sign === "-" ? oldLine : newLine).padStart(width)} ${line.slice(1)}`);
			if (sign !== "+") oldLine++;
			if (sign !== "-") newLine++;
		}
	}
	return { diff: diff.join("\n"), patch: patch.join("\n"), firstChangedLine };
}
