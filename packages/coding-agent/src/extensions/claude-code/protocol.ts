// Formats Claude Code SDK tool activity, permissions, usage, models, sign-in status, and plain errors.

import type { AccountInfo, ModelInfo, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Model, ThinkingLevelMap, Usage } from "@earendil-works/pi-ai";

export interface RawUsage {
	input_tokens?: number | null;
	output_tokens?: number | null;
	cache_read_input_tokens?: number | null;
	cache_creation_input_tokens?: number | null;
}

export interface RawModelUsage {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadInputTokens?: number;
	cacheCreationInputTokens?: number;
	contextWindow?: number;
}

export interface PermissionDenial {
	toolName: string;
	toolUseId?: string;
	input?: Record<string, unknown>;
}

export type ToolActivityStatus = "running" | "ok" | "failed";

export interface ToolActivity {
	id: string;
	name: string;
	target: string;
	status: ToolActivityStatus;
}

export interface PermissionRequest {
	toolName: string;
	input: Record<string, unknown>;
	decisionReason?: string;
	blockedPath?: string;
}

export type PermissionDecision =
	| { kind: "allow"; updatedInput: Record<string, unknown> }
	| { kind: "deny"; message: string };

export const NOT_INSTALLED_ERROR = "Claude Code is not installed or not on PATH.";
export const NOT_SIGNED_IN_ERROR = "Claude Code is not signed in: sign in by running `claude`.";
export const ENDED_EARLY_ERROR = "Claude Code ended before finishing the response.";

const MAX_TARGET_LENGTH = 80;

const DEFAULT_THINKING_MAP: ThinkingLevelMap = {
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

function compactSingleLine(value: string, maxLength: number): string {
	const cleaned = value
		.replace(/[\r\n\t]+/gu, " ")
		.replace(/ +/gu, " ")
		.trim();
	if (cleaned.length <= maxLength) return cleaned;
	return `${cleaned.slice(0, maxLength - 3)}...`;
}

/**
 * Determines whether Claude Code is signed in from `Query.accountInfo()`.
 * Follows T3 Code's rule: only `tokenSource === "none"` on firstParty without an API key or account disproves sign-in.
 */
export function isClaudeAccountSignedIn(account: AccountInfo | undefined): boolean {
	if (!account) return true;
	if (account.apiProvider !== undefined && account.apiProvider !== "firstParty") return true;
	if (account.tokenSource !== "none") return true;
	const hasApiKey = Boolean(account.apiKeySource) && account.apiKeySource !== "none";
	return Boolean(hasApiKey || account.email || account.subscriptionType);
}

function buildThinkingMap(levels: ModelInfo["supportedEffortLevels"]): ThinkingLevelMap {
	if (!levels || levels.length === 0) return DEFAULT_THINKING_MAP;
	const supported = new Set(levels);
	return {
		minimal: null,
		low: supported.has("low") ? "low" : null,
		medium: supported.has("medium") ? "medium" : null,
		high: supported.has("high") ? "high" : null,
		xhigh: supported.has("xhigh") ? "xhigh" : null,
		max: supported.has("max") ? "max" : null,
	};
}

function sameThinkingMap(a: ThinkingLevelMap | undefined, b: ThinkingLevelMap | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.minimal === b.minimal &&
		a.low === b.low &&
		a.medium === b.medium &&
		a.high === b.high &&
		a.xhigh === b.xhigh &&
		a.max === b.max
	);
}

/** Merges models reported by `Query.supportedModels()` into the base Claude Code aliases (`opus`, `sonnet`, `haiku`). */
export function mergeSupportedModels(
	baseModels: readonly Model<"claude-code">[],
	reported: readonly ModelInfo[],
): { models: readonly Model<"claude-code">[]; changed: boolean } {
	if (reported.length === 0) return { models: baseModels, changed: false };
	const result = baseModels.map((model) => ({ ...model }));
	const indexById = new Map<string, number>();
	for (let i = 0; i < result.length; i++) {
		indexById.set(result[i]!.id.toLowerCase(), i);
	}
	let changed = false;

	for (const item of reported) {
		const id = item.value.trim();
		if (!id) continue;
		const key = id.toLowerCase();
		if (key === "default") continue;

		const existingIndex = indexById.get(key);
		if (existingIndex !== undefined) {
			const existing = result[existingIndex]!;
			const nextMap = item.supportedEffortLevels
				? buildThinkingMap(item.supportedEffortLevels)
				: existing.thinkingLevelMap;
			if (!sameThinkingMap(existing.thinkingLevelMap, nextMap)) {
				result[existingIndex] = { ...existing, thinkingLevelMap: nextMap };
				changed = true;
			}
			continue;
		}

		const displayName = item.displayName.trim() || id;
		const template = baseModels[0]!;
		result.push({
			id,
			name: displayName,
			api: template.api,
			provider: template.provider,
			baseUrl: "",
			reasoning: item.supportsEffort !== false,
			thinkingLevelMap: item.supportedEffortLevels
				? buildThinkingMap(item.supportedEffortLevels)
				: DEFAULT_THINKING_MAP,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: id.includes("[1m]") ? 1_000_000 : template.contextWindow,
			maxTokens: template.maxTokens,
		});
		indexById.set(key, result.length - 1);
		changed = true;
	}

	return { models: changed ? result : baseModels, changed };
}

/** Extracts a rate-limit reset timestamp in milliseconds from an SDK rate-limit event payload. */
export function extractRateLimitResetMs(info: SDKRateLimitInfo | undefined): number | undefined {
	if (!info) return undefined;
	const candidate = info.resetsAt ?? info.overageResetsAt;
	if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate <= 0) return undefined;
	return candidate > 1e12 ? candidate : candidate * 1000;
}

/** Extracts a short human-readable target (command, file path, pattern, or URL) from a Claude Code tool input. */
export function describeToolTarget(name: string, input: Record<string, unknown> | undefined): string {
	if (!input) return "";
	const lower = name.toLowerCase();
	const pick = (...keys: string[]): string | undefined => {
		for (const key of keys) {
			const value = input[key];
			if (typeof value === "string" && value.trim()) return compactSingleLine(value, MAX_TARGET_LENGTH);
		}
		return undefined;
	};

	if (lower === "bash" || lower === "powershell" || lower === "shell") {
		return pick("command", "description") ?? "";
	}
	if (lower === "read" || lower === "edit" || lower === "write" || lower === "multiedit" || lower === "notebookedit") {
		return pick("file_path", "path", "notebook_path") ?? "";
	}
	if (lower === "grep" || lower === "glob") {
		const pattern = pick("pattern");
		const path = pick("path");
		if (pattern && path) return compactSingleLine(`${pattern} in ${path}`, MAX_TARGET_LENGTH);
		return pattern ?? path ?? "";
	}
	if (lower === "webfetch") return pick("url") ?? "";
	if (lower === "websearch") return pick("query") ?? "";
	if (lower === "agent" || lower === "task") return pick("description", "prompt") ?? "";

	return pick("file_path", "path", "command", "pattern", "url", "query", "description") ?? "";
}

/** Formats one tool activity entry into a compact single line. */
export function formatToolActivityLine(activity: ToolActivity): string {
	const statusLabel = activity.status === "running" ? "running" : activity.status;
	const target = activity.target ? ` ${activity.target}` : "";
	return `${activity.name}${target} (${statusLabel})`;
}

/** Formats completed tool activities for session history so later models know what Claude Code did. */
export function formatToolActivitySummary(activities: readonly ToolActivity[]): string {
	const lines = activities.map((activity) => `- ${formatToolActivityLine(activity)}`);
	return `Claude Code tools:\n${lines.join("\n")}`;
}

/** Formats a Claude Code permission prompt for Saturn's Allow/Deny dialog. */
export function formatPermissionPrompt(request: PermissionRequest): string {
	const target = describeToolTarget(request.toolName, request.input);
	const header = target
		? `Claude Code wants to run ${request.toolName}: ${target}`
		: `Claude Code wants to run ${request.toolName}`;
	const parts = [header];
	if (request.blockedPath) parts.push(`Path: ${request.blockedPath}`);
	if (request.decisionReason) parts.push(compactSingleLine(request.decisionReason, 160));
	return parts.join("\n");
}

/** Formats automatic permission refusals from Claude Code with what to change in Claude Code. */
export function formatPermissionDenials(denials: readonly PermissionDenial[]): string {
	if (denials.length === 0) return "";
	const names = denials.map((denial) => {
		const target = describeToolTarget(denial.toolName, denial.input);
		return target ? `${denial.toolName} (${target})` : denial.toolName;
	});
	return `Claude Code refused ${names.join(", ")}. Adjust permissions in Claude Code with /permissions or ~/.claude/settings.json.`;
}

function safeCount(value: number | null | undefined): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

/**
 * Converts Claude Code token usage to Saturn's Usage shape with zero money cost (plan billing). `turn` adds up every model
 * call of the turn; Saturn reads the size of the context from `totalTokens`, so that comes from the last call alone.
 */
export function buildPlanUsage(
	turn: RawUsage | undefined,
	lastCall: RawUsage | undefined,
	modelUsage?: Record<string, RawModelUsage>,
): Usage {
	let input = safeCount(turn?.input_tokens);
	let output = safeCount(turn?.output_tokens);
	let cacheRead = safeCount(turn?.cache_read_input_tokens);
	let cacheWrite = safeCount(turn?.cache_creation_input_tokens);

	if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && modelUsage) {
		for (const entry of Object.values(modelUsage)) {
			input += safeCount(entry.inputTokens);
			output += safeCount(entry.outputTokens);
			cacheRead += safeCount(entry.cacheReadInputTokens);
			cacheWrite += safeCount(entry.cacheCreationInputTokens);
		}
	}

	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: lastCall ? countTokens(lastCall) : input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function countTokens(usage: RawUsage): number {
	return (
		safeCount(usage.input_tokens) +
		safeCount(usage.output_tokens) +
		safeCount(usage.cache_read_input_tokens) +
		safeCount(usage.cache_creation_input_tokens)
	);
}

function formatResetTime(resetsAtMs: number): string {
	const date = new Date(resetsAtMs);
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	const now = new Date();
	if (date.toDateString() === now.toDateString()) {
		return `${hours}:${minutes}`;
	}
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day} ${hours}:${minutes}`;
}

/** Extracts an inline reset time mentioned in Claude Code's rate-limit error text when no timestamp was sent. */
function extractInlineResetTime(text: string): string | undefined {
	const match = /resets?\s+(?:at\s+)?([A-Za-z0-9:., /-]{2,40})/iu.exec(text);
	if (!match?.[1]) return undefined;
	return match[1].replace(/[.)\s]+$/u, "").trim() || undefined;
}

/** Detects whether an error from resuming a Claude Code session means the session cannot be resumed. */
export function isSessionNotFoundError(text: string): boolean {
	return /no conversation found|session(?:\s+id)?\s+(?:not found|does not exist)|could not find session/iu.test(text);
}

/** Converts Claude Code errors into one plain sentence without jargon or em dashes. */
export function formatClaudeError(params: {
	rawMessage?: string;
	stderr?: string;
	modelId: string;
	resetsAtMs?: number;
	missing?: boolean;
}): string {
	if (params.missing) return NOT_INSTALLED_ERROR;
	const combined = [params.rawMessage, params.stderr].filter(Boolean).join("\n").trim();

	if (
		/not logged in|please log in|please sign in|authentication_failed|invalid api key|run `claude` to log in|login required|unauthorized/iu.test(
			combined,
		)
	) {
		return NOT_SIGNED_IN_ERROR;
	}

	if (/rate[_ ]?limit|usage limit|hit your (?:session |weekly )?limit|quota|too many requests|429/iu.test(combined)) {
		const resetLabel =
			params.resetsAtMs !== undefined ? formatResetTime(params.resetsAtMs) : extractInlineResetTime(combined);
		return resetLabel
			? `Claude Code usage limit reached; resets at ${resetLabel}.`
			: "Claude Code usage limit reached.";
	}

	if (
		/model[^.\n]*not (?:found|available|supported)|unknown model|invalid model|not_found_error.*model|does not have access to model/iu.test(
			combined,
		)
	) {
		return `Model "${params.modelId}" is not available in Claude Code.`;
	}

	if (combined) {
		const firstLine = combined
			.split(/\r?\n/u)
			.map((line) => line.replace(/[\u2013\u2014]/gu, "-").trim())
			.find(
				(line) =>
					line.length > 0 &&
					!/^error:?$/iu.test(line) &&
					!/^claude code process exited with (?:code|signal)\b/iu.test(line),
			);
		if (firstLine) {
			const clipped = compactSingleLine(firstLine, 200);
			return /[.!?]$/u.test(clipped) ? clipped : `${clipped}.`;
		}
	}

	return ENDED_EARLY_ERROR;
}
