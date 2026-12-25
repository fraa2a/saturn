/** Shortens tool results before the model reads them. When something was left out, a notice names a file with the original. */

import { readFile, stat } from "node:fs/promises";
import type { TextContent } from "@earendil-works/pi-ai";
import type {
	BashToolResultEvent,
	ExtensionAPI,
	PowerShellToolResultEvent,
	ReadToolResultEvent,
	ToolResultEvent,
	ToolResultEventResult,
} from "../../core/extensions/types.ts";
import { isMcpToolName } from "../../core/mcp-servers.ts";
import type { BashToolDetails, BashToolInput, BashToolOutput } from "../../core/tools/bash.ts";
import { resolveReadPath } from "../../core/tools/path-utils.ts";
import type { ReadToolInput } from "../../core/tools/read.ts";
import { truncateHead, truncateTail } from "../../core/tools/truncate.ts";
import { writeOutputFile } from "../../utils/output-files.ts";
import { CLAUDE_TOOL_RESULT_CHANNEL, type ClaudeToolResult } from "../claude-code/tool-result.ts";
import type { CodemodeToolDetails } from "../codemode/tool.ts";
import type { McpToolDetails } from "../mcp/tools.ts";
import { filterClaudeResult } from "./claude.ts";
import { filterDocument, filterOutput, filterSearch, withNotices } from "./filter.ts";
import { isLogFile, shortenLog } from "./log.ts";

/** A larger log is left to searches and ranges. */
const MAX_LOG_BYTES = 5_000_000;
/** A smaller saving is not worth a second read for the exact lines. */
const MIN_LOG_SAVING = 2000;

export default function outputFiltersExtension(pi: ExtensionAPI): void {
	pi.on("tool_result", async (event, ctx): Promise<ToolResultEventResult | undefined> => {
		// A script that called the tool reads the result itself.
		if (event.parentToolCallId) return undefined;
		if (event.toolName === "bash" || event.toolName === "powershell") {
			return filterShellResult(event as BashToolResultEvent | PowerShellToolResultEvent);
		}
		if (event.toolName === "grep") return filterGrepResult(event);
		if (event.toolName === "read") return filterReadLog(event as ReadToolResultEvent, ctx.cwd);
		return isMcpToolName(event.toolName) || isMcpScript(event) ? filterDocuments(event) : undefined;
	});
	pi.events.on(CLAUDE_TOOL_RESULT_CHANNEL, (data) => {
		const result = data as ClaudeToolResult;
		result.replacement = filterClaudeResult(result.toolName, result.input, result.response);
	});
}

/** Whether a script called an MCP tool. Other scripts may show a file whose exact text an edit needs. */
function isMcpScript(event: ToolResultEvent): boolean {
	if (event.toolName !== "codemode") return false;
	const details = event.details as CodemodeToolDetails | undefined;
	return details?.calls.some((call) => isMcpToolName(call.name)) ?? false;
}

async function filterShellResult(
	event: BashToolResultEvent | PowerShellToolResultEvent,
): Promise<ToolResultEventResult | undefined> {
	// Timeouts and aborts have no structured content.
	if (!event.structuredContent) return undefined;
	// The shell tools' input and structured content follow their schemas.
	const { command } = event.input as BashToolInput;
	const result = event.structuredContent as BashToolOutput;
	if (result.truncated) return undefined;
	const filtered = filterOutput(command, result.output);
	if (!filtered) return undefined;

	const isDocument = filtered.kind === "document";
	const shown = isDocument ? truncateHead(filtered.text) : truncateTail(filtered.text);
	// One line over the limit would leave nothing to show.
	if (shown.content === "") return undefined;
	const removed = [...filtered.removed];
	if (shown.truncated) {
		removed.push(`all but the ${isDocument ? "first" : "last"} ${shown.outputLines} of ${shown.totalLines} lines`);
	}
	let path = event.details?.fullOutputPath;
	if (removed.length > 0) path ??= await writeOutputFile("saturn-output", ".log", result.output);
	const showsProblems = filtered.showsProblems && !shown.truncated;
	let text = withNotices({ ...filtered, text: shown.content, removed, showsProblems }, path);
	if (result.exit_code !== 0) text += `\n\nCommand exited with code ${result.exit_code}`;
	// Always set: without details the runner keeps the original ones, which may describe a truncation that is gone.
	const details: BashToolDetails = shown.truncated ? { truncation: shown, fullOutputPath: path } : {};
	return { content: [{ type: "text", text }], details, structuredContent: event.structuredContent };
}

/** Shortens a log that was read from its start without a limit. A range is what the model asked for, so it stays. */
async function filterReadLog(event: ReadToolResultEvent, cwd: string): Promise<ToolResultEventResult | undefined> {
	const { path, offset, limit } = event.input as ReadToolInput;
	const [block] = event.content;
	// Models also send null for an argument they leave out.
	if (event.isError || (offset ?? 1) > 1 || (limit ?? undefined) !== undefined) return undefined;
	if (!isLogFile(path) || block?.type !== "text") return undefined;
	const truncation = event.details?.truncation;
	const source = truncation?.truncated
		? await readWholeLog(resolveReadPath(path, cwd), truncation.content)
		: block.text;
	const short = source === undefined ? undefined : shortenLog(source);
	if (!short || block.text.length - short.text.length < MIN_LOG_SAVING || truncateHead(short.text).truncated) {
		return undefined;
	}
	const notice = `[Left out: ${short.leftOut} routine lines, which differ from shown ones only in numbers or ids. Every error and warning is shown. Read with offset and limit to see exact lines.]`;
	return {
		content: [{ type: "text", text: `${short.text}\n\n${notice}` }],
		details: {},
		structuredContent: event.structuredContent,
	};
}

/** The whole file, or undefined when it is too large or not the one the tool read, such as one on another machine. */
async function readWholeLog(path: string, start: string): Promise<string | undefined> {
	try {
		if (start === "" || (await stat(path)).size > MAX_LOG_BYTES) return undefined;
		const source = await readFile(path, "utf8");
		return source.startsWith(start) ? source : undefined;
	} catch {
		return undefined;
	}
}

function filterGrepResult(event: ToolResultEvent): ToolResultEventResult | undefined {
	const [block] = event.content;
	if (block?.type !== "text") return undefined;
	// The tool's own notices about limits follow the matches.
	const [, matches = "", notices = ""] = /^([\s\S]*?)(\n\n\[[^\n]*\])?$/.exec(block.text) ?? [];
	const grouped = filterSearch(matches);
	if (grouped === undefined) return undefined;
	return { content: [{ type: "text", text: grouped + notices }], structuredContent: event.structuredContent };
}

/** Shortens what an MCP tool or a codemode script returned. Scripts return MCP results as JSON. */
async function filterDocuments(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
	const details = event.details as McpToolDetails | CodemodeToolDetails | undefined;
	const shown = event.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
	// Codemode's first text says how the script ended and is not part of its output.
	const status = event.toolName === "codemode" ? shown.shift() : undefined;
	const maxLength = shown.join("\n").length;
	// A long result reaches this point cut in the middle. The whole text may fit once it is compact.
	const cutPath = details?.fullOutputPath;
	const originals = cutPath ? [await readFile(cutPath, "utf8")] : shown;

	let isShorter = false;
	let path: string | undefined;
	const texts: string[] = [];
	for (const original of originals) {
		const filtered = filterDocument(original);
		if (!filtered) {
			texts.push(original);
			continue;
		}
		isShorter = true;
		const removed = [...filtered.removed];
		let { text } = filtered;
		if (cutPath && text.length > maxLength) {
			const head = truncateHead(text, { maxBytes: maxLength, maxLines: Number.POSITIVE_INFINITY });
			// One line over the limit would leave nothing to show.
			if (head.content === "") return undefined;
			text = head.content;
			removed.push(`all but the first ${head.outputLines} of ${head.totalLines} lines`);
		}
		const originalPath =
			removed.length > 0 ? (cutPath ?? (await writeOutputFile("saturn-output", ".txt", original))) : undefined;
		path ??= originalPath;
		texts.push(withNotices({ ...filtered, text, removed }, originalPath));
	}
	if (!isShorter) return undefined;
	if (status !== undefined) texts.unshift(status);
	return {
		content: [
			...texts.map((text): TextContent => ({ type: "text", text })),
			...event.content.filter((block) => block.type === "image"),
		],
		details: { ...details, fullOutputPath: path },
		structuredContent: event.structuredContent,
	};
}
