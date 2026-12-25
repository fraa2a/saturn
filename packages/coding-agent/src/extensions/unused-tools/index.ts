/** Leaves out the tools of extensions and MCP servers a repository's recent sessions did not use. `/tools` brings them back. */

import { parseArgs } from "../../cli/args.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { isMcpToolName } from "../../core/mcp-servers.ts";
import { findRepository, RepositoryStore } from "../repository-store.ts";
import { countPrompt, emptyUsage, isUnused, type UsageFile } from "./usage.ts";

const SECTION = "unused_tools";
const ALL = "All of them";

export default function unusedToolsExtension(pi: ExtensionAPI): void {
	let store: RepositoryStore<UsageFile> | undefined;
	let leftOut: string[] = [];
	/** Only a new conversation starts without tools. A resumed one keeps those it had. */
	let isUndecided = false;
	let loaded: string[] = [];
	let used = new Set<string>();
	let hasCounted = false;

	pi.on("session_start", async (event, ctx) => {
		leftOut = [];
		loaded = [];
		used = new Set();
		hasCounted = false;
		const repository = await findRepository(pi, ctx.cwd);
		store = repository ? new RepositoryStore("tools", repository, emptyUsage) : undefined;
		const isNew = (event.reason === "startup" || event.reason === "new") && !hasMessages(ctx);
		isUndecided = isNew && !choosesTools(pi);
	});

	// Not at the start of the session: MCP servers register their tools later.
	pi.on("before_agent_start", async (event, ctx) => {
		if (!store) return;
		if (isUndecided) {
			isUndecided = false;
			const file = await store.read();
			leftOut = findOptionalTools(pi).filter((name) => isUnused(file, name));
			if (leftOut.length > 0) {
				const active = pi.getActiveTools();
				pi.setActiveTools(active.filter((name) => !leftOut.includes(name)));
				await announce(store, file, leftOut, ctx);
			}
		}
		loaded = findOptionalTools(pi);
		if (leftOut.length > 0) event.systemPromptOptions.sections[SECTION] = formatSection(leftOut);
	});

	pi.on("tool_call", (event) => {
		used.add(event.toolName);
	});

	pi.on("agent_settled", async () => {
		if (!store || loaded.length === 0) return;
		const isFirst = !hasCounted;
		hasCounted = true;
		// Counts that cannot be written only delay the decision.
		await store.update((file) => countPrompt(file, loaded, used, isFirst)).catch(() => {});
	});

	pi.registerCommand("tools", {
		description: "Bring back tools Saturn left out because recent sessions did not use them",
		getArgumentCompletions: (prefix) =>
			leftOut.filter((name) => name.startsWith(prefix)).map((name) => ({ value: name, label: name })),
		handler: async (args, ctx) => {
			if (!store || leftOut.length === 0) return ctx.ui.notify("All your tools are loaded.", "info");
			const names = args.trim() ? args.trim().split(/[\s,]+/) : await chooseTools(leftOut, ctx);
			const unknown = names.filter((name) => !leftOut.includes(name));
			if (unknown.length > 0) return ctx.ui.notify(`Not left out: ${unknown.join(", ")}`, "error");
			if (names.length === 0) return;
			pi.setActiveTools([...pi.getActiveTools(), ...names]);
			leftOut = leftOut.filter((name) => !names.includes(name));
			await store.update((file) => {
				file.kept.push(...names);
			});
			ctx.ui.notify(`Loaded from your next message, and kept from now on: ${names.join(", ")}`, "info");
		},
	});
}

/** Whether `--tools` or the settings name the tools to load. Saturn does not second-guess that choice. */
function choosesTools(pi: ExtensionAPI): boolean {
	return parseArgs(process.argv.slice(2)).tools !== undefined || pi.getSettings().defaultTools !== undefined;
}

function hasMessages(ctx: ExtensionContext): boolean {
	return ctx.sessionManager.getBranch().some((entry) => entry.type === "message" && entry.message.role === "user");
}

/** The active tools that do not come with Saturn. */
function findOptionalTools(pi: ExtensionAPI): string[] {
	const active = new Set(pi.getActiveTools());
	return pi
		.getAllTools()
		.filter((tool) => active.has(tool.name) && !isBuiltIn(tool.sourceInfo.source, tool.name))
		.map((tool) => tool.name);
}

/** Saturn's own tools stay. MCP tools come from the built-in `mcp` extension but belong to the user's servers. */
function isBuiltIn(source: string, name: string): boolean {
	return source === "builtin" && !isMcpToolName(name);
}

function formatSection(names: string[]): string {
	return `Not loaded, because recent sessions here did not use them: ${names.join(", ")}. If the task needs one, ask the user to run \`/tools <name>\`.`;
}

/** Tells the user once about each tool. */
async function announce(
	store: RepositoryStore<UsageFile>,
	file: UsageFile,
	names: string[],
	ctx: ExtensionContext,
): Promise<void> {
	const news = names.filter((name) => !file.announced.includes(name));
	if (news.length === 0) return;
	ctx.ui.notify(`Not loaded, unused in this repository: ${news.join(", ")}. /tools brings them back.`, "info");
	await store.update((data) => void data.announced.push(...news)).catch(() => {});
}

async function chooseTools(names: string[], ctx: ExtensionCommandContext): Promise<string[]> {
	const options = names.length > 1 ? [ALL, ...names] : names;
	const chosen = await ctx.ui.select("Not loaded, unused in this repository. Load again:", options);
	if (!chosen) return [];
	return chosen === ALL ? names : [chosen];
}
