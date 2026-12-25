import type { InlineExtension } from "../core/extensions/types.ts";
import agentmeshExtension from "./agentmesh/index.ts";
import claudeCodeExtension from "./claude-code/index.ts";
import codemodeExtension from "./codemode/index.ts";
import llamaExtension from "./llama/index.ts";
import mcpExtension from "./mcp/index.ts";
import outputFiltersExtension from "./output-filters/index.ts";
import repositoryFactsExtension from "./repository-facts/index.ts";
import saturnLookExtension from "./saturn-look/index.ts";
import stuckAgentExtension from "./stuck-agent/index.ts";
import toolSearchExtension from "./tool-search/index.ts";
import unusedToolsExtension from "./unused-tools/index.ts";

export const builtInExtensions: InlineExtension[] = [
	{ name: "saturn-look", factory: saturnLookExtension, builtin: true },
	{ name: "agentmesh", factory: agentmeshExtension, builtin: true },
	{ name: "claude-code", factory: claudeCodeExtension, builtin: true },
	{ name: "output-filters", factory: outputFiltersExtension, builtin: true },
	{ name: "repository-facts", factory: repositoryFactsExtension, builtin: true },
	{ name: "unused-tools", factory: unusedToolsExtension, builtin: true },
	{ name: "stuck-agent", factory: stuckAgentExtension, builtin: true },
	{ name: "llama.cpp", factory: llamaExtension, builtin: true },
	// Replaceable: an extension that registers `codemode`, `tool_search`, or `/mcp` (such as a third-party
	// MCP extension) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
];
