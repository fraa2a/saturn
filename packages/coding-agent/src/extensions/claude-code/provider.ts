// Native Pi Provider for running Claude models through the user's installed Claude Code CLI via the Agent SDK.

import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import {
	type AuthCheck,
	type AuthResult,
	createAssistantMessageEventStream,
	type Model,
	type Provider,
	type SimpleStreamOptions,
	type ThinkingLevelMap,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { findClaudeExecutable } from "./process.ts";
import { formatClaudeError, mergeSupportedModels } from "./protocol.ts";
import { loadClaudeCodeSdkRunner } from "./sdk-runner.lazy.ts";
import type { ClaudeQueryFn, ClaudeTurnCallbacks } from "./sdk-runner.ts";

export const CLAUDE_CODE_PROVIDER_ID = "claude-code";
export const CLAUDE_CODE_PROVIDER_NAME = "Claude Code";
export const CLAUDE_CODE_API = "claude-code" as const;

const CLAUDE_CODE_THINKING_MAP: ThinkingLevelMap = {
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

export const DEFAULT_CLAUDE_CODE_MODELS: readonly Model<"claude-code">[] = [
	{
		id: "opus",
		name: "Claude Opus",
		api: CLAUDE_CODE_API,
		provider: CLAUDE_CODE_PROVIDER_ID,
		baseUrl: "",
		reasoning: true,
		thinkingLevelMap: CLAUDE_CODE_THINKING_MAP,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 128_000,
	},
	{
		id: "sonnet",
		name: "Claude Sonnet",
		api: CLAUDE_CODE_API,
		provider: CLAUDE_CODE_PROVIDER_ID,
		baseUrl: "",
		reasoning: true,
		thinkingLevelMap: CLAUDE_CODE_THINKING_MAP,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 128_000,
	},
	{
		id: "haiku",
		name: "Claude Haiku",
		api: CLAUDE_CODE_API,
		provider: CLAUDE_CODE_PROVIDER_ID,
		baseUrl: "",
		reasoning: true,
		thinkingLevelMap: CLAUDE_CODE_THINKING_MAP,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 64_000,
	},
];

export interface ClaudeCodeProviderHooks {
	/** When true (`saturn auth check`), `check()` verifies sign-in via the SDK's `accountInfo()`. */
	verifySignInOnCheck?: boolean;
	/** Optional SDK query override for unit tests. */
	queryFn?: ClaudeQueryFn;
	/** Returns whether a request belongs to the active main conversation session (vs compaction/summary). */
	isMainSessionRequest?: (options: SimpleStreamOptions | undefined) => boolean;
	/** Runtime callbacks provided by the extension (session linking, live tool widget, permission dialog). */
	getCallbacks?: () => ClaudeTurnCallbacks;
	/** Called when `supportedModels()` expands or refines the available Claude Code models. */
	onModelsChanged?: () => void;
}

export interface ClaudeCodeProviderHandle {
	provider: Provider<"claude-code">;
	updateSupportedModels: (reported: readonly ModelInfo[]) => boolean;
}

/** Creates the `claude-code` native provider. Never reads, copies, stores, or passes Claude credentials. */
export function createClaudeCodeProviderHandle(hooks: ClaudeCodeProviderHooks = {}): ClaudeCodeProviderHandle {
	let models: readonly Model<"claude-code">[] = DEFAULT_CLAUDE_CODE_MODELS;
	let verifiedSignIn: Promise<boolean> | undefined;

	const updateSupportedModels = (reported: readonly ModelInfo[]): boolean => {
		const merged = mergeSupportedModels(models, reported);
		if (!merged.changed) return false;
		models = merged.models;
		hooks.onModelsChanged?.();
		return true;
	};

	const checkSignedIn = (signal?: AbortSignal): Promise<boolean> => {
		if (!verifiedSignIn) {
			verifiedSignIn = loadClaudeCodeSdkRunner()
				.then(({ probeClaudeSdk }) => probeClaudeSdk({ signal, queryFn: hooks.queryFn }))
				.then((status) => {
					if (status.kind === "signed_in" || status.kind === "signed_out") {
						updateSupportedModels(status.models);
					}
					return status.kind === "signed_in";
				});
		}
		return verifiedSignIn;
	};

	const checkInstalled = async (signal?: AbortSignal): Promise<AuthCheck | undefined> => {
		if (!findClaudeExecutable()) return undefined;
		if (hooks.verifySignInOnCheck && !(await checkSignedIn(signal))) return undefined;
		return { type: "api_key", source: CLAUDE_CODE_PROVIDER_NAME };
	};

	const resolveInstalled = async (signal?: AbortSignal): Promise<AuthResult | undefined> => {
		if (!findClaudeExecutable()) return undefined;
		if (hooks.verifySignInOnCheck && !(await checkSignedIn(signal))) return undefined;
		// Never expose or invent an API key or OAuth token: Claude Code uses its own sign-in.
		return { auth: {}, source: CLAUDE_CODE_PROVIDER_NAME };
	};

	const runStream = (model: Model<"claude-code">, context: TranscriptContext, options?: SimpleStreamOptions) => {
		const stream = createAssistantMessageEventStream();
		const callbacks = hooks.getCallbacks?.() ?? {};
		const isMainSessionTurn = hooks.isMainSessionRequest ? hooks.isMainSessionRequest(options) : false;
		const mergedCallbacks: ClaudeTurnCallbacks = {
			...callbacks,
			...(hooks.queryFn && !callbacks.queryFn ? { queryFn: hooks.queryFn } : {}),
			onProbeResult: (result) => {
				if (result.kind === "signed_in" || result.kind === "signed_out") {
					updateSupportedModels(result.models);
				}
				callbacks.onProbeResult?.(result);
			},
		};

		// Load @anthropic-ai/claude-agent-sdk lazily only when a Claude Code turn actually runs.
		void loadClaudeCodeSdkRunner()
			.then(({ runClaudeSdkTurnIntoStream }) =>
				runClaudeSdkTurnIntoStream(stream, model, context, options, mergedCallbacks, isMainSessionTurn),
			)
			.catch((error) => {
				const message = error instanceof Error ? error.message : String(error);
				stream.push({
					type: "error",
					reason: "error",
					error: {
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
						stopReason: "error",
						errorMessage: formatClaudeError({ rawMessage: message, modelId: model.id }),
						timestamp: Date.now(),
					},
				});
				stream.end();
			});

		return stream;
	};

	const provider: Provider<"claude-code"> = {
		id: CLAUDE_CODE_PROVIDER_ID,
		name: CLAUDE_CODE_PROVIDER_NAME,
		auth: {
			apiKey: {
				name: "Claude Code sign-in (run `claude`)",
				check: ({ signal }) => checkInstalled(signal),
				resolve: ({ signal }) => resolveInstalled(signal),
			},
		},
		getModels: () => models,
		getDefaultModelId: () => "sonnet",
		chatApis: [CLAUDE_CODE_API],
		stream: (model, context, options) => runStream(model, context, options as SimpleStreamOptions | undefined),
		streamSimple: (model, context, options) => runStream(model, context, options),
	};

	return { provider, updateSupportedModels };
}

/** Creates the `claude-code` native provider. Never reads, copies, stores, or passes Claude credentials. */
export function createClaudeCodeProvider(hooks: ClaudeCodeProviderHooks = {}): Provider<"claude-code"> {
	return createClaudeCodeProviderHandle(hooks).provider;
}
