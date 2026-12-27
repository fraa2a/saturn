// Draws Claude Code's own tools in the terminal, like Saturn's tools that do the same.

import { Text } from "@earendil-works/pi-tui";
import type { ToolRenderers } from "../../core/extensions/types.ts";
import { createAllToolRenderers } from "../../core/tools/renderers/index.ts";
import { describeToolTarget } from "./protocol.ts";

/** Renderers by tool name, for the tools Claude Code has. */
export function createClaudeToolRenderers(): Record<string, ToolRenderers> {
	const saturn = createAllToolRenderers();
	return {
		Bash: withoutTimeout(saturn.bash),
		PowerShell: withoutTimeout(saturn.powershell),
		Read: saturn.read,
		Edit: saturn.edit,
		Write: saturn.write,
		Grep: saturn.grep,
		Glob: saturn.find,
		Agent: nameAndTarget("Agent"),
		Task: nameAndTarget("Task"),
		WebFetch: nameAndTarget("WebFetch"),
		WebSearch: nameAndTarget("WebSearch"),
		Skill: nameAndTarget("Skill"),
	};
}

/** Claude Code counts timeouts in milliseconds, Saturn in seconds. */
function withoutTimeout(renderers: ToolRenderers): ToolRenderers {
	return {
		...renderers,
		renderCall: (args, theme, context) =>
			renderers.renderCall!({ ...(args as Record<string, unknown>), timeout: undefined }, theme, context),
	};
}

function nameAndTarget(name: string): ToolRenderers {
	return {
		renderCall: (args, theme) =>
			new Text(
				`${theme.fg("toolTitle", theme.bold(name))} ${theme.fg("accent", describeToolTarget(name, args as Record<string, unknown>))}`,
				0,
				0,
			),
	};
}
