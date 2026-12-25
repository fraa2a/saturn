// Applies the filters to the results of Claude Code's own tools. Input and responses come from another program, whose
// versions differ, so a shape that is not the expected one passes unchanged.

import { readFile } from "node:fs/promises";
import { isMcpToolName } from "../../core/mcp-servers.ts";
import { writeOutputFile } from "../../utils/output-files.ts";
import { type FilteredOutput, filterDocument, filterOutput, filterSearch, withNotices } from "./filter.ts";

type Fields = Record<string, unknown>;

/** About what one more call of the model costs. */
const MAX_UNSAVED_LENGTH = 10_000;

/** The response with shorter text, or undefined when it passes unchanged. */
export async function filterClaudeResult(toolName: string, input: unknown, response: unknown): Promise<unknown> {
	if (isMcpToolName(toolName)) return filterMcpResponse(response);
	if (!isFields(input) || !isFields(response)) return undefined;
	if (toolName === "Bash" || toolName === "PowerShell") return filterShellResponse(input, response);
	if (toolName === "Grep" && typeof response.content === "string") {
		const content = filterSearch(response.content);
		return content === undefined ? undefined : { ...response, content };
	}
	return undefined;
}

async function filterShellResponse(input: Fields, response: Fields): Promise<Fields | undefined> {
	const { command } = input;
	const { stdout, stderr, persistedOutputPath } = response;
	if (typeof command !== "string" || typeof stdout !== "string" || typeof stderr !== "string") return undefined;
	if (response.isImage === true) return undefined;
	if (typeof persistedOutputPath === "string") return filterSavedOutput(command, response, persistedOutputPath);
	const shorter: Fields = {};
	const output = filterOutput(command, stdout);
	if (output) shorter.stdout = await render(output, stdout);
	const errors = filterOutput(command, stderr);
	if (errors) shorter.stderr = await render(errors, stderr);
	return output || errors ? { ...response, ...shorter } : undefined;
}

/**
 * Output over 30,000 characters, which Claude Code saves and shows only the first 2,000 of. Claude then needs more calls
 * to search the file, so output that becomes short is shown whole.
 */
async function filterSavedOutput(command: string, response: Fields, path: string): Promise<Fields | undefined> {
	const filtered = filterOutput(command, await readFile(path, "utf8"));
	if (!filtered || filtered.text.length > MAX_UNSAVED_LENGTH) return undefined;
	return {
		...response,
		stdout: withNotices(filtered, path),
		persistedOutputPath: undefined,
		persistedOutputSize: undefined,
	};
}

async function filterMcpResponse(response: unknown): Promise<unknown> {
	if (typeof response === "string") {
		const filtered = filterDocument(response);
		return filtered && render(filtered, response);
	}
	if (!Array.isArray(response)) return undefined;
	let isShorter = false;
	const blocks = await Promise.all(
		response.map(async (block: unknown) => {
			if (!isFields(block) || block.type !== "text" || typeof block.text !== "string") return block;
			const filtered = filterDocument(block.text);
			if (!filtered) return block;
			isShorter = true;
			return { ...block, text: await render(filtered, block.text) };
		}),
	);
	return isShorter ? blocks : undefined;
}

async function render(filtered: FilteredOutput, original: string): Promise<string> {
	const path = filtered.removed.length > 0 ? await writeOutputFile("saturn-output", ".log", original) : undefined;
	return withNotices(filtered, path);
}

function isFields(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
