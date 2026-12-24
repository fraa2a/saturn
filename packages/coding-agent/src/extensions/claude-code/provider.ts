// Native Pi Provider for running Claude models through the user's installed Claude Code CLI.

import type {
	AuthCheck,
	AuthResult,
	Model,
	Provider,
	SimpleStreamOptions,
	ThinkingLevelMap,
	TranscriptContext,
} from "@earendil-works/pi-ai";
import { findClaudeExecutable, probeClaudeAuth } from "./process.ts";
import { type ClaudeTurnCallbacks, streamClaudeCodeTurn } from "./runner.ts";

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

const CLAUDE_CODE_MODELS: readonly Model<"claude-code">[] = [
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
		contextWindow: 200_000,
		maxTokens: 64_000,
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
		contextWindow: 200_000,
		maxTokens: 64_000,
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
	/** When true (`saturn auth check`), `check()` verifies sign-in via `claude auth status --json`. */
	verifySignInOnCheck?: boolean;
	/** Returns whether a request belongs to the active main conversation session (vs compaction/summary). */
	isMainSessionRequest?: (options: SimpleStreamOptions | undefined) => boolean;
	/** Runtime callbacks provided by the extension (session linking, live tool widget, permission dialog). */
	getCallbacks?: () => ClaudeTurnCallbacks;
}

/** Creates the `claude-code` native provider. Never reads, copies, stores, or passes Claude credentials. */
export function createClaudeCodeProvider(hooks: ClaudeCodeProviderHooks = {}): Provider<"claude-code"> {
	let verifiedSignIn: Promise<boolean> | undefined;

	const checkSignedIn = (signal?: AbortSignal): Promise<boolean> => {
		if (!verifiedSignIn) {
			verifiedSignIn = probeClaudeAuth({ signal }).then((status) => status.kind === "signed_in");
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
		const callbacks = hooks.getCallbacks?.() ?? {};
		const isMainSessionTurn = hooks.isMainSessionRequest ? hooks.isMainSessionRequest(options) : false;
		return streamClaudeCodeTurn(model, context, options, callbacks, isMainSessionTurn);
	};

	return {
		id: CLAUDE_CODE_PROVIDER_ID,
		name: CLAUDE_CODE_PROVIDER_NAME,
		auth: {
			apiKey: {
				name: "Claude Code sign-in (run `claude`)",
				check: ({ signal }) => checkInstalled(signal),
				resolve: ({ signal }) => resolveInstalled(signal),
			},
		},
		getModels: () => CLAUDE_CODE_MODELS,
		getDefaultModelId: () => "sonnet",
		chatApis: [CLAUDE_CODE_API],
		stream: (model, context, options) => runStream(model, context, options as SimpleStreamOptions | undefined),
		streamSimple: (model, context, options) => runStream(model, context, options),
	};
}
