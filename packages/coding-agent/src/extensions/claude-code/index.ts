// Built-in Saturn extension exposing Claude models through the user's installed Claude Code CLI.

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type Component, Text, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext, TurnEndEvent } from "../../core/extensions/types.ts";
import { findClaudeExecutable } from "./process.ts";
import {
	formatPermissionDenials,
	formatPermissionPrompt,
	formatToolActivityLine,
	formatToolActivitySummary,
	NOT_SIGNED_IN_ERROR,
	type PermissionDecision,
	type PermissionRequest,
	type ToolActivity,
} from "./protocol.ts";
import { CLAUDE_CODE_PROVIDER_ID, createClaudeCodeProviderHandle } from "./provider.ts";
import { loadClaudeCodeSdkRunner } from "./sdk-runner.lazy.ts";
import type { ClaudeSdkProbeResult, CompletedClaudeTurn } from "./sdk-runner.ts";
import {
	type ClaudeCodeSessionLink,
	resolveClaudeSessionAction,
	SESSION_LINK_ENTRY_TYPE,
	TOOLS_MESSAGE_TYPE,
} from "./session-link.ts";
import { CLAUDE_TOOL_RESULT_CHANNEL, type ClaudeToolResult } from "./tool-result.ts";

const TOOLS_WIDGET_KEY = "claude-code-tools";
const AUTH_CACHE_TTL_MS = 30_000;

interface ToolSummaryDetails {
	activities: ToolActivity[];
}

function formatActivityRow(
	activity: ToolActivity,
	theme: { fg: (color: "muted" | "dim" | "success" | "error" | "accent", text: string) => string },
): string {
	const badge =
		activity.status === "running"
			? theme.fg("accent", "...")
			: activity.status === "ok"
				? theme.fg("success", "ok ")
				: theme.fg("error", "err");
	const target = activity.target ? ` ${theme.fg("muted", activity.target)}` : "";
	return `  ${badge} ${activity.name}${target}`;
}

export default function claudeCodeExtension(pi: ExtensionAPI): void {
	let activeCtx: ExtensionContext | null = null;
	let widgetTui: TUI | null = null;
	let widgetShown = false;
	let liveActivities: readonly ToolActivity[] = [];
	let probeAbort: AbortController | null = null;

	// Short-lived SDK probe cache so selecting models never spawns redundant probes.
	let cachedProbe: { result: ClaudeSdkProbeResult; checkedAt: number } | null = null;
	let inFlightProbe: Promise<ClaudeSdkProbeResult> | null = null;

	// Associates each finished Claude Code AssistantMessage with its session link & tool summary for `turn_end`.
	const completedTurns = new WeakMap<AssistantMessage, CompletedClaudeTurn>();
	let latestCompletedTurn: { timestamp: number; meta: CompletedClaudeTurn } | null = null;

	const invalidateAuthCache = () => {
		cachedProbe = null;
	};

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

	const clearLiveWidget = () => {
		liveActivities = [];
		if (activeCtx?.hasUI) {
			activeCtx.ui.setWorkingMessage(undefined);
			if (widgetShown) {
				widgetShown = false;
				widgetTui = null;
				activeCtx.ui.setWidget(TOOLS_WIDGET_KEY, undefined);
			}
		} else {
			widgetShown = false;
			widgetTui = null;
		}
	};

	const updateLiveTools = (activities: readonly ToolActivity[]) => {
		liveActivities = activities;
		if (!activeCtx?.hasUI) return;
		if (activities.length === 0) {
			clearLiveWidget();
			return;
		}

		const running = [...activities].reverse().find((entry) => entry.status === "running");
		if (running) {
			const label = running.target ? `${running.name}: ${running.target}` : running.name;
			activeCtx.ui.setWorkingMessage(`Claude Code: ${label}`);
		} else {
			activeCtx.ui.setWorkingMessage(undefined);
		}

		if (activeCtx.mode === "rpc") {
			activeCtx.ui.setWidget(
				TOOLS_WIDGET_KEY,
				activities.map((activity) => formatToolActivityLine(activity)),
				{ placement: "aboveEditor" },
			);
			widgetShown = true;
			return;
		}

		if (!widgetShown) {
			widgetShown = true;
			activeCtx.ui.setWidget(
				TOOLS_WIDGET_KEY,
				(tui, theme): Component => {
					widgetTui = tui;
					return {
						render(width: number): string[] {
							if (liveActivities.length === 0) return [];
							const header = truncateToWidth(theme.fg("dim", "Claude Code tools"), width);
							return [
								header,
								...liveActivities.map((activity) => truncateToWidth(formatActivityRow(activity, theme), width)),
							];
						},
						invalidate(): void {},
					};
				},
				{ placement: "aboveEditor" },
			);
		} else {
			widgetTui?.requestRender();
		}
	};

	const askPermission = async (request: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision> => {
		if (!activeCtx?.hasUI) {
			return {
				kind: "deny",
				message:
					"No interactive approval prompt is available in this mode. Adjust permissions in Claude Code (/permissions or ~/.claude/settings.json).",
			};
		}
		const title = formatPermissionPrompt(request);
		const choice = await activeCtx.ui.select(title, ["Allow", "Deny"], {
			signal,
			blockedKind: "permission",
		});
		if (choice === "Allow") {
			return { kind: "allow", updatedInput: request.input };
		}
		return { kind: "deny", message: "Denied by user in Saturn." };
	};

	const providerHandle = createClaudeCodeProviderHandle({
		isMainSessionRequest: (options) => {
			if (!activeCtx) return false;
			if (options?.cacheRetention === "none") return false;
			return options?.sessionId === activeCtx.sessionManager.getSessionId();
		},
		onModelsChanged: () => {
			pi.registerProvider(providerHandle.provider);
		},
		getCallbacks: () => ({
			cwd: activeCtx?.cwd,
			onProbeResult: recordProbeResult,
			invalidateAuthStatus: invalidateAuthCache,
			resolveSessionAction: (transcript) => {
				if (!activeCtx) {
					return resolveClaudeSessionAction({
						branch: [],
						allEntries: [],
						saturnSessionId: "",
						cwd: process.cwd(),
						transcript,
					});
				}
				return resolveClaudeSessionAction({
					branch: activeCtx.sessionManager.getBranch(),
					allEntries: activeCtx.sessionManager.getEntries(),
					saturnSessionId: activeCtx.sessionManager.getSessionId(),
					cwd: activeCtx.cwd,
					transcript,
				});
			},
			onToolActivity: updateLiveTools,
			onPermissionRequest: askPermission,
			replaceToolResult: async (toolName, input, response) => {
				const result: ClaudeToolResult = { toolName, input, response };
				pi.events.emit(CLAUDE_TOOL_RESULT_CHANNEL, result);
				return result.replacement;
			},
			onTurnComplete: (message, info) => {
				clearLiveWidget();
				if (!info.isMainSessionTurn) return;
				completedTurns.set(message, info);
				latestCompletedTurn = { timestamp: message.timestamp, meta: info };
				if (info.status !== "completed" && activeCtx) {
					// Persist non-completed touch immediately so an aborted or errored turn never gets resumed later.
					const link: ClaudeCodeSessionLink = {
						claudeSessionId: info.claudeSessionId,
						...(info.assistantMessageUuid ? { assistantMessageUuid: info.assistantMessageUuid } : {}),
						saturnSessionId: activeCtx.sessionManager.getSessionId(),
						cwd: activeCtx.cwd,
						status: info.status,
						modelId: info.modelId,
					};
					pi.appendEntry(SESSION_LINK_ENTRY_TYPE, link);
				}
			},
		}),
	});

	pi.registerProvider(providerHandle.provider);

	pi.registerMessageRenderer<ToolSummaryDetails>(TOOLS_MESSAGE_TYPE, (message, { outputPad }, theme) => {
		const activities = message.details?.activities;
		if (activities && activities.length > 0) {
			const header = theme.fg("dim", "Claude Code tools");
			const lines = [header, ...activities.map((activity) => formatActivityRow(activity, theme))];
			return new Text(lines.join("\n"), outputPad, 0);
		}
		const body =
			typeof message.content === "string"
				? message.content
				: message.content
						.filter((part) => part.type === "text")
						.map((part) => part.text)
						.join("\n");
		return new Text(theme.fg("muted", body), outputPad, 0);
	});

	// Never load @anthropic-ai/claude-agent-sdk at startup: wait until the user picks or runs a Claude model.
	pi.on("session_start", (_event, ctx) => {
		activeCtx = ctx;
		clearLiveWidget();
	});

	pi.on("model_select", async (event, ctx) => {
		activeCtx = ctx;
		if (event.model.provider !== CLAUDE_CODE_PROVIDER_ID) return;
		if (event.source !== "set" && event.source !== "cycle") return;
		probeAbort?.abort();
		probeAbort = new AbortController();
		const status = await probeWhenSelected(probeAbort.signal);
		if (status.kind === "signed_out") {
			ctx.ui.notify(NOT_SIGNED_IN_ERROR, "warning");
		}
	});

	pi.on("turn_end", (event, ctx) => {
		activeCtx = ctx;
		clearLiveWidget();
		if (event.message.role !== "assistant") return;
		let meta = completedTurns.get(event.message);
		if (
			!meta &&
			latestCompletedTurn &&
			event.message.provider === CLAUDE_CODE_PROVIDER_ID &&
			event.message.timestamp === latestCompletedTurn.timestamp
		) {
			meta = latestCompletedTurn.meta;
		}
		if (!meta || !meta.isMainSessionTurn) return;
		completedTurns.delete(event.message);
		if (latestCompletedTurn?.meta === meta) latestCompletedTurn = null;

		if (meta.automaticDenials.length > 0) {
			ctx.ui.notify(formatPermissionDenials(meta.automaticDenials), "warning");
		}

		if (meta.status !== "completed") return;

		const nextEntries: TurnEndEvent["entries"][number][] = [...event.entries];
		if (meta.activities.length > 0 && ctx.mode !== "print") {
			nextEntries.push({
				type: "custom_message",
				customType: TOOLS_MESSAGE_TYPE,
				content: formatToolActivitySummary(meta.activities),
				display: true,
				details: { activities: meta.activities } satisfies ToolSummaryDetails,
			});
		}

		const link: ClaudeCodeSessionLink = {
			claudeSessionId: meta.claudeSessionId,
			...(meta.assistantMessageUuid ? { assistantMessageUuid: meta.assistantMessageUuid } : {}),
			saturnSessionId: ctx.sessionManager.getSessionId(),
			cwd: ctx.cwd,
			assistantEntryId: event.messageEntryId,
			status: "completed",
			modelId: meta.modelId,
		};
		nextEntries.push({
			type: "custom",
			customType: SESSION_LINK_ENTRY_TYPE,
			data: link,
		});

		return { entries: nextEntries };
	});

	pi.on("agent_settled", () => {
		clearLiveWidget();
	});

	pi.on("session_shutdown", () => {
		probeAbort?.abort();
		probeAbort = null;
		clearLiveWidget();
		activeCtx = null;
	});
}
