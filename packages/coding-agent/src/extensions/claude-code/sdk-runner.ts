// Runs Claude Code turns and capability probes through the official @anthropic-ai/claude-agent-sdk.

import { randomUUID } from "node:crypto";
import {
	type CanUseTool,
	type EffortLevel,
	type HookCallback,
	type ModelInfo,
	type Options,
	type PermissionResult,
	type Query,
	query,
	type SDKAssistantMessage,
	type SDKMessage,
	type SDKPartialAssistantMessage,
	type SDKUserMessage,
	type SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	getCurrentSystemPrompt,
	type ImageContent,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type ThinkingContent,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createClaudeProcessSpawner, findClaudeExecutable } from "./process.ts";
import {
	buildPlanUsage,
	describeToolTarget,
	extractRateLimitResetMs,
	formatClaudeError,
	isClaudeAccountSignedIn,
	isSessionNotFoundError,
	NOT_INSTALLED_ERROR,
	NOT_SIGNED_IN_ERROR,
	type PermissionDecision,
	type PermissionDenial,
	type PermissionRequest,
	type RawUsage,
	type ToolActivity,
} from "./protocol.ts";
import type { ClaudeSessionAction } from "./session-link.ts";
import { formatHandoffPrompt, splitTranscriptForClaude } from "./session-link.ts";

export type ClaudeQueryFn = typeof query;

export type ClaudeSdkProbeResult =
	| { kind: "signed_in"; models: readonly ModelInfo[] }
	| { kind: "signed_out"; models: readonly ModelInfo[] }
	| { kind: "not_installed" }
	| { kind: "unknown"; reason: string };

export interface CompletedClaudeTurn {
	status: "completed" | "aborted" | "error";
	claudeSessionId: string;
	assistantMessageUuid?: string;
	modelId: string;
	activities: ToolActivity[];
	automaticDenials: PermissionDenial[];
	isMainSessionTurn: boolean;
}

export interface ClaudeTurnCallbacks {
	cwd?: string;
	/** Optional SDK query override for unit tests. */
	queryFn?: ClaudeQueryFn;
	/** Resolves whether this turn resumes a Claude Code session or starts a fresh one. */
	resolveSessionAction?: (transcript: TranscriptContext) => ClaudeSessionAction;
	/** Reports account sign-in and supported models discovered via SDK initialization. */
	onProbeResult?: (result: ClaudeSdkProbeResult) => void;
	/** Clears cached sign-in status after an authentication error. */
	invalidateAuthStatus?: () => void;
	/** Called live whenever Claude Code starts or finishes a tool call. */
	onToolActivity?: (activities: readonly ToolActivity[]) => void;
	/** Called when Claude Code asks the host to approve a tool call. */
	onPermissionRequest?: (request: PermissionRequest, signal: AbortSignal) => Promise<PermissionDecision>;
	/** Called with each successful result of a tool that prints text. Resolves to a replacement, or undefined. */
	replaceToolResult?: (toolName: string, input: unknown, response: unknown) => Promise<unknown>;
	/** Called once the turn ends so the extension can record session links and tool summaries. */
	onTurnComplete?: (message: AssistantMessage, info: CompletedClaudeTurn) => void;
}

const SETTING_SOURCES: SettingSource[] = ["user", "project", "local"];
const EFFORT_LEVELS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
/** Claude Code's tools whose results are text of any length. Files it reads stay exact, for its edits. */
const TEXT_TOOLS = "Bash|PowerShell|Grep|mcp__.*";
const PROBE_TIMEOUT_MS = 15_000;
const INTERRUPT_GRACE_MS = 1_500;
const STDERR_LIMIT = 8_192;

function mapEffortLevel(reasoning: SimpleStreamOptions["reasoning"]): EffortLevel | undefined {
	if (!reasoning) return undefined;
	if (reasoning === "minimal") return "low";
	return EFFORT_LEVELS.has(reasoning as EffortLevel) ? (reasoning as EffortLevel) : undefined;
}

function createInitialAssistantMessage(model: Model<"claude-code">): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

function mergeEnv(overrides: Record<string, string> | undefined): Record<string, string | undefined> {
	if (!overrides) return { ...process.env };
	return { ...process.env, ...overrides };
}

function waitForAbort(signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise((resolve) => {
		signal.addEventListener("abort", () => resolve(), { once: true });
	});
}

function buildSdkUserMessage(text: string, images: readonly ImageContent[], sessionId: string): SDKUserMessage {
	if (images.length === 0) {
		return {
			type: "user",
			message: { role: "user", content: text },
			parent_tool_use_id: null,
			session_id: sessionId,
		};
	}

	const blocks: Array<
		| { type: "text"; text: string }
		| {
				type: "image";
				source: {
					type: "base64";
					media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
					data: string;
				};
		  }
	> = images.map((image) => ({
		type: "image",
		source: {
			type: "base64",
			media_type: normalizeMediaType(image.mimeType),
			data: image.data,
		},
	}));
	if (text) blocks.push({ type: "text", text });

	return {
		type: "user",
		message: { role: "user", content: blocks },
		parent_tool_use_id: null,
		session_id: sessionId,
	};
}

function normalizeMediaType(mimeType: string): "image/jpeg" | "image/png" | "image/gif" | "image/webp" {
	switch (mimeType) {
		case "image/jpeg":
		case "image/png":
		case "image/gif":
		case "image/webp":
			return mimeType;
		default:
			return "image/png";
	}
}

/**
 * Probes sign-in status (`accountInfo`) and available models (`supportedModels`) through the SDK
 * using a never-yielding prompt so no Anthropic API turn is ever sent.
 */
export async function probeClaudeSdk(
	options: {
		cwd?: string;
		env?: NodeJS.ProcessEnv;
		signal?: AbortSignal;
		timeoutMs?: number;
		queryFn?: ClaudeQueryFn;
	} = {},
): Promise<ClaudeSdkProbeResult> {
	const env = options.env ?? process.env;
	const executablePath = findClaudeExecutable(env);
	if (!executablePath) return { kind: "not_installed" };
	if (options.signal?.aborted) return { kind: "unknown", reason: "aborted" };

	const probeAbort = new AbortController();
	const onExternalAbort = () => probeAbort.abort();
	options.signal?.addEventListener("abort", onExternalAbort, { once: true });

	const timeout = setTimeout(() => probeAbort.abort(), options.timeoutMs ?? PROBE_TIMEOUT_MS);
	timeout.unref();

	let activeQuery: Query | undefined;
	const spawner = options.queryFn ? undefined : createClaudeProcessSpawner();
	try {
		const runQuery = options.queryFn ?? query;
		const probeOptions: Options = {
			pathToClaudeCodeExecutable: executablePath,
			abortController: probeAbort,
			persistSession: false,
			settingSources: [...SETTING_SOURCES],
			tools: [],
			allowedTools: [],
			mcpServers: {},
			strictMcpConfig: true,
			settings: { disableAllHooks: true },
			env: {
				...env,
				ENABLE_CLAUDEAI_MCP_SERVERS: "false",
				CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
				CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
			},
			...(options.cwd ? { cwd: options.cwd } : {}),
			...(spawner ? { spawnClaudeCodeProcess: spawner.spawn } : {}),
		};

		// Never yields a user message, so initialization IPC completes locally without making an API request.
		const neverPrompt: AsyncIterable<SDKUserMessage> = {
			[Symbol.asyncIterator]: () => ({
				next: async () => {
					await waitForAbort(probeAbort.signal);
					return { value: undefined, done: true as const };
				},
			}),
		};

		activeQuery = runQuery({ prompt: neverPrompt, options: probeOptions });
		const [account, models] = await Promise.all([activeQuery.accountInfo(), activeQuery.supportedModels()]);
		const reportedModels = Array.isArray(models) ? models : [];
		return isClaudeAccountSignedIn(account)
			? { kind: "signed_in", models: reportedModels }
			: { kind: "signed_out", models: reportedModels };
	} catch (error) {
		if (options.signal?.aborted) return { kind: "unknown", reason: "aborted" };
		const reason = error instanceof Error ? error.message : String(error);
		return { kind: "unknown", reason };
	} finally {
		clearTimeout(timeout);
		options.signal?.removeEventListener("abort", onExternalAbort);
		if (!probeAbort.signal.aborted) probeAbort.abort();
		activeQuery?.close();
		await spawner?.waitForExit(800);
	}
}

type ActiveStreamBlock =
	| { kind: "text"; contentIndex: number }
	| { kind: "thinking"; contentIndex: number }
	| { kind: "tool_use"; id: string; name: string; partialJson: string };

type AttemptOutcome = { kind: "finished" } | { kind: "retry_fresh" };

/** Drives one Claude Code turn through `@anthropic-ai/claude-agent-sdk` and writes events into `stream`. */
export async function runClaudeSdkTurnIntoStream(
	stream: AssistantMessageEventStream,
	model: Model<"claude-code">,
	transcript: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	callbacks: ClaudeTurnCallbacks,
	isMainSessionTurn: boolean,
): Promise<void> {
	const output = createInitialAssistantMessage(model);
	const env = mergeEnv(options?.env);
	const signal = options?.signal;

	const failEarly = (errorMessage: string, stopReason: "error" | "aborted" = "error") => {
		output.stopReason = stopReason;
		output.errorMessage = errorMessage;
		stream.push({ type: "error", reason: stopReason, error: output });
		stream.end();
	};

	try {
		if (signal?.aborted) {
			failEarly("Request was aborted", "aborted");
			return;
		}

		const executablePath = findClaudeExecutable(env);
		if (!executablePath) {
			failEarly(NOT_INSTALLED_ERROR);
			return;
		}

		const effort = mapEffortLevel(options?.reasoning);
		const standalone = !isMainSessionTurn;
		let sessionAction: ClaudeSessionAction;

		if (standalone) {
			const split = splitTranscriptForClaude(transcript);
			const systemInstructions = getCurrentSystemPrompt(transcript.messages)?.trim();
			const basePrompt = formatHandoffPrompt(split.priorMessages, split.currentText);
			const promptText = systemInstructions ? `${systemInstructions}\n\n${basePrompt}` : basePrompt;
			sessionAction = {
				kind: "new",
				claudeSessionId: randomUUID(),
				promptText,
				images: split.currentImages,
				hasPriorContext: split.priorMessages.length > 0,
			};
		} else if (callbacks.resolveSessionAction) {
			sessionAction = callbacks.resolveSessionAction(transcript);
		} else {
			const split = splitTranscriptForClaude(transcript);
			sessionAction = {
				kind: "new",
				claudeSessionId: randomUUID(),
				promptText: formatHandoffPrompt(split.priorMessages, split.currentText),
				images: split.currentImages,
				hasPriorContext: split.priorMessages.length > 0,
			};
		}

		const attempt = await runClaudeSdkAttempt({
			model,
			output,
			stream,
			executablePath,
			env,
			cwd: callbacks.cwd,
			effort,
			standalone,
			action: sessionAction,
			allowResumeFallback: sessionAction.kind === "resume",
			options,
			callbacks,
			isMainSessionTurn,
		});

		if (attempt.kind === "retry_fresh" && sessionAction.kind === "resume") {
			const freshAction: ClaudeSessionAction = {
				kind: "new",
				claudeSessionId: randomUUID(),
				promptText: sessionAction.fallbackPromptText,
				images: sessionAction.images,
				hasPriorContext: true,
			};
			await runClaudeSdkAttempt({
				model,
				output,
				stream,
				executablePath,
				env,
				cwd: callbacks.cwd,
				effort,
				standalone: false,
				action: freshAction,
				allowResumeFallback: false,
				options,
				callbacks,
				isMainSessionTurn,
			});
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		failEarly(formatClaudeError({ rawMessage: message, modelId: model.id }));
	}
}

function createToolResultHook(replace: NonNullable<ClaudeTurnCallbacks["replaceToolResult"]>): Options["hooks"] {
	const hook: HookCallback = async (input) => {
		if (input.hook_event_name !== "PostToolUse") return {};
		// A failed replacement keeps the original result.
		const output = await replace(input.tool_name, input.tool_input, input.tool_response).catch(() => undefined);
		if (output === undefined) return {};
		return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: output } };
	};
	return { PostToolUse: [{ matcher: TEXT_TOOLS, hooks: [hook] }] };
}

async function runClaudeSdkAttempt(params: {
	model: Model<"claude-code">;
	output: AssistantMessage;
	stream: AssistantMessageEventStream;
	executablePath: string;
	env: Record<string, string | undefined>;
	cwd?: string;
	effort?: EffortLevel;
	standalone: boolean;
	action: ClaudeSessionAction;
	allowResumeFallback: boolean;
	options?: SimpleStreamOptions;
	callbacks: ClaudeTurnCallbacks;
	isMainSessionTurn: boolean;
}): Promise<AttemptOutcome> {
	const { model, output, stream, executablePath, env, cwd, effort, standalone, action, options, callbacks } = params;
	const signal = options?.signal;
	const promptText = action.kind === "resume" ? action.userText : action.promptText;
	let userMessage = buildSdkUserMessage(promptText, action.images, action.claudeSessionId);

	if (options?.onPayload) {
		const payload = {
			model: model.id,
			effort,
			standalone,
			resume: action.kind === "resume" ? action.claudeSessionId : undefined,
			resumeSessionAt: action.kind === "resume" ? action.resumeSessionAt : undefined,
			sessionId: action.kind === "new" ? action.claudeSessionId : undefined,
			input: userMessage,
		};
		const replacement = await options.onPayload(payload, model);
		if (
			typeof replacement === "object" &&
			replacement !== null &&
			"input" in replacement &&
			typeof (replacement as { input?: unknown }).input === "object" &&
			(replacement as { input?: unknown }).input !== null
		) {
			userMessage = (replacement as { input: SDKUserMessage }).input;
		}
	}

	const sdkAbort = new AbortController();
	const activeBlocks = new Map<number, ActiveStreamBlock>();
	const toolActivities: ToolActivity[] = [];
	const toolIndexById = new Map<string, number>();
	const userDeniedTools = new Set<string>();
	let stderrText = "";
	let started = false;
	let settled = false;
	let abortedByUser = false;
	let streamedStepHasBlocks = false;
	let hasVisibleContent = false;
	let observedSessionId = action.claudeSessionId;
	let lastAssistantMessageUuid: string | undefined;
	let lastStopReason: string | undefined;
	let lastAssistantUsage: RawUsage | undefined;
	let lastAssistantError: string | undefined;
	let resetsAtMs: number | undefined;
	let interruptTimer: ReturnType<typeof setTimeout> | undefined;

	const appendStderr = (chunk: string) => {
		if (stderrText.length < STDERR_LIMIT) stderrText += chunk;
	};

	const ensureStarted = () => {
		if (started) return;
		started = true;
		stream.push({ type: "start", partial: output });
	};

	const notifyTools = () => {
		if (!standalone) callbacks.onToolActivity?.([...toolActivities]);
	};

	const upsertTool = (id: string, name: string, target: string, status?: ToolActivity["status"]) => {
		const existingIndex = toolIndexById.get(id);
		if (existingIndex === undefined) {
			toolIndexById.set(id, toolActivities.length);
			toolActivities.push({ id, name, target, status: status ?? "running" });
		} else {
			const current = toolActivities[existingIndex]!;
			toolActivities[existingIndex] = {
				id,
				name: name || current.name,
				target: target || current.target,
				status: status ?? current.status,
			};
		}
		notifyTools();
	};

	const closeActiveBlock = (index: number) => {
		const block = activeBlocks.get(index);
		if (!block) return;
		activeBlocks.delete(index);
		if (block.kind === "text") {
			const content = output.content[block.contentIndex] as TextContent;
			stream.push({ type: "text_end", contentIndex: block.contentIndex, content: content.text, partial: output });
		} else if (block.kind === "thinking") {
			const content = output.content[block.contentIndex] as ThinkingContent;
			stream.push({
				type: "thinking_end",
				contentIndex: block.contentIndex,
				content: content.thinking,
				partial: output,
			});
		} else if (block.kind === "tool_use" && block.partialJson.trim()) {
			try {
				const parsed = JSON.parse(block.partialJson) as Record<string, unknown>;
				upsertTool(block.id, block.name, describeToolTarget(block.name, parsed));
			} catch {
				// Complete assistant message supplies parsed input when partial JSON is incomplete.
			}
		}
	};

	const closeAllActiveBlocks = () => {
		for (const index of [...activeBlocks.keys()]) closeActiveBlock(index);
	};

	const appendTextBlock = (text: string) => {
		if (!text) return;
		ensureStarted();
		const contentIndex = output.content.length;
		output.content.push({ type: "text", text: "" });
		stream.push({ type: "text_start", contentIndex, partial: output });
		(output.content[contentIndex] as TextContent).text = text;
		stream.push({ type: "text_delta", contentIndex, delta: text, partial: output });
		stream.push({ type: "text_end", contentIndex, content: text, partial: output });
		hasVisibleContent = true;
	};

	const appendThinkingBlock = (thinking: string) => {
		if (!thinking) return;
		ensureStarted();
		const contentIndex = output.content.length;
		output.content.push({ type: "thinking", thinking: "" });
		stream.push({ type: "thinking_start", contentIndex, partial: output });
		(output.content[contentIndex] as ThinkingContent).thinking = thinking;
		stream.push({ type: "thinking_delta", contentIndex, delta: thinking, partial: output });
		stream.push({ type: "thinking_end", contentIndex, content: thinking, partial: output });
		hasVisibleContent = true;
	};

	const finishTurn = (outcome: {
		kind: "done" | "error" | "aborted";
		errorMessage?: string;
		automaticDenials?: PermissionDenial[];
	}) => {
		if (settled) return;
		settled = true;
		if (interruptTimer) clearTimeout(interruptTimer);
		closeAllActiveBlocks();

		const automaticDenials = outcome.automaticDenials ?? [];
		if (outcome.kind === "done") {
			const reason = lastStopReason === "max_tokens" ? "length" : "stop";
			output.stopReason = reason;
			callbacks.onTurnComplete?.(output, {
				status: "completed",
				claudeSessionId: observedSessionId,
				assistantMessageUuid: lastAssistantMessageUuid,
				modelId: model.id,
				activities: [...toolActivities],
				automaticDenials,
				isMainSessionTurn: params.isMainSessionTurn,
			});
			ensureStarted();
			stream.push({ type: "done", reason, message: output });
			stream.end();
		} else {
			const reason = outcome.kind === "aborted" ? "aborted" : "error";
			output.stopReason = reason;
			output.errorMessage = outcome.errorMessage ?? (reason === "aborted" ? "Request was aborted" : undefined);
			callbacks.onTurnComplete?.(output, {
				status: reason === "aborted" ? "aborted" : "error",
				claudeSessionId: observedSessionId,
				assistantMessageUuid: lastAssistantMessageUuid,
				modelId: model.id,
				activities: [...toolActivities],
				automaticDenials,
				isMainSessionTurn: params.isMainSessionTurn,
			});
			stream.push({ type: "error", reason, error: output });
			stream.end();
		}
	};

	const canUseTool: CanUseTool | undefined = standalone
		? undefined
		: async (toolName, input, toolOptions): Promise<PermissionResult> => {
				const request: PermissionRequest = {
					toolName,
					input,
					decisionReason: toolOptions.decisionReason,
					blockedPath: toolOptions.blockedPath,
				};
				let decision: PermissionDecision;
				if (callbacks.onPermissionRequest) {
					try {
						decision = await callbacks.onPermissionRequest(request, toolOptions.signal);
					} catch {
						decision = { kind: "deny", message: "Permission prompt cancelled." };
					}
				} else {
					decision = {
						kind: "deny",
						message:
							"No interactive approval prompt is available in this mode. Adjust permissions in Claude Code (/permissions or ~/.claude/settings.json).",
					};
				}
				if (decision.kind === "allow") {
					return {
						behavior: "allow",
						updatedInput: decision.updatedInput,
						toolUseID: toolOptions.toolUseID,
					};
				}
				userDeniedTools.add(`${toolName}:${describeToolTarget(toolName, input)}`);
				return {
					behavior: "deny",
					message: decision.message,
					toolUseID: toolOptions.toolUseID,
				};
			};

	const spawner = callbacks.queryFn ? undefined : createClaudeProcessSpawner(appendStderr);

	const sdkOptions: Options = standalone
		? {
				pathToClaudeCodeExecutable: executablePath,
				abortController: sdkAbort,
				model: model.id,
				...(effort ? { effort } : {}),
				...(cwd ? { cwd } : {}),
				env,
				includePartialMessages: true,
				settingSources: [...SETTING_SOURCES],
				tools: [],
				persistSession: false,
				permissionPrompts: "none",
				...(spawner ? { spawnClaudeCodeProcess: spawner.spawn } : { stderr: appendStderr }),
			}
		: {
				pathToClaudeCodeExecutable: executablePath,
				abortController: sdkAbort,
				model: model.id,
				...(effort ? { effort } : {}),
				...(cwd ? { cwd } : {}),
				env,
				includePartialMessages: true,
				systemPrompt: { type: "preset", preset: "claude_code" },
				tools: { type: "preset", preset: "claude_code" },
				settingSources: [...SETTING_SOURCES],
				canUseTool,
				...(callbacks.replaceToolResult ? { hooks: createToolResultHook(callbacks.replaceToolResult) } : {}),
				...(action.kind === "resume"
					? {
							resume: action.claudeSessionId,
							...(action.resumeSessionAt ? { resumeSessionAt: action.resumeSessionAt } : {}),
						}
					: { sessionId: action.claudeSessionId }),
				...(spawner ? { spawnClaudeCodeProcess: spawner.spawn } : { stderr: appendStderr }),
			};

	// Gate prompt delivery on SDK initialize (`accountInfo` + `supportedModels`) so a signed-out
	// user gets an immediate plain error without ever submitting a prompt.
	let releaseGate!: (shouldSend: boolean) => void;
	const promptGate = new Promise<boolean>((resolve) => {
		releaseGate = resolve;
	});
	const controlledPrompt = (async function* (): AsyncGenerator<SDKUserMessage> {
		const shouldSend = await promptGate;
		if (shouldSend) yield userMessage;
	})();

	const runQuery = callbacks.queryFn ?? query;
	let activeQuery: Query | undefined;
	let closed = false;
	const closeAndWait = async () => {
		if (closed) return;
		closed = true;
		activeQuery?.close();
		await spawner?.waitForExit(1_200);
	};

	const onAbort = () => {
		abortedByUser = true;
		releaseGate(false);
		void activeQuery?.interrupt().catch(() => {});
		interruptTimer = setTimeout(() => {
			if (!sdkAbort.signal.aborted) sdkAbort.abort();
			activeQuery?.close();
		}, INTERRUPT_GRACE_MS);
		interruptTimer.unref();
	};

	const handleStreamEvent = (msg: SDKPartialAssistantMessage) => {
		if (msg.parent_tool_use_id !== null) return;
		const event = msg.event;
		switch (event.type) {
			case "message_start":
				if (event.message.model) output.responseModel = event.message.model;
				lastAssistantUsage = event.message.usage;
				break;
			case "message_delta":
				if (event.delta.stop_reason) lastStopReason = event.delta.stop_reason;
				lastAssistantUsage = { ...(lastAssistantUsage ?? {}), ...event.usage };
				break;
			case "content_block_start": {
				const block = event.content_block;
				if (block.type === "text") {
					ensureStarted();
					streamedStepHasBlocks = true;
					const contentIndex = output.content.length;
					output.content.push({ type: "text", text: block.text });
					activeBlocks.set(event.index, { kind: "text", contentIndex });
					stream.push({ type: "text_start", contentIndex, partial: output });
					if (block.text) {
						stream.push({ type: "text_delta", contentIndex, delta: block.text, partial: output });
						hasVisibleContent = true;
					}
				} else if (block.type === "thinking") {
					ensureStarted();
					streamedStepHasBlocks = true;
					const contentIndex = output.content.length;
					output.content.push({ type: "thinking", thinking: block.thinking });
					activeBlocks.set(event.index, { kind: "thinking", contentIndex });
					stream.push({ type: "thinking_start", contentIndex, partial: output });
					if (block.thinking) {
						stream.push({ type: "thinking_delta", contentIndex, delta: block.thinking, partial: output });
						hasVisibleContent = true;
					}
				} else if (block.type === "tool_use") {
					// Never push a Saturn toolCall block: Claude Code executes its own tools.
					activeBlocks.set(event.index, {
						kind: "tool_use",
						id: block.id,
						name: block.name,
						partialJson: "",
					});
					upsertTool(block.id, block.name, "");
				}
				break;
			}
			case "content_block_delta": {
				const active = activeBlocks.get(event.index);
				if (!active) break;
				const delta = event.delta;
				if (active.kind === "text" && delta.type === "text_delta") {
					(output.content[active.contentIndex] as TextContent).text += delta.text;
					stream.push({
						type: "text_delta",
						contentIndex: active.contentIndex,
						delta: delta.text,
						partial: output,
					});
					if (delta.text) hasVisibleContent = true;
				} else if (active.kind === "thinking" && delta.type === "thinking_delta") {
					(output.content[active.contentIndex] as ThinkingContent).thinking += delta.thinking;
					stream.push({
						type: "thinking_delta",
						contentIndex: active.contentIndex,
						delta: delta.thinking,
						partial: output,
					});
					if (delta.thinking) hasVisibleContent = true;
				} else if (active.kind === "tool_use" && delta.type === "input_json_delta") {
					active.partialJson += delta.partial_json;
				}
				break;
			}
			case "content_block_stop":
				closeActiveBlock(event.index);
				break;
		}
	};

	const handleAssistantMessage = (msg: SDKAssistantMessage) => {
		if (msg.parent_tool_use_id !== null) return;
		closeAllActiveBlocks();
		if (msg.uuid) lastAssistantMessageUuid = msg.uuid;
		if (msg.message.model) output.responseModel = msg.message.model;
		if (msg.message.usage) lastAssistantUsage = msg.message.usage;
		if (msg.error) lastAssistantError = msg.error;

		for (const block of msg.message.content) {
			if (block.type === "tool_use") {
				const input =
					typeof block.input === "object" && block.input !== null && !Array.isArray(block.input)
						? (block.input as Record<string, unknown>)
						: undefined;
				upsertTool(block.id, block.name, describeToolTarget(block.name, input));
			} else if (!streamedStepHasBlocks) {
				if (block.type === "thinking") appendThinkingBlock(block.thinking);
				else if (block.type === "text") appendTextBlock(block.text);
			}
		}
		streamedStepHasBlocks = false;
	};

	const handleUserMessage = (msg: SDKUserMessage) => {
		if (msg.parent_tool_use_id !== null) return;
		const content = msg.message.content;
		if (!Array.isArray(content)) return;
		for (const block of content) {
			if (block.type !== "tool_result") continue;
			const existingIndex = toolIndexById.get(block.tool_use_id);
			if (existingIndex === undefined) continue;
			const current = toolActivities[existingIndex]!;
			toolActivities[existingIndex] = { ...current, status: block.is_error === true ? "failed" : "ok" };
			notifyTools();
		}
	};

	let receivedResult = false;
	try {
		activeQuery = runQuery({ prompt: controlledPrompt, options: sdkOptions });
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) {
			onAbort();
			finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
			return { kind: "finished" };
		}

		// Verify sign-in and discover supported models before releasing the prompt.
		let signedOut = false;
		try {
			const [account, models] = await Promise.all([activeQuery.accountInfo(), activeQuery.supportedModels()]);
			const reportedModels = Array.isArray(models) ? models : [];
			if (!isClaudeAccountSignedIn(account)) {
				signedOut = true;
				callbacks.onProbeResult?.({ kind: "signed_out", models: reportedModels });
			} else {
				callbacks.onProbeResult?.({ kind: "signed_in", models: reportedModels });
			}
		} catch {
			// If initialize failed (e.g. startup failure or missing session on resume), fall through to the stream loop
			// so stderr and startup errors are reported cleanly.
		}

		if (abortedByUser || signal?.aborted) {
			releaseGate(false);
			await closeAndWait();
			finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
			return { kind: "finished" };
		}

		if (signedOut) {
			releaseGate(false);
			await closeAndWait();
			finishTurn({ kind: "error", errorMessage: NOT_SIGNED_IN_ERROR });
			return { kind: "finished" };
		}

		releaseGate(true);

		for await (const msg of activeQuery as AsyncIterable<SDKMessage>) {
			if (options?.onProviderStreamEvent) {
				try {
					await options.onProviderStreamEvent(msg, model);
				} catch {
					// Observation hooks must not break the stream.
				}
			}

			switch (msg.type) {
				case "system":
					if (msg.subtype === "init") {
						if (msg.session_id) observedSessionId = msg.session_id;
						if (msg.model) output.responseModel = msg.model;
					}
					break;

				case "rate_limit_event": {
					const resetMs = extractRateLimitResetMs(msg.rate_limit_info);
					if (resetMs !== undefined) resetsAtMs = resetMs;
					break;
				}

				case "stream_event":
					handleStreamEvent(msg);
					break;

				case "assistant":
					handleAssistantMessage(msg);
					break;

				case "user":
					handleUserMessage(msg);
					break;

				case "result": {
					receivedResult = true;
					closeAllActiveBlocks();
					if (msg.session_id) observedSessionId = msg.session_id;
					output.usage = buildPlanUsage(msg.usage ?? lastAssistantUsage, lastAssistantUsage, msg.modelUsage);
					await closeAndWait();

					if (abortedByUser || signal?.aborted) {
						finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
						return { kind: "finished" };
					}

					if (msg.is_error) {
						const rawMessage =
							(msg.subtype === "success" ? msg.result : msg.errors.join("\n")) ||
							lastAssistantError ||
							stderrText ||
							msg.subtype;
						if (
							params.allowResumeFallback &&
							!hasVisibleContent &&
							rawMessage &&
							isSessionNotFoundError(rawMessage)
						) {
							return { kind: "retry_fresh" };
						}
						const formatted = formatClaudeError({
							rawMessage,
							stderr: stderrText,
							modelId: model.id,
							resetsAtMs,
						});
						if (formatted === NOT_SIGNED_IN_ERROR) callbacks.invalidateAuthStatus?.();
						finishTurn({ kind: "error", errorMessage: formatted });
						return { kind: "finished" };
					}

					if (!hasVisibleContent && msg.subtype === "success" && msg.result) {
						appendTextBlock(msg.result);
					}
					let toolsChanged = false;
					for (let i = 0; i < toolActivities.length; i++) {
						if (toolActivities[i]!.status === "running") {
							toolActivities[i] = { ...toolActivities[i]!, status: "ok" };
							toolsChanged = true;
						}
					}
					if (toolsChanged) notifyTools();

					const automaticDenials: PermissionDenial[] = msg.permission_denials
						.map((denial) => ({
							toolName: denial.tool_name,
							toolUseId: denial.tool_use_id,
							input: denial.tool_input,
						}))
						.filter((denial) => {
							const key = `${denial.toolName}:${describeToolTarget(denial.toolName, denial.input)}`;
							return !userDeniedTools.has(key);
						});
					finishTurn({ kind: "done", automaticDenials });
					return { kind: "finished" };
				}
			}
		}

		if (!settled && !receivedResult) {
			await closeAndWait();
			if (abortedByUser || signal?.aborted) {
				finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
			} else {
				const combined = [lastAssistantError, stderrText].filter(Boolean).join("\n");
				if (params.allowResumeFallback && !hasVisibleContent && combined && isSessionNotFoundError(combined)) {
					return { kind: "retry_fresh" };
				}
				const formatted = formatClaudeError({
					rawMessage: lastAssistantError,
					stderr: stderrText,
					modelId: model.id,
					resetsAtMs,
				});
				if (formatted === NOT_SIGNED_IN_ERROR) callbacks.invalidateAuthStatus?.();
				finishTurn({ kind: "error", errorMessage: formatted });
			}
		}
		return { kind: "finished" };
	} catch (error) {
		if (settled) return { kind: "finished" };
		await closeAndWait();
		if (abortedByUser || signal?.aborted) {
			finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
			return { kind: "finished" };
		}
		const message = error instanceof Error ? error.message : String(error);
		const combined = [lastAssistantError, message, stderrText].filter(Boolean).join("\n");
		if (params.allowResumeFallback && !hasVisibleContent && combined && isSessionNotFoundError(combined)) {
			return { kind: "retry_fresh" };
		}
		const formatted = formatClaudeError({
			rawMessage: lastAssistantError || message,
			stderr: stderrText,
			modelId: model.id,
			resetsAtMs,
		});
		if (formatted === NOT_SIGNED_IN_ERROR) callbacks.invalidateAuthStatus?.();
		finishTurn({ kind: "error", errorMessage: formatted });
		return { kind: "finished" };
	} finally {
		releaseGate(false);
		if (interruptTimer) clearTimeout(interruptTimer);
		signal?.removeEventListener("abort", onAbort);
		await closeAndWait();
	}
}
