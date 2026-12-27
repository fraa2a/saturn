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
	type SDKUserMessage,
	type SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	getCurrentSystemPrompt,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { ClaudeLiveSession, type LiveSessionHost, type StepOutcome } from "./live-session.ts";
import { createClaudeProcessSpawner, findClaudeExecutable } from "./process.ts";
import {
	BLOCKED_PREFIX,
	type ClaudeQuestion,
	formatClaudeError,
	isClaudeAccountSignedIn,
	NOT_INSTALLED_ERROR,
	NOT_SIGNED_IN_ERROR,
	type PermissionDecision,
	type PermissionDenial,
	type PermissionRequest,
	QUESTION_TOOL,
} from "./protocol.ts";
import {
	type ClaudePrompt,
	type ClaudeSessionAction,
	formatHandoffPrompt,
	splitTranscriptForClaude,
} from "./session-link.ts";
import { StepWriter } from "./step-writer.ts";

export type ClaudeQueryFn = typeof query;

export type ClaudeSdkProbeResult =
	| { kind: "signed_in"; models: readonly ModelInfo[] }
	| { kind: "signed_out"; models: readonly ModelInfo[] }
	| { kind: "not_installed" }
	| { kind: "unknown"; reason: string };

export interface EndedClaudeTurn {
	status: "completed" | "aborted" | "error" | "blocked";
	claudeSessionId: string;
	/** Where the session can be resumed. */
	assistantMessageUuid?: string;
	modelId: string;
	/** Tool calls Claude Code refused by its own rules. */
	automaticDenials: PermissionDenial[];
}

/** What the extension gives to the turns of the conversation. Other requests, such as summaries, run without it. */
export interface ClaudeConversation {
	/** Calls Saturn decided on, so Claude Code did not refuse them by itself. */
	readonly askedCalls: Set<string>;
	/** The process of the conversation, while it runs. */
	live: ClaudeLiveSession | undefined;
	/** Whether a process may outlive its turn. */
	canStay: boolean;
	/** Whether to resume the linked Claude Code session or to start a fresh one. */
	resolveSessionAction: (transcript: TranscriptContext) => ClaudeSessionAction;
	/** What the user and extensions wrote since Claude's last step. */
	readNewPrompt: () => ClaudePrompt | undefined;
	onPermissionRequest: (request: PermissionRequest, signal: AbortSignal) => Promise<PermissionDecision>;
	/** Resolves to the answers by question, or undefined when the user dismisses them. */
	onQuestions: (
		questions: readonly ClaudeQuestion[],
		signal: AbortSignal,
	) => Promise<Record<string, string> | undefined>;
	/** Called with each successful result of a tool that prints text. Resolves to a replacement, or undefined. */
	replaceToolResult: (toolName: string, input: unknown, response: unknown) => Promise<unknown>;
	onNotice: LiveSessionHost["onNotice"];
	onSelfTurn: LiveSessionHost["onSelfTurn"];
	onAgents: LiveSessionHost["onAgents"];
	onTurnEnd: (message: AssistantMessage, turn: EndedClaudeTurn) => void;
}

export interface ClaudeRequestContext {
	cwd?: string;
	/** Optional SDK query override for unit tests. */
	queryFn?: ClaudeQueryFn;
	/** Set for a turn of the conversation. */
	conversation?: ClaudeConversation;
	/** Reports account sign-in and supported models discovered via SDK initialization. */
	onProbeResult?: (result: ClaudeSdkProbeResult) => void;
	/** Clears cached sign-in status after an authentication error. */
	invalidateAuthStatus?: () => void;
}

const SETTING_SOURCES: SettingSource[] = ["user", "project", "local"];
const EFFORT_LEVELS = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);
/** Claude Code's tools whose results are text of any length. Files it reads stay exact, for its edits. */
const TEXT_TOOLS = "Bash|PowerShell|Grep|mcp__.*";
const PROBE_TIMEOUT_MS = 15_000;

function mapEffortLevel(reasoning: SimpleStreamOptions["reasoning"]): EffortLevel | undefined {
	if (!reasoning) return undefined;
	if (reasoning === "minimal") return "low";
	return EFFORT_LEVELS.has(reasoning as EffortLevel) ? (reasoning as EffortLevel) : undefined;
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

function buildSdkUserMessage({ text, images }: ClaudePrompt, sessionId: string): SDKUserMessage {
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

/** Runs one step of a Claude Code turn and writes it into `stream`. */
export async function runClaudeStep(
	stream: AssistantMessageEventStream,
	model: Model<"claude-code">,
	transcript: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	context: ClaudeRequestContext,
): Promise<void> {
	const writer = new StepWriter(stream, model);
	try {
		if (options?.signal?.aborted && !context.conversation?.live?.isTurnOpen) {
			writer.fail("aborted", ABORTED);
			return;
		}
		const executablePath = findClaudeExecutable(mergeEnv(options?.env));
		if (!executablePath) {
			writer.fail("error", NOT_INSTALLED_ERROR);
			return;
		}
		const request: ClaudeRequest = { model, options, context, executablePath };
		if (context.conversation) await runConversationStep(writer, transcript, request, context.conversation);
		else await runStandaloneRequest(writer, transcript, request);
	} catch (error) {
		const rawMessage = error instanceof Error ? error.message : String(error);
		writer.fail("error", formatClaudeError({ rawMessage, modelId: model.id }));
	}
}

interface ClaudeRequest {
	model: Model<"claude-code">;
	options: SimpleStreamOptions | undefined;
	context: ClaudeRequestContext;
	executablePath: string;
}

/** A request outside the conversation, such as a summary: a session of its own, without tools or history on disk. */
async function runStandaloneRequest(
	writer: StepWriter,
	transcript: TranscriptContext,
	request: ClaudeRequest,
): Promise<void> {
	const split = splitTranscriptForClaude(transcript);
	const text = [
		getCurrentSystemPrompt(transcript.messages)?.trim(),
		formatHandoffPrompt(split.priorMessages, split.currentText),
	];
	const prompt: ClaudePrompt = { text: text.filter(Boolean).join("\n\n"), images: split.currentImages };
	const claudeSessionId = randomUUID();
	const live = startSession(request, claudeSessionId, { tools: [], persistSession: false, permissionPrompts: "none" });
	live.send(await applyPayloadHook(buildSdkUserMessage(prompt, claudeSessionId), request, { standalone: true }));
	const outcome = await live.runStep(writer, request.options?.signal);
	endStep(writer, outcome, request.context);
}

async function runConversationStep(
	writer: StepWriter,
	transcript: TranscriptContext,
	request: ClaudeRequest,
	conversation: ClaudeConversation,
): Promise<void> {
	const { model, options } = request;
	const signal = options?.signal;
	let action: ClaudeSessionAction | undefined;
	let live = conversation.live;
	if (live?.isTurnOpen) {
		const prompt = conversation.readNewPrompt();
		if (prompt) live.send(buildSdkUserMessage(prompt, live.sessionId));
	} else {
		action = conversation.resolveSessionAction(transcript);
		// A process that stayed for its background work goes on, unless the conversation left the point it is at.
		const isSame =
			live !== undefined &&
			!live.isClosed &&
			action.kind === "resume" &&
			action.claudeSessionId === live.sessionId &&
			action.resumeSessionAt === live.lastMessageUuid;
		if (!isSame) {
			await live?.close();
			live = startConversationSession(request, conversation, action);
		}
		live!.send(await applyPayloadHook(buildSdkUserMessage(action, action.claudeSessionId), request, { action }));
	}
	await live!.configure(model.id, mapEffortLevel(options?.reasoning));

	let outcome = await live!.runStep(writer, signal);
	if (outcome.kind === "not_found" && action?.kind === "resume") {
		const claudeSessionId = randomUUID();
		const prompt: ClaudePrompt = { text: action.fallbackText, images: action.images };
		live = startConversationSession(request, conversation, { kind: "new", claudeSessionId, ...prompt });
		live.send(buildSdkUserMessage(prompt, claudeSessionId));
		outcome = await live.runStep(writer, signal);
	}
	if (outcome.kind !== "tools") {
		const resumedAt =
			action?.kind === "resume" && action.claudeSessionId === live!.sessionId ? action.resumeSessionAt : undefined;
		conversation.onTurnEnd(writer.output, {
			status: TURN_STATUS[outcome.kind],
			claudeSessionId: live!.sessionId,
			// A prompt that was not sent leaves the session where it was.
			assistantMessageUuid: live!.lastMessageUuid ?? resumedAt,
			modelId: model.id,
			automaticDenials:
				outcome.kind === "done"
					? outcome.denials.filter(({ toolUseId }) => !(toolUseId && conversation.askedCalls.has(toolUseId)))
					: [],
		});
	}
	endStep(writer, outcome, request.context);
}

const ABORTED = "Request was aborted";

const TURN_STATUS = {
	done: "completed",
	blocked: "blocked",
	aborted: "aborted",
	not_found: "error",
	failed: "error",
} satisfies Record<Exclude<StepOutcome["kind"], "tools">, EndedClaudeTurn["status"]>;

function endStep(writer: StepWriter, outcome: StepOutcome, context: ClaudeRequestContext): void {
	switch (outcome.kind) {
		case "tools":
			writer.endWithTools();
			return;
		case "done":
			writer.endTurn();
			return;
		case "blocked":
			writer.fail("error", `${BLOCKED_PREFIX}${outcome.reason}`);
			return;
		case "aborted":
			writer.fail("aborted", ABORTED);
			return;
		case "not_found":
			writer.fail("error", "The Claude Code session of this conversation no longer exists.");
			return;
		case "failed":
			if (outcome.message === NOT_SIGNED_IN_ERROR) context.invalidateAuthStatus?.();
			writer.fail("error", outcome.message);
			return;
	}
}

function startConversationSession(
	request: ClaudeRequest,
	conversation: ClaudeConversation,
	action: ClaudeSessionAction,
): ClaudeLiveSession {
	const live = startSession(
		request,
		action.claudeSessionId,
		{
			systemPrompt: { type: "preset", preset: "claude_code" },
			tools: { type: "preset", preset: "claude_code" },
			canUseTool: createPermissionCallback(conversation),
			hooks: createToolResultHook(conversation.replaceToolResult),
			...(action.kind === "resume"
				? { resume: action.claudeSessionId, resumeSessionAt: action.resumeSessionAt }
				: { sessionId: action.claudeSessionId }),
		},
		conversation,
	);
	conversation.live = live;
	return live;
}

function startSession(
	{ model, options, context, executablePath }: ClaudeRequest,
	claudeSessionId: string,
	sessionOptions: Options,
	conversation?: ClaudeConversation,
): ClaudeLiveSession {
	const effort = mapEffortLevel(options?.reasoning);
	return new ClaudeLiveSession({
		claudeSessionId,
		modelId: model.id,
		effort,
		queryFn: context.queryFn ?? query,
		spawns: context.queryFn === undefined,
		canStay: conversation?.canStay ?? false,
		host: {
			onNotice: (text) => conversation?.onNotice(text),
			onSelfTurn: (reason) => conversation?.onSelfTurn(reason),
			onAgents: (agents) => conversation?.onAgents(agents),
			onProbeResult: (result) => context.onProbeResult?.(result),
		},
		observe: async (message) => {
			// Observation hooks must not break the stream.
			await Promise.resolve(options?.onProviderStreamEvent?.(message, model)).catch(() => {});
		},
		options: {
			pathToClaudeCodeExecutable: executablePath,
			model: model.id,
			...(effort && { effort }),
			...(context.cwd && { cwd: context.cwd }),
			env: mergeEnv(options?.env),
			includePartialMessages: true,
			forwardSubagentText: true,
			settingSources: [...SETTING_SOURCES],
			...sessionOptions,
		},
	});
}

/** Lets `onPayload` see the request, and replace the prompt it sends. */
async function applyPayloadHook(
	input: SDKUserMessage,
	{ model, options }: ClaudeRequest,
	{ action, standalone = false }: { action?: ClaudeSessionAction; standalone?: boolean },
): Promise<SDKUserMessage> {
	const payload = {
		model: model.id,
		effort: mapEffortLevel(options?.reasoning),
		standalone,
		...(action?.kind === "resume"
			? { resume: action.claudeSessionId, resumeSessionAt: action.resumeSessionAt }
			: { sessionId: input.session_id }),
		input,
	};
	const replacement = await options?.onPayload?.(payload, model);
	// Written by extensions, which may return anything.
	if (typeof replacement !== "object" || replacement === null || !("input" in replacement)) return input;
	return (replacement.input as SDKUserMessage | null) ?? input;
}

function createPermissionCallback(conversation: ClaudeConversation): CanUseTool {
	return async (toolName, input, { decisionReason, blockedPath, signal, toolUseID }): Promise<PermissionResult> => {
		conversation.askedCalls.add(toolUseID);
		if (toolName === QUESTION_TOOL) {
			const questions = input.questions as readonly ClaudeQuestion[];
			const answers = await conversation.onQuestions(questions, signal);
			return answers
				? { behavior: "allow", updatedInput: { ...input, answers }, toolUseID }
				: { behavior: "deny", message: "The user dismissed the question.", toolUseID };
		}
		const decision = await conversation.onPermissionRequest({ toolName, input, decisionReason, blockedPath }, signal);
		return decision.kind === "allow"
			? { behavior: "allow", updatedInput: decision.updatedInput, toolUseID }
			: { behavior: "deny", message: decision.message, toolUseID };
	};
}

function createToolResultHook(replace: ClaudeConversation["replaceToolResult"]): Options["hooks"] {
	const hook: HookCallback = async (input) => {
		if (input.hook_event_name !== "PostToolUse") return {};
		// A failed replacement keeps the original result.
		const output = await replace(input.tool_name, input.tool_input, input.tool_response).catch(() => undefined);
		if (output === undefined) return {};
		return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: output } };
	};
	return { PostToolUse: [{ matcher: TEXT_TOOLS, hooks: [hook] }] };
}
