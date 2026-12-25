/** Shortens the output of known commands before the model reads it. The original stays in a file the notice names. */

import type { ExtensionAPI, ToolResultEventResult } from "../../core/extensions/types.ts";
import type { BashToolDetails, BashToolInput, BashToolOutput } from "../../core/tools/bash.ts";
import { truncateTail } from "../../core/tools/truncate.ts";
import { writeOutputFile } from "../../utils/output-files.ts";
import { filterOutput } from "./filter.ts";

export default function outputFiltersExtension(pi: ExtensionAPI): void {
	pi.on("tool_result", async (event): Promise<ToolResultEventResult | undefined> => {
		if (event.toolName !== "bash" && event.toolName !== "powershell") return undefined;
		// A script that called the tool reads the result itself. Timeouts and aborts have no structured content.
		if (event.parentToolCallId || !event.structuredContent) return undefined;
		// The shell tools' input and structured content follow their schemas.
		const { command } = event.input as BashToolInput;
		const result = event.structuredContent as BashToolOutput;
		if (result.truncated) return undefined;
		const filtered = filterOutput(command, result.output);
		if (!filtered) return undefined;

		const shown = truncateTail(filtered.text);
		const notes = [...filtered.removed];
		if (shown.truncated) notes.push(`all but the last ${shown.outputLines} of ${shown.totalLines} lines`);
		let text = shown.content;
		let path = (event.details as BashToolDetails | undefined)?.fullOutputPath;
		if (notes.length > 0) {
			path ??= await writeOutputFile("saturn-output", ".log", result.output);
			text += `\n\n[Left out: ${notes.join(", ")}. Full output: ${path}]`;
		}
		if (result.exit_code !== 0) text += `\n\nCommand exited with code ${result.exit_code}`;
		// Always set: without details the runner keeps the original ones, which may describe a truncation that is gone.
		const details: BashToolDetails = shown.truncated ? { truncation: shown, fullOutputPath: path } : {};
		return {
			content: [{ type: "text", text }],
			details,
			structuredContent: event.structuredContent,
		};
	});
}
