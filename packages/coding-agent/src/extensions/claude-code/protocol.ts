// Parses and builds Claude Code's stream-json protocol, tool activity display, permission payloads, and plain errors.

import type { ImageContent, Usage } from "@earendil-works/pi-ai";

export interface RawUsage {
	input_tokens?: number;
	output_tokens?: number;
	cache_read_input_tokens?: number;
	cache_creation_input_tokens?: number;
}

export interface RawModelUsage {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadInputTokens?: number;
	cacheCreationInputTokens?: number;
	contextWindow?: number;
}

export type RawAssistantBlock =
	| { kind: "text"; text: string }
	| { kind: "thinking"; thinking: string }
	| { kind: "tool_use"; id: string; name: string; input?: Record<string, unknown> };

export interface RawToolResult {
	toolUseId: string;
	isError: boolean;
}

export interface PermissionDenial {
	toolName: string;
	toolUseId?: string;
	input?: Record<string, unknown>;
}

export type RawStreamEvent =
	| { kind: "message_start"; model?: string; usage?: RawUsage }
	| { kind: "message_delta"; stopReason?: string; usage?: RawUsage }
	| { kind: "content_block_start"; index: number; block: RawStreamBlockStart }
	| { kind: "content_block_delta"; index: number; delta: RawStreamBlockDelta }
	| { kind: "content_block_stop"; index: number };

export type RawStreamBlockStart =
	| { kind: "text"; text: string }
	| { kind: "thinking"; thinking: string }
	| { kind: "tool_use"; id: string; name: string };

export type RawStreamBlockDelta =
	| { kind: "text_delta"; text: string }
	| { kind: "thinking_delta"; thinking: string }
	| { kind: "input_json_delta"; partialJson: string };

export type ClaudeStreamEvent =
	| { kind: "init"; sessionId?: string; model?: string; raw: Record<string, unknown> }
	| { kind: "stream_event"; parentToolUseId: string | null; event: RawStreamEvent; raw: Record<string, unknown> }
	| {
			kind: "assistant";
			parentToolUseId: string | null;
			model?: string;
			content: RawAssistantBlock[];
			usage?: RawUsage;
			error?: string;
			raw: Record<string, unknown>;
	  }
	| { kind: "user"; parentToolUseId: string | null; toolResults: RawToolResult[]; raw: Record<string, unknown> }
	| {
			kind: "result";
			sessionId?: string;
			isError: boolean;
			subtype?: string;
			resultText?: string;
			errors: string[];
			usage?: RawUsage;
			modelUsage?: Record<string, RawModelUsage>;
			permissionDenials: PermissionDenial[];
			raw: Record<string, unknown>;
	  }
	| {
			kind: "control_request";
			requestId: string;
			subtype: string;
			toolName?: string;
			input?: Record<string, unknown>;
			decisionReason?: string;
			blockedPath?: string;
			raw: Record<string, unknown>;
	  }
	| { kind: "rate_limit"; resetsAt?: number; status?: string; raw: Record<string, unknown> }
	| { kind: "other"; raw: Record<string, unknown> };

export type ToolActivityStatus = "running" | "ok" | "failed";

export interface ToolActivity {
	id: string;
	name: string;
	target: string;
	status: ToolActivityStatus;
}

export interface PermissionRequest {
	requestId: string;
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

type UserInputBlock =
	| { type: "text"; text: string }
	| { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/** Builds a Claude Code stream-json user message line with optional base64 images. */
export function buildUserInputLine(text: string, images: readonly ImageContent[] = []): string {
	let content: string | UserInputBlock[];
	if (images.length === 0) {
		content = text;
	} else {
		const blocks: UserInputBlock[] = images.map((image) => ({
			type: "image",
			source: { type: "base64", media_type: image.mimeType, data: image.data },
		}));
		if (text) blocks.push({ type: "text", text });
		content = blocks;
	}
	return `${JSON.stringify({
		type: "user",
		message: { role: "user", content },
		parent_tool_use_id: null,
	})}\n`;
}

/** Builds a Claude Code stream-json control_response line for a `can_use_tool` request. */
export function buildControlResponseLine(requestId: string, decision: PermissionDecision): string {
	const response =
		decision.kind === "allow"
			? { behavior: "allow", updatedInput: decision.updatedInput }
			: { behavior: "deny", message: decision.message };
	return `${JSON.stringify({
		type: "control_response",
		response: { subtype: "success", request_id: requestId, response },
	})}\n`;
}

/** Builds an error control_response for control_request subtypes Saturn does not handle. */
export function buildControlErrorLine(requestId: string, error: string): string {
	return `${JSON.stringify({
		type: "control_response",
		response: { subtype: "error", request_id: requestId, error },
	})}\n`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
}

function parseRawUsage(value: unknown): RawUsage | undefined {
	const obj = asRecord(value);
	if (!obj) return undefined;
	const usage: RawUsage = {
		...(asNonNegativeInt(obj.input_tokens) !== undefined ? { input_tokens: asNonNegativeInt(obj.input_tokens) } : {}),
		...(asNonNegativeInt(obj.output_tokens) !== undefined
			? { output_tokens: asNonNegativeInt(obj.output_tokens) }
			: {}),
		...(asNonNegativeInt(obj.cache_read_input_tokens) !== undefined
			? { cache_read_input_tokens: asNonNegativeInt(obj.cache_read_input_tokens) }
			: {}),
		...(asNonNegativeInt(obj.cache_creation_input_tokens) !== undefined
			? { cache_creation_input_tokens: asNonNegativeInt(obj.cache_creation_input_tokens) }
			: {}),
	};
	return Object.keys(usage).length > 0 ? usage : undefined;
}

function parseModelUsage(value: unknown): Record<string, RawModelUsage> | undefined {
	const obj = asRecord(value);
	if (!obj) return undefined;
	const entries: Record<string, RawModelUsage> = {};
	for (const [key, entry] of Object.entries(obj)) {
		const record = asRecord(entry);
		if (!record) continue;
		entries[key] = {
			...(asNonNegativeInt(record.inputTokens) !== undefined
				? { inputTokens: asNonNegativeInt(record.inputTokens) }
				: {}),
			...(asNonNegativeInt(record.outputTokens) !== undefined
				? { outputTokens: asNonNegativeInt(record.outputTokens) }
				: {}),
			...(asNonNegativeInt(record.cacheReadInputTokens) !== undefined
				? { cacheReadInputTokens: asNonNegativeInt(record.cacheReadInputTokens) }
				: {}),
			...(asNonNegativeInt(record.cacheCreationInputTokens) !== undefined
				? { cacheCreationInputTokens: asNonNegativeInt(record.cacheCreationInputTokens) }
				: {}),
			...(asNonNegativeInt(record.contextWindow) !== undefined
				? { contextWindow: asNonNegativeInt(record.contextWindow) }
				: {}),
		};
	}
	return Object.keys(entries).length > 0 ? entries : undefined;
}

function parseRawStreamEvent(value: unknown): RawStreamEvent | undefined {
	const event = asRecord(value);
	if (!event) return undefined;
	const type = asString(event.type);
	if (type === "message_start") {
		const message = asRecord(event.message);
		return {
			kind: "message_start",
			model: asString(message?.model),
			usage: parseRawUsage(message?.usage),
		};
	}
	if (type === "message_delta") {
		const delta = asRecord(event.delta);
		return {
			kind: "message_delta",
			stopReason: asString(delta?.stop_reason),
			usage: parseRawUsage(event.usage),
		};
	}
	if (type === "content_block_start") {
		const index = asNonNegativeInt(event.index);
		const block = asRecord(event.content_block);
		if (index === undefined || !block) return undefined;
		const blockType = asString(block.type);
		if (blockType === "text") {
			return { kind: "content_block_start", index, block: { kind: "text", text: asString(block.text) ?? "" } };
		}
		if (blockType === "thinking") {
			return {
				kind: "content_block_start",
				index,
				block: { kind: "thinking", thinking: asString(block.thinking) ?? "" },
			};
		}
		if (blockType === "tool_use") {
			const id = asString(block.id);
			const name = asString(block.name);
			if (!id || !name) return undefined;
			return { kind: "content_block_start", index, block: { kind: "tool_use", id, name } };
		}
		return undefined;
	}
	if (type === "content_block_delta") {
		const index = asNonNegativeInt(event.index);
		const delta = asRecord(event.delta);
		if (index === undefined || !delta) return undefined;
		const deltaType = asString(delta.type);
		if (deltaType === "text_delta" && typeof delta.text === "string") {
			return { kind: "content_block_delta", index, delta: { kind: "text_delta", text: delta.text } };
		}
		if (deltaType === "thinking_delta" && typeof delta.thinking === "string") {
			return { kind: "content_block_delta", index, delta: { kind: "thinking_delta", thinking: delta.thinking } };
		}
		if (deltaType === "input_json_delta" && typeof delta.partial_json === "string") {
			return {
				kind: "content_block_delta",
				index,
				delta: { kind: "input_json_delta", partialJson: delta.partial_json },
			};
		}
		return undefined;
	}
	if (type === "content_block_stop") {
		const index = asNonNegativeInt(event.index);
		if (index === undefined) return undefined;
		return { kind: "content_block_stop", index };
	}
	return undefined;
}

function parseAssistantBlocks(content: unknown): RawAssistantBlock[] {
	if (!Array.isArray(content)) return [];
	const blocks: RawAssistantBlock[] = [];
	for (const item of content) {
		const block = asRecord(item);
		if (!block) continue;
		const type = asString(block.type);
		if (type === "text" && typeof block.text === "string") {
			blocks.push({ kind: "text", text: block.text });
		} else if (type === "thinking" && typeof block.thinking === "string") {
			blocks.push({ kind: "thinking", thinking: block.thinking });
		} else if (type === "tool_use") {
			const id = asString(block.id);
			const name = asString(block.name);
			if (id && name) {
				blocks.push({ kind: "tool_use", id, name, input: asRecord(block.input) });
			}
		}
	}
	return blocks;
}

function parseToolResults(content: unknown): RawToolResult[] {
	if (!Array.isArray(content)) return [];
	const results: RawToolResult[] = [];
	for (const item of content) {
		const block = asRecord(item);
		if (!block || asString(block.type) !== "tool_result") continue;
		const toolUseId = asString(block.tool_use_id);
		if (!toolUseId) continue;
		results.push({ toolUseId, isError: block.is_error === true });
	}
	return results;
}

function parsePermissionDenials(value: unknown): PermissionDenial[] {
	if (!Array.isArray(value)) return [];
	const denials: PermissionDenial[] = [];
	for (const item of value) {
		const record = asRecord(item);
		if (!record) continue;
		const toolName = asString(record.tool_name) ?? asString(record.toolName);
		if (!toolName) continue;
		denials.push({
			toolName,
			toolUseId: asString(record.tool_use_id) ?? asString(record.toolUseId),
			input: asRecord(record.tool_input) ?? asRecord(record.input),
		});
	}
	return denials;
}

function parseResetsAt(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return value > 1e12 ? value : value * 1000;
	}
	if (typeof value === "string" && value.trim()) {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

function extractRateLimitInfo(raw: Record<string, unknown>): { resetsAt?: number; status?: string } {
	const info = asRecord(raw.rate_limit_info);
	if (!info) return {};
	let resetsAt = parseResetsAt(info.resetsAt ?? info.resets_at);
	let status = asString(info.status);
	const unified = asRecord(info.unifiedWindows);
	if (unified) {
		for (const windowEntry of Object.values(unified)) {
			const win = asRecord(windowEntry);
			if (!win) continue;
			const winStatus = asString(win.status);
			const winReset = parseResetsAt(win.resetsAt ?? win.resets_at);
			if (winStatus === "rejected" || (typeof win.utilization === "number" && win.utilization >= 1)) {
				status = "rejected";
				if (winReset !== undefined) resetsAt = winReset;
				break;
			}
			if (resetsAt === undefined && winReset !== undefined) resetsAt = winReset;
		}
	}
	return { resetsAt, status };
}

/** Parses one line from `claude --output-format stream-json`. Returns undefined for empty or malformed lines. */
export function parseStreamLine(line: string): ClaudeStreamEvent | undefined {
	const trimmed = line.trim();
	if (!trimmed) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return undefined;
	}
	const raw = asRecord(parsed);
	if (!raw) return undefined;
	const type = asString(raw.type);

	if (type === "system" && asString(raw.subtype) === "init") {
		return { kind: "init", sessionId: asString(raw.session_id), model: asString(raw.model), raw };
	}

	if (type === "stream_event") {
		const event = parseRawStreamEvent(raw.event);
		if (!event) return { kind: "other", raw };
		return { kind: "stream_event", parentToolUseId: asString(raw.parent_tool_use_id) ?? null, event, raw };
	}

	if (type === "assistant") {
		const message = asRecord(raw.message);
		return {
			kind: "assistant",
			parentToolUseId: asString(raw.parent_tool_use_id) ?? null,
			model: asString(message?.model),
			content: parseAssistantBlocks(message?.content),
			usage: parseRawUsage(message?.usage),
			error: asString(raw.error),
			raw,
		};
	}

	if (type === "user") {
		const message = asRecord(raw.message);
		return {
			kind: "user",
			parentToolUseId: asString(raw.parent_tool_use_id) ?? null,
			toolResults: parseToolResults(message?.content),
			raw,
		};
	}

	if (type === "result") {
		const errors = Array.isArray(raw.errors)
			? raw.errors.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
			: [];
		return {
			kind: "result",
			sessionId: asString(raw.session_id),
			isError: raw.is_error === true,
			subtype: asString(raw.subtype),
			resultText: asString(raw.result),
			errors,
			usage: parseRawUsage(raw.usage),
			modelUsage: parseModelUsage(raw.modelUsage),
			permissionDenials: parsePermissionDenials(raw.permission_denials),
			raw,
		};
	}

	if (type === "control_request") {
		const requestId = asString(raw.request_id);
		const request = asRecord(raw.request);
		const subtype = asString(request?.subtype);
		if (!requestId || !subtype) return { kind: "other", raw };
		return {
			kind: "control_request",
			requestId,
			subtype,
			toolName: asString(request?.tool_name),
			input: asRecord(request?.input),
			decisionReason: asString(request?.decision_reason) ?? asString(request?.reason),
			blockedPath: asString(request?.blocked_path),
			raw,
		};
	}

	if (type === "rate_limit_event") {
		const { resetsAt, status } = extractRateLimitInfo(raw);
		return { kind: "rate_limit", resetsAt, status, raw };
	}

	return { kind: "other", raw };
}

function compactSingleLine(value: string, maxLength: number): string {
	const cleaned = value
		.replace(/[\r\n\t]+/gu, " ")
		.replace(/ +/gu, " ")
		.trim();
	if (cleaned.length <= maxLength) return cleaned;
	return `${cleaned.slice(0, maxLength - 3)}...`;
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

/** Converts Claude Code token usage to Saturn's Usage shape with zero money cost (plan billing). */
export function buildPlanUsage(usage: RawUsage | undefined, modelUsage?: Record<string, RawModelUsage>): Usage {
	let input = usage?.input_tokens ?? 0;
	let output = usage?.output_tokens ?? 0;
	let cacheRead = usage?.cache_read_input_tokens ?? 0;
	let cacheWrite = usage?.cache_creation_input_tokens ?? 0;

	if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && modelUsage) {
		for (const entry of Object.values(modelUsage)) {
			input += entry.inputTokens ?? 0;
			output += entry.outputTokens ?? 0;
			cacheRead += entry.cacheReadInputTokens ?? 0;
			cacheWrite += entry.cacheCreationInputTokens ?? 0;
		}
	}

	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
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

/** Detects whether an error from `claude --resume` indicates the Claude Code session cannot be resumed. */
export function isSessionNotFoundError(text: string): boolean {
	return /no conversation found|session(?:\s+id)?\s+(?:not found|does not exist)|could not find session/iu.test(text);
}

/** Converts Claude Code errors into one plain sentence without jargon or em dashes. */
export function formatClaudeError(params: {
	rawMessage?: string;
	stderr?: string;
	modelId: string;
	resetsAtMs?: number;
	exitCode?: number | null;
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
			.find((line) => line.length > 0 && !/^error:?$/iu.test(line));
		if (firstLine) {
			const clipped = compactSingleLine(firstLine, 200);
			return /[.!?]$/u.test(clipped) ? clipped : `${clipped}.`;
		}
	}

	return ENDED_EARLY_ERROR;
}
