// The hand-off from the prompt builder to the orchestrator: a clean session in this Saturn, not a new terminal.

import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { resolveModelScopeFromModels } from "../../core/model-resolver.ts";
import { runAgentmesh } from "./process.ts";

const HANDOFF_TOOL = "agentmesh_handoff";
const SKILL_BLOCK = '<skill name="agentmesh" ';
/** `agentmesh prompt launch <id>`, which would open a terminal. */
const PROMPT_LAUNCH = /\bagentmesh(?:\.exe|\.cmd)?\s+prompt\s+launch\s+(?!-)([^\s;&|"'`]+)/i;

export interface OrchestratorModel {
	model: Model<Api>;
	thinkingLevel: ModelThinkingLevel | undefined;
}

/** The model a name or `provider/id[:thinking]` pattern stands for, preferring the provider in use. */
export function resolveOrchestratorModel(pattern: string, ctx: ExtensionContext): OrchestratorModel | string {
	const available = ctx.modelRegistry.getAvailable();
	const { scopedModels } = resolveModelScopeFromModels([pattern], available);
	const match = scopedModels.find((scoped) => scoped.model.provider === ctx.model?.provider) ?? scopedModels[0];
	if (match && (scopedModels.length === 1 || match.model.provider === ctx.model?.provider)) {
		return { model: match.model, thinkingLevel: match.thinkingLevel };
	}
	const choices = (match ? scopedModels.map((scoped) => scoped.model) : available)
		.map((model) => `${model.provider}/${model.id}`)
		.join(", ");
	return match
		? `"${pattern}" matches several models, name one as provider/id: ${choices}`
		: `No available model matches "${pattern}". Available: ${choices}`;
}

/** Registers the hand-off tool and returns the handler of `/agentmesh --built <id>`. */
export function registerHandoff(pi: ExtensionAPI) {
	/** The model named with `/agentmesh --model`, for the run being defined. */
	let namedModel: string | undefined;
	/** The command that starts the orchestrator, once the model's turn is over. */
	let pending: string | undefined;

	const activate = () => {
		const active = pi.getActiveTools();
		if (!active.includes(HANDOFF_TOOL)) pi.setActiveTools([...active, HANDOFF_TOOL]);
	};

	pi.registerTool({
		name: HANDOFF_TOOL,
		label: "AgentMesh hand-off",
		description:
			"Hand a saved AgentMesh prompt to the orchestrator: Saturn clears this session and starts it on that prompt. Replaces `agentmesh prompt launch`; never open a terminal for it.",
		parameters: Type.Object({
			prompt_id: Type.String({ description: "Id printed by `agentmesh prompt save`" }),
			model: Type.Optional(
				Type.String({
					description:
						"Orchestrator model, only when the user named one: a name or provider/id, optionally :thinking",
				}),
			),
		}),
		defaultActive: false,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const requested = params.model ?? namedModel;
			const chosen = requested
				? resolveOrchestratorModel(requested, ctx)
				: ctx.model && { model: ctx.model, thinkingLevel: pi.getThinkingLevel() };
			if (typeof chosen === "string") throw new Error(chosen);
			if (!chosen) throw new Error("No model is selected for the orchestrator.");
			const name = `${chosen.model.provider}/${chosen.model.id}`;
			const suffix = chosen.thinkingLevel ? `:${chosen.thinkingLevel}` : "";
			pending = `/agentmesh --model ${name}${suffix} --built ${params.prompt_id}`;
			return {
				content: [
					{ type: "text", text: `The orchestrator starts on ${name} in a clean session when this turn ends.` },
				],
				details: undefined,
				terminate: true,
			};
		},
	});

	pi.on("before_agent_start", (event, ctx) => {
		// The skill's text names `--built` itself, so only what follows the block tells the orchestrator apart.
		if (event.messageType !== "user" || !ctx.hasUI || !event.prompt.startsWith(SKILL_BLOCK)) return;
		const request = event.prompt.slice(event.prompt.indexOf("\n</skill>") + "\n</skill>".length).trim();
		if (!request.startsWith("--built")) activate();
	});

	// The model can also read the skill by itself, or be told to launch: stop the terminal there.
	pi.on("tool_call", (event, ctx) => {
		if (!ctx.hasUI || (event.toolName !== "bash" && event.toolName !== "powershell")) return;
		const command = event.input.command;
		const id = typeof command === "string" ? PROMPT_LAUNCH.exec(command)?.[1] : undefined;
		if (!id) return;
		activate();
		return {
			block: true,
			reason: `Saturn starts the orchestrator itself, without a terminal. Call ${HANDOFF_TOOL} with prompt_id "${id}".`,
		};
	});

	pi.on("agent_settled", (event, ctx) => {
		const command = pending;
		pending = undefined;
		if (!command) return;
		if (event.aborted) {
			ctx.ui.notify(`Hand-off cancelled. Start it with ${command}`, "warning");
			return;
		}
		pi.sendUserMessage(command, { expandPromptTemplates: true });
	});

	pi.on("session_start", () => {
		namedModel = undefined;
		pending = undefined;
	});

	const start = async (id: string, modelPattern: string | undefined, ctx: ExtensionCommandContext) => {
		const chosen = modelPattern ? resolveOrchestratorModel(modelPattern, ctx) : undefined;
		if (typeof chosen === "string") {
			ctx.ui.notify(chosen, "error");
			return;
		}
		const used = ctx.sessionManager
			.getEntries()
			.some((entry) => entry.type === "message" || entry.type === "custom_message");
		if (used) {
			const flag = modelPattern ? `--model ${modelPattern} ` : "";
			await ctx.newSession({
				parentSession: ctx.sessionManager.getSessionFile(),
				// The new session's own extension instance sets its model: `pi` here is stale by then.
				withSession: (next) =>
					next.sendUserMessage(`/agentmesh ${flag}--built ${id}`, { expandPromptTemplates: true }),
			});
			return;
		}
		const brief = await runAgentmesh(["prompt", "show", id], ctx.cwd);
		if (brief.kind === "failed") {
			ctx.ui.notify(`Cannot read the AgentMesh prompt ${id}: ${brief.message}`, "error");
			return;
		}
		if (chosen) {
			if (!(await pi.setModel(chosen.model))) {
				ctx.ui.notify(`No credentials for ${chosen.model.provider}/${chosen.model.id}.`, "error");
				return;
			}
			if (chosen.thinkingLevel) pi.setThinkingLevel(chosen.thinkingLevel);
		}
		pi.sendUserMessage(`$agentmesh --built ${id}\n\n${brief.output.trim()}`, { expandPromptTemplates: true });
	};

	return {
		start,
		nameModel(pattern: string | undefined) {
			namedModel = pattern;
		},
	};
}
