// Drives one Claude Code CLI turn and translates its stream-json output into a Pi AssistantMessageEventStream.

import { randomUUID } from "node:crypto";
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	type ImageContent,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type ThinkingContent,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	type ClaudeAuthProbeResult,
	type ClaudeProcessExit,
	findClaudeExecutable,
	type LaunchedClaudeProcess,
	probeClaudeAuth,
	spawnClaude,
} from "./process.ts";
import {
	buildControlErrorLine,
	buildControlResponseLine,
	buildPlanUsage,
	buildUserInputLine,
	describeToolTarget,
	formatClaudeError,
	isSessionNotFoundError,
	NOT_INSTALLED_ERROR,
	NOT_SIGNED_IN_ERROR,
	type PermissionDecision,
	type PermissionDenial,
	type PermissionRequest,
	parseStreamLine,
	type RawUsage,
	type ToolActivity,
} from "./protocol.ts";
import type { ClaudeSessionAction } from "./session-link.ts";
import { formatHandoffPrompt, splitTranscriptForClaude } from "./session-link.ts";

export interface CompletedClaudeTurn {
	status: "completed" | "aborted" | "error";
	claudeSessionId: string;
	modelId: string;
	activities: ToolActivity[];
	automaticDenials: PermissionDenial[];
	isMainSessionTurn: boolean;
}

export interface ClaudeTurnCallbacks {
	cwd?: string;
	/** Resolves whether this turn resumes a Claude Code session or starts a fresh one. */
	resolveSessionAction?: (transcript: TranscriptContext) => ClaudeSessionAction;
	/** Called lazily to check or reuse sign-in status. */
	getAuthStatus?: (signal?: AbortSignal) => Promise<ClaudeAuthProbeResult>;
	/** Clears cached sign-in status after an authentication error. */
	invalidateAuthStatus?: () => void;
	/** Called live whenever Claude Code starts or finishes a tool call. */
	onToolActivity?: (activities: readonly ToolActivity[]) => void;
	/** Called when Claude Code asks the host to approve a tool call. */
	onPermissionRequest?: (request: PermissionRequest, signal: AbortSignal) => Promise<PermissionDecision>;
	/** Called once the turn ends so the extension can record session links and tool summaries. */
	onTurnComplete?: (message: AssistantMessage, info: CompletedClaudeTurn) => void;
}

const EFFORT_LEVELS = new Set(["low", "medium", "high", "xhigh", "max"]);

function mapEffortLevel(reasoning: SimpleStreamOptions["reasoning"]): string | undefined {
	if (!reasoning) return undefined;
	if (reasoning === "minimal") return "low";
	return EFFORT_LEVELS.has(reasoning) ? reasoning : undefined;
}

function buildClaudeArgs(params: {
	modelId: string;
	effort?: string;
	standalone: boolean;
	resumeSessionId?: string;
	newSessionId?: string;
}): string[] {
	const args = [
		"-p",
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--verbose",
		"--include-partial-messages",
		"--model",
		params.modelId,
	];
	if (params.effort) args.push("--effort", params.effort);

	if (params.standalone) {
		args.push("--tools", "", "--no-session-persistence", "--permission-prompts", "none");
		return args;
	}

	args.push("--permission-prompt-tool", "stdio");
	if (params.resumeSessionId) args.push("--resume", params.resumeSessionId);
	else if (params.newSessionId) args.push("--session-id", params.newSessionId);
	return args;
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

function mergeEnv(overrides: Record<string, string> | undefined): NodeJS.ProcessEnv {
	if (!overrides) return process.env;
	return { ...process.env, ...overrides };
}

type ActiveStreamBlock =
	| { kind: "text"; contentIndex: number }
	| { kind: "thinking"; contentIndex: number }
	| { kind: "tool_use"; id: string; name: string; partialJson: string };

interface AttemptOutcome {
	kind: "finished" | "retry_fresh";
}

/** Runs one Claude Code invocation and emits balanced events onto `stream`. */
export function streamClaudeCodeTurn(
	model: Model<"claude-code">,
	transcript: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	callbacks: ClaudeTurnCallbacks,
	isMainSessionTurn: boolean,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();

	void (async () => {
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

			if (!findClaudeExecutable(env)) {
				failEarly(NOT_INSTALLED_ERROR);
				return;
			}

			const authProbe = callbacks.getAuthStatus
				? await callbacks.getAuthStatus(signal)
				: await probeClaudeAuth({ env, signal });
			if (signal?.aborted) {
				failEarly("Request was aborted", "aborted");
				return;
			}
			if (authProbe.kind === "not_installed") {
				failEarly(NOT_INSTALLED_ERROR);
				return;
			}
			if (authProbe.kind === "signed_out") {
				failEarly(NOT_SIGNED_IN_ERROR);
				return;
			}

			const effort = mapEffortLevel(options?.reasoning);
			const standalone = !isMainSessionTurn;
			let sessionAction: ClaudeSessionAction;

			if (standalone) {
				const split = splitTranscriptForClaude(transcript);
				const systemInstructions = getCurrentSystemPrompt(transcript.messages)?.trim();
				const basePrompt = formatHandoffPrompt(split.priorMessages, split.currentText);
				// Pass system instructions over stdin instead of a CLI flag so multi-line prompts work on Windows shims.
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

			const attempt = await runClaudeAttempt({
				model,
				output,
				stream,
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
				await runClaudeAttempt({
					model,
					output,
					stream,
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
	})();

	return stream;
}

async function runClaudeAttempt(params: {
	model: Model<"claude-code">;
	output: AssistantMessage;
	stream: AssistantMessageEventStream;
	env: NodeJS.ProcessEnv;
	cwd?: string;
	effort?: string;
	standalone: boolean;
	action: ClaudeSessionAction;
	allowResumeFallback: boolean;
	options?: SimpleStreamOptions;
	callbacks: ClaudeTurnCallbacks;
	isMainSessionTurn: boolean;
}): Promise<AttemptOutcome> {
	const { model, output, stream, env, cwd, effort, standalone, action, options, callbacks } = params;
	const signal = options?.signal;
	const promptText = action.kind === "resume" ? action.userText : action.promptText;
	const images: readonly ImageContent[] = action.images;

	const args = buildClaudeArgs({
		modelId: model.id,
		effort,
		standalone,
		resumeSessionId: action.kind === "resume" ? action.claudeSessionId : undefined,
		newSessionId: action.kind === "new" ? action.claudeSessionId : undefined,
	});

	let inputLine = buildUserInputLine(promptText, images);
	if (options?.onPayload) {
		const payload = { args, input: JSON.parse(inputLine) as Record<string, unknown> };
		const replacement = await options.onPayload(payload, model);
		if (
			typeof replacement === "object" &&
			replacement !== null &&
			"input" in replacement &&
			typeof (replacement as { input?: unknown }).input === "object" &&
			(replacement as { input?: unknown }).input !== null
		) {
			inputLine = `${JSON.stringify((replacement as { input: unknown }).input)}\n`;
		}
	}

	return new Promise<AttemptOutcome>((resolve) => {
		const attemptAbort = new AbortController();
		const activeBlocks = new Map<number, ActiveStreamBlock>();
		const toolActivities: ToolActivity[] = [];
		const toolIndexById = new Map<string, number>();
		const userDeniedTools = new Set<string>();
		let started = false;
		let settled = false;
		let streamedStepHasBlocks = false;
		let hasVisibleContent = false;
		let observedSessionId = action.claudeSessionId;
		let lastStopReason: string | undefined;
		let lastAssistantUsage: RawUsage | undefined;
		let lastAssistantError: string | undefined;
		let resetsAtMs: number | undefined;
		let receivedResult = false;
		let permissionChain = Promise.resolve();
		let child: LaunchedClaudeProcess | undefined;
		let exitResult: ClaudeProcessExit | undefined;
		let resolveChildExit: (() => void) | undefined;
		const childExited = new Promise<void>((done) => {
			resolveChildExit = done;
		});
		let lineChain = Promise.resolve();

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
					// Wait for the complete `assistant` message block to supply parsed input.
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
			attemptAbort.abort();
			signal?.removeEventListener("abort", onAbort);
			closeAllActiveBlocks();

			const automaticDenials = outcome.automaticDenials ?? [];
			if (outcome.kind === "done") {
				const reason = lastStopReason === "max_tokens" ? "length" : "stop";
				output.stopReason = reason;
				callbacks.onTurnComplete?.(output, {
					status: "completed",
					claudeSessionId: observedSessionId,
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
					modelId: model.id,
					activities: [...toolActivities],
					automaticDenials,
					isMainSessionTurn: params.isMainSessionTurn,
				});
				stream.push({ type: "error", reason, error: output });
				stream.end();
			}
			resolve({ kind: "finished" });
		};

		const triggerFreshRetry = () => {
			if (settled) return;
			settled = true;
			attemptAbort.abort();
			signal?.removeEventListener("abort", onAbort);
			child?.stop();
			resolve({ kind: "retry_fresh" });
		};

		const onAbort = () => {
			child?.killNow();
			finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		const handleControlRequest = (event: {
			requestId: string;
			subtype: string;
			toolName?: string;
			input?: Record<string, unknown>;
			decisionReason?: string;
			blockedPath?: string;
		}) => {
			if (event.subtype !== "can_use_tool" || !event.toolName) {
				child?.writeLine(buildControlErrorLine(event.requestId, `Unsupported control request: ${event.subtype}`));
				return;
			}
			const request: PermissionRequest = {
				requestId: event.requestId,
				toolName: event.toolName,
				input: event.input ?? {},
				decisionReason: event.decisionReason,
				blockedPath: event.blockedPath,
			};
			permissionChain = permissionChain.then(async () => {
				if (settled || attemptAbort.signal.aborted) return;
				let decision: PermissionDecision;
				if (callbacks.onPermissionRequest && !standalone) {
					try {
						decision = await callbacks.onPermissionRequest(request, attemptAbort.signal);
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
				if (settled || attemptAbort.signal.aborted) return;
				if (decision.kind === "deny") {
					userDeniedTools.add(`${request.toolName}:${describeToolTarget(request.toolName, request.input)}`);
				}
				child?.writeLine(buildControlResponseLine(event.requestId, decision));
			});
		};

		const processLine = async (line: string) => {
			if (settled) return;
			const event = parseStreamLine(line);
			if (!event) return;

			if (options?.onProviderStreamEvent) {
				try {
					await options.onProviderStreamEvent(event.raw, model);
				} catch {
					// Observation hooks must not break the stream.
				}
			}
			if (settled) return;

			switch (event.kind) {
				case "init":
					if (event.sessionId) observedSessionId = event.sessionId;
					if (event.model) output.responseModel = event.model;
					break;

				case "rate_limit":
					if (event.resetsAt !== undefined) resetsAtMs = event.resetsAt;
					break;

				case "control_request":
					handleControlRequest(event);
					break;

				case "stream_event": {
					if (event.parentToolUseId !== null) break;
					const inner = event.event;
					switch (inner.kind) {
						case "message_start":
							if (inner.model) output.responseModel = inner.model;
							if (inner.usage) lastAssistantUsage = inner.usage;
							break;
						case "message_delta":
							if (inner.stopReason) lastStopReason = inner.stopReason;
							if (inner.usage) {
								lastAssistantUsage = { ...(lastAssistantUsage ?? {}), ...inner.usage };
							}
							break;
						case "content_block_start":
							if (inner.block.kind === "text") {
								ensureStarted();
								streamedStepHasBlocks = true;
								const contentIndex = output.content.length;
								output.content.push({ type: "text", text: inner.block.text });
								activeBlocks.set(inner.index, { kind: "text", contentIndex });
								stream.push({ type: "text_start", contentIndex, partial: output });
								if (inner.block.text) {
									stream.push({ type: "text_delta", contentIndex, delta: inner.block.text, partial: output });
									hasVisibleContent = true;
								}
							} else if (inner.block.kind === "thinking") {
								ensureStarted();
								streamedStepHasBlocks = true;
								const contentIndex = output.content.length;
								output.content.push({ type: "thinking", thinking: inner.block.thinking });
								activeBlocks.set(inner.index, { kind: "thinking", contentIndex });
								stream.push({ type: "thinking_start", contentIndex, partial: output });
								if (inner.block.thinking) {
									stream.push({
										type: "thinking_delta",
										contentIndex,
										delta: inner.block.thinking,
										partial: output,
									});
									hasVisibleContent = true;
								}
							} else if (inner.block.kind === "tool_use") {
								// Never push a Saturn toolCall block: Claude Code executes its own tools.
								activeBlocks.set(inner.index, {
									kind: "tool_use",
									id: inner.block.id,
									name: inner.block.name,
									partialJson: "",
								});
								upsertTool(inner.block.id, inner.block.name, "");
							}
							break;
						case "content_block_delta": {
							const active = activeBlocks.get(inner.index);
							if (!active) break;
							if (active.kind === "text" && inner.delta.kind === "text_delta") {
								(output.content[active.contentIndex] as TextContent).text += inner.delta.text;
								stream.push({
									type: "text_delta",
									contentIndex: active.contentIndex,
									delta: inner.delta.text,
									partial: output,
								});
								if (inner.delta.text) hasVisibleContent = true;
							} else if (active.kind === "thinking" && inner.delta.kind === "thinking_delta") {
								(output.content[active.contentIndex] as ThinkingContent).thinking += inner.delta.thinking;
								stream.push({
									type: "thinking_delta",
									contentIndex: active.contentIndex,
									delta: inner.delta.thinking,
									partial: output,
								});
								if (inner.delta.thinking) hasVisibleContent = true;
							} else if (active.kind === "tool_use" && inner.delta.kind === "input_json_delta") {
								active.partialJson += inner.delta.partialJson;
							}
							break;
						}
						case "content_block_stop":
							closeActiveBlock(inner.index);
							break;
					}
					break;
				}

				case "assistant": {
					if (event.parentToolUseId !== null) break;
					closeAllActiveBlocks();
					if (event.model) output.responseModel = event.model;
					if (event.usage) lastAssistantUsage = event.usage;
					if (event.error) lastAssistantError = event.error;

					for (const block of event.content) {
						if (block.kind === "tool_use") {
							upsertTool(block.id, block.name, describeToolTarget(block.name, block.input));
						} else if (!streamedStepHasBlocks) {
							if (block.kind === "thinking") appendThinkingBlock(block.thinking);
							else if (block.kind === "text") appendTextBlock(block.text);
						}
					}
					streamedStepHasBlocks = false;
					break;
				}

				case "user": {
					if (event.parentToolUseId !== null) break;
					for (const result of event.toolResults) {
						const existingIndex = toolIndexById.get(result.toolUseId);
						if (existingIndex === undefined) continue;
						const current = toolActivities[existingIndex]!;
						toolActivities[existingIndex] = { ...current, status: result.isError ? "failed" : "ok" };
						notifyTools();
					}
					break;
				}

				case "result": {
					receivedResult = true;
					closeAllActiveBlocks();
					if (event.sessionId) observedSessionId = event.sessionId;
					output.usage = buildPlanUsage(event.usage ?? lastAssistantUsage, event.modelUsage);
					child?.stop();
					// Wait briefly for `claude` to flush its session file and exit before completing the turn
					// so an immediate follow-up `--resume` sees the saved session and cwd handles are released.
					await Promise.race([
						childExited,
						new Promise<void>((done) => {
							const timer = setTimeout(() => {
								child?.killNow();
								done();
							}, 1200);
							timer.unref();
						}),
					]);
					if (settled) return;

					if (event.isError) {
						const rawMessage = event.errors.join("\n") || event.resultText || lastAssistantError || event.subtype;
						if (
							params.allowResumeFallback &&
							!hasVisibleContent &&
							rawMessage &&
							isSessionNotFoundError(rawMessage)
						) {
							triggerFreshRetry();
							return;
						}
						const formatted = formatClaudeError({
							rawMessage,
							modelId: model.id,
							resetsAtMs,
						});
						if (formatted === NOT_SIGNED_IN_ERROR) callbacks.invalidateAuthStatus?.();
						finishTurn({ kind: "error", errorMessage: formatted });
						return;
					}

					if (!hasVisibleContent && event.resultText) {
						appendTextBlock(event.resultText);
					}
					// Any tool that never received a separate user tool_result block is settled once result arrives.
					let toolsChanged = false;
					for (let i = 0; i < toolActivities.length; i++) {
						if (toolActivities[i]!.status === "running") {
							toolActivities[i] = { ...toolActivities[i]!, status: "ok" };
							toolsChanged = true;
						}
					}
					if (toolsChanged) notifyTools();

					const automaticDenials = event.permissionDenials.filter((denial) => {
						const key = `${denial.toolName}:${describeToolTarget(denial.toolName, denial.input)}`;
						return !userDeniedTools.has(key);
					});
					finishTurn({ kind: "done", automaticDenials });
					break;
				}

				case "other":
					break;
			}
		};

		const handleExit = (result: ClaudeProcessExit) => {
			exitResult = result;
			resolveChildExit?.();
			void lineChain.then(() => {
				if (settled || receivedResult) return;
				if (signal?.aborted) {
					finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
					return;
				}
				if (result.kind === "missing") {
					finishTurn({ kind: "error", errorMessage: NOT_INSTALLED_ERROR });
					return;
				}
				const combined = [lastAssistantError, result.stderr].filter(Boolean).join("\n");
				if (params.allowResumeFallback && !hasVisibleContent && combined && isSessionNotFoundError(combined)) {
					triggerFreshRetry();
					return;
				}
				const formatted = formatClaudeError({
					rawMessage: lastAssistantError,
					stderr: result.stderr,
					modelId: model.id,
					resetsAtMs,
					exitCode: result.code,
				});
				if (formatted === NOT_SIGNED_IN_ERROR) callbacks.invalidateAuthStatus?.();
				finishTurn({ kind: "error", errorMessage: formatted });
			});
		};

		try {
			child = spawnClaude(
				args,
				{
					onLine: (line) => {
						lineChain = lineChain.then(() => processLine(line));
					},
					onExit: handleExit,
				},
				{ cwd, env },
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			finishTurn({ kind: "error", errorMessage: formatClaudeError({ rawMessage: message, modelId: model.id }) });
			return;
		}

		if (signal?.aborted) {
			child.stop();
			finishTurn({ kind: "aborted", errorMessage: "Request was aborted" });
			return;
		}

		const wrote = child.writeLine(inputLine);
		if (standalone) child.endInput();
		if (!wrote && !settled && exitResult === undefined) {
			// Exit handler will report the failure if the child died immediately.
			child.endInput();
		}
	});
}
