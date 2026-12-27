// Built-in Saturn extension exposing Claude models through the user's installed Claude Code CLI.

import { contentText } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import type { AgentActivity, ExtensionAPI, ExtensionContext, TurnEndEvent } from "../../core/extensions/types.ts";
import { askPermission, askQuestions } from "./dialogs.ts";
import { findClaudeExecutable } from "./process.ts";
import { formatPermissionDenials, NOT_SIGNED_IN_ERROR } from "./protocol.ts";
import { CLAUDE_CODE_PROVIDER_ID, createClaudeCodeProviderHandle } from "./provider.ts";
import { createClaudeToolRenderers } from "./renderers.ts";
import { loadClaudeCodeSdkRunner } from "./sdk-runner.lazy.ts";
import type { ClaudeConversation, ClaudeSdkProbeResult, EndedClaudeTurn } from "./sdk-runner.ts";
import {
	type ClaudeCodeSessionLink,
	readNewPrompt,
	resolveClaudeSessionAction,
	SESSION_LINK_ENTRY_TYPE,
	WAKE_MESSAGE_TYPE,
} from "./session-link.ts";
import { CLAUDE_TOOL_RESULT_CHANNEL, type ClaudeToolResult } from "./tool-result.ts";

const AUTH_CACHE_TTL_MS = 30_000;
/** An agent that ended, kept so that a session opened again still shows it. */
const AGENT_ENTRY_TYPE = "claude-code-agent";

export default function claudeCodeExtension(pi: ExtensionAPI): void {
	let activeCtx: ExtensionContext | null = null;
	let conversation: ClaudeConversation | null = null;
	let probeAbort: AbortController | null = null;
	/** The agents of the session, also those of earlier Claude Code processes. */
	let agents = new Map<string, AgentActivity>();

	// Short-lived SDK probe cache so selecting models never spawns redundant probes.
	let cachedProbe: { result: ClaudeSdkProbeResult; checkedAt: number } | null = null;
	let inFlightProbe: Promise<ClaudeSdkProbeResult> | null = null;

	/** The turn that just ended, until `turn_end` records where it left the session. */
	let endedTurn: { timestamp: number; turn: EndedClaudeTurn } | null = null;

	const recordProbeResult = (result: ClaudeSdkProbeResult) => {
		if (result.kind === "signed_in" || result.kind === "signed_out") {
			cachedProbe = { result, checkedAt: Date.now() };
			providerHandle.updateSupportedModels(result.models);
		}
	};

	// Lazily loads the SDK only when the user actually selects a Claude Code model.
	const probeWhenSelected = async (signal?: AbortSignal): Promise<ClaudeSdkProbeResult> => {
		if (!findClaudeExecutable()) {
			cachedProbe = null;
			return { kind: "not_installed" };
		}
		if (cachedProbe && Date.now() - cachedProbe.checkedAt < AUTH_CACHE_TTL_MS) {
			return cachedProbe.result;
		}
		if (inFlightProbe) {
			const existing = await inFlightProbe;
			if (!(existing.kind === "unknown" && existing.reason === "aborted" && !signal?.aborted)) {
				return existing;
			}
		}
		const probe = loadClaudeCodeSdkRunner()
			.then(({ probeClaudeSdk }) => probeClaudeSdk({ cwd: activeCtx?.cwd, signal }))
			.then((result) => {
				if (inFlightProbe === probe) inFlightProbe = null;
				recordProbeResult(result);
				return result;
			});
		inFlightProbe = probe;
		return probe;
	};

	const openConversation = (ctx: ExtensionContext): ClaudeConversation => ({
		live: undefined,
		askedCalls: new Set(),
		// Print and JSON mode end with the turn.
		canStay: ctx.hasUI,
		resolveSessionAction: (transcript) =>
			resolveClaudeSessionAction({
				branch: ctx.sessionManager.getBranch(),
				allEntries: ctx.sessionManager.getEntries(),
				saturnSessionId: ctx.sessionManager.getSessionId(),
				cwd: ctx.cwd,
				transcript,
			}),
		readNewPrompt: () => readNewPrompt(ctx.sessionManager.getBranch()),
		onPermissionRequest: async (request, signal) => {
			if (ctx.hasUI) return askPermission(ctx.ui, request, signal);
			return {
				kind: "deny",
				message:
					"No interactive approval prompt is available in this mode. Adjust permissions in Claude Code (/permissions or ~/.claude/settings.json).",
			};
		},
		onQuestions: async (questions, signal) => (ctx.hasUI ? askQuestions(ctx.ui, questions, signal) : undefined),
		replaceToolResult: async (toolName, input, response) => {
			const result: ClaudeToolResult = { toolName, input, response };
			pi.events.emit(CLAUDE_TOOL_RESULT_CHANNEL, result);
			return result.replacement;
		},
		onNotice: (text) => ctx.ui.notify(text, "warning"),
		onSelfTurn: (reason) => {
			pi.sendMessage(
				{ customType: WAKE_MESSAGE_TYPE, content: reason, display: true },
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		},
		onAgents: (reported) => {
			for (const agent of reported) {
				if (agents.get(agent.id) === agent) continue;
				agents.set(agent.id, agent);
				if (agent.status !== "running") pi.appendEntry(AGENT_ENTRY_TYPE, agent);
			}
			ctx.ui.setAgents(CLAUDE_CODE_PROVIDER_ID, [...agents.values()]);
		},
		onTurnEnd: (message, turn) => {
			endedTurn = { timestamp: message.timestamp, turn };
			if (turn.status !== "aborted" && turn.status !== "error") return;
			// Recorded at once: a turn that stopped halfway must never be resumed.
			pi.appendEntry(SESSION_LINK_ENTRY_TYPE, {
				claudeSessionId: turn.claudeSessionId,
				...(turn.assistantMessageUuid ? { assistantMessageUuid: turn.assistantMessageUuid } : {}),
				saturnSessionId: ctx.sessionManager.getSessionId(),
				cwd: ctx.cwd,
				status: turn.status,
				modelId: turn.modelId,
			} satisfies ClaudeCodeSessionLink);
		},
	});

	const closeConversation = async () => {
		const live = conversation?.live;
		conversation = null;
		await live?.close();
	};

	const providerHandle = createClaudeCodeProviderHandle({
		onModelsChanged: () => {
			pi.registerProvider(providerHandle.provider);
		},
		getContext: (options) => {
			// Summaries and the like are requests of their own, without the session's id or without its cache.
			const isTurn =
				activeCtx !== null &&
				options?.cacheRetention !== "none" &&
				options?.sessionId === activeCtx.sessionManager.getSessionId();
			if (isTurn && activeCtx) conversation ??= openConversation(activeCtx);
			return {
				cwd: activeCtx?.cwd,
				...(isTurn && conversation && { conversation }),
				onProbeResult: recordProbeResult,
				invalidateAuthStatus: () => {
					cachedProbe = null;
				},
			};
		},
	});

	pi.registerProvider(providerHandle.provider);

	pi.registerProviderTools((toolCall) => {
		const live = conversation?.live;
		return live?.toolCalls.find(toolCall.id, toolCall.name, () => live.interrupt());
	});

	const renderers = createClaudeToolRenderers();
	pi.registerToolRenderer((toolName, next) => next() ?? renderers[toolName]);

	pi.registerMessageRenderer(WAKE_MESSAGE_TYPE, (message, { outputPad }, theme) => {
		return new Text(theme.fg("muted", `\u00b7 ${String(message.content)}`), outputPad, 0);
	});

	// Never load @anthropic-ai/claude-agent-sdk at startup: wait until the user picks or runs a Claude model.
	pi.on("session_start", async (_event, ctx) => {
		await closeConversation();
		activeCtx = ctx;
		agents = readEndedAgents(ctx);
		if (agents.size > 0) ctx.ui.setAgents(CLAUDE_CODE_PROVIDER_ID, [...agents.values()]);
	});

	pi.on("model_select", async (event, ctx) => {
		activeCtx = ctx;
		if (event.model.provider !== CLAUDE_CODE_PROVIDER_ID) {
			// The next step goes to another model, so nobody would follow what Claude still does.
			await closeConversation();
			return;
		}
		if (event.source !== "set" && event.source !== "cycle") return;
		probeAbort?.abort();
		probeAbort = new AbortController();
		const status = await probeWhenSelected(probeAbort.signal);
		if (status.kind === "signed_out") {
			ctx.ui.notify(NOT_SIGNED_IN_ERROR, "warning");
		}
	});

	pi.on("turn_end", (event, ctx) => {
		if (event.message.role !== "assistant" || event.message.provider !== CLAUDE_CODE_PROVIDER_ID) return;
		if (endedTurn?.timestamp !== event.message.timestamp) return;
		const { turn } = endedTurn;
		endedTurn = null;

		if (turn.automaticDenials.length > 0) {
			ctx.ui.notify(formatPermissionDenials(turn.automaticDenials), "warning");
		}
		if (turn.status === "blocked") returnPromptToEditor(ctx);
		// A refused prompt left the Claude Code session as it was, so the next one goes on from there.
		const isResumable =
			turn.status === "completed" || (turn.status === "blocked" && turn.assistantMessageUuid !== undefined);
		if (!isResumable) return;
		const link: ClaudeCodeSessionLink = {
			claudeSessionId: turn.claudeSessionId,
			...(turn.assistantMessageUuid ? { assistantMessageUuid: turn.assistantMessageUuid } : {}),
			saturnSessionId: ctx.sessionManager.getSessionId(),
			cwd: ctx.cwd,
			assistantEntryId: event.messageEntryId,
			status: "completed",
			modelId: turn.modelId,
		};
		const entry: TurnEndEvent["entries"][number] = {
			type: "custom",
			customType: SESSION_LINK_ENTRY_TYPE,
			data: link,
		};
		return { entries: [...event.entries, entry] };
	});

	pi.on("session_shutdown", async () => {
		probeAbort?.abort();
		probeAbort = null;
		await closeConversation();
		activeCtx = null;
	});
}

function readEndedAgents(ctx: ExtensionContext): Map<string, AgentActivity> {
	const agents = new Map<string, AgentActivity>();
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== AGENT_ENTRY_TYPE) continue;
		const agent = entry.data as AgentActivity;
		agents.set(agent.id, agent);
	}
	return agents;
}

/** Puts a prompt that was not sent back where the user can send it again, unless they are writing another. */
function returnPromptToEditor(ctx: ExtensionContext): void {
	if (ctx.mode !== "tui" || ctx.ui.getEditorText() !== "") return;
	const last = ctx.sessionManager
		.getBranch()
		.findLast((entry) => entry.type === "message" && entry.message.role === "user");
	if (last?.type === "message" && last.message.role === "user") {
		ctx.ui.setEditorText(contentText(last.message.content, ""));
	}
}
