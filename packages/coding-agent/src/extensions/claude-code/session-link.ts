// Links Saturn session branches to Claude Code sessions and decides whether to resume or start fresh with context.

import { randomUUID } from "node:crypto";
import { contentText, type ImageContent, type Message, type TranscriptContext } from "@earendil-works/pi-ai";
import { serializeConversation } from "../../core/compaction/utils.ts";
import type { CustomEntry, SessionEntry } from "../../core/session-manager.ts";

export const SESSION_LINK_ENTRY_TYPE = "claude-code-session";
export const TOOLS_MESSAGE_TYPE = "claude-code-tools";

export interface ClaudeCodeSessionLink {
	claudeSessionId: string;
	/** Claude Code SDK assistant message UUID for `resumeSessionAt` when continuing this turn. */
	assistantMessageUuid?: string;
	saturnSessionId: string;
	cwd: string;
	assistantEntryId?: string;
	toolsEntryId?: string;
	status: "completed" | "aborted" | "error";
	modelId: string;
}

export type ClaudeSessionAction =
	| {
			kind: "resume";
			claudeSessionId: string;
			resumeSessionAt?: string;
			userText: string;
			images: ImageContent[];
			/** Built in case `resume` fails because the Claude session no longer exists on disk. */
			fallbackPromptText: string;
	  }
	| {
			kind: "new";
			claudeSessionId: string;
			promptText: string;
			images: ImageContent[];
			hasPriorContext: boolean;
	  };

function readLinkData(entry: SessionEntry): ClaudeCodeSessionLink | undefined {
	if (entry.type !== "custom" || entry.customType !== SESSION_LINK_ENTRY_TYPE) return undefined;
	const data = (entry as CustomEntry<unknown>).data;
	if (typeof data !== "object" || data === null) return undefined;
	const record = data as Record<string, unknown>;
	if (
		typeof record.claudeSessionId !== "string" ||
		typeof record.saturnSessionId !== "string" ||
		typeof record.cwd !== "string" ||
		typeof record.modelId !== "string" ||
		(record.status !== "completed" && record.status !== "aborted" && record.status !== "error")
	) {
		return undefined;
	}
	return {
		claudeSessionId: record.claudeSessionId,
		...(typeof record.assistantMessageUuid === "string" ? { assistantMessageUuid: record.assistantMessageUuid } : {}),
		saturnSessionId: record.saturnSessionId,
		cwd: record.cwd,
		...(typeof record.assistantEntryId === "string" ? { assistantEntryId: record.assistantEntryId } : {}),
		...(typeof record.toolsEntryId === "string" ? { toolsEntryId: record.toolsEntryId } : {}),
		status: record.status,
		modelId: record.modelId,
	};
}

/** Extracts text and images from the latest user turn, plus any earlier conversation messages. */
export function splitTranscriptForClaude(
	transcript: TranscriptContext,
	trailingUserCount?: number,
): {
	priorMessages: Message[];
	currentText: string;
	currentImages: ImageContent[];
} {
	const conversation = transcript.messages.filter((message) => message.role !== "system");
	if (conversation.length === 0) {
		return { priorMessages: [], currentText: "", currentImages: [] };
	}

	// Collect trailing real user messages as the current turn. When the caller knows how many
	// trailing `message` (role: "user") entries belong to the new prompt, stop there so an earlier
	// `custom_message` (which convertToLlm also projects as role: "user") stays in priorMessages.
	let splitIndex = conversation.length;
	let remaining = trailingUserCount;
	while (splitIndex > 0 && conversation[splitIndex - 1]?.role === "user") {
		if (remaining !== undefined && remaining <= 0) break;
		splitIndex--;
		if (remaining !== undefined) remaining--;
	}

	const priorMessages = conversation.slice(0, splitIndex);
	const currentUsers = conversation.slice(splitIndex);
	const textParts: string[] = [];
	const currentImages: ImageContent[] = [];

	for (const message of currentUsers) {
		if (message.role !== "user") continue;
		if (typeof message.content === "string") {
			if (message.content) textParts.push(message.content);
			continue;
		}
		const texts: string[] = [];
		for (const block of message.content) {
			if (block.type === "text" && block.text) texts.push(block.text);
			else if (block.type === "image") currentImages.push(block);
		}
		if (texts.length > 0) textParts.push(texts.join("\n"));
	}

	return {
		priorMessages,
		currentText: textParts.join("\n\n"),
		currentImages,
	};
}

/** Formats prior Saturn conversation turns as context for a fresh Claude Code session. */
export function formatHandoffPrompt(priorMessages: readonly Message[], currentText: string): string {
	if (priorMessages.length === 0) return currentText;
	const serialized = serializeConversation([...priorMessages]);
	if (!serialized.trim()) return currentText;
	const prefix = [
		"Earlier conversation in Saturn before this turn (for context only):",
		"<conversation>",
		serialized,
		"</conversation>",
	].join("\n");
	return currentText ? `${prefix}\n\nCurrent user request:\n${currentText}` : prefix;
}

/** Finds the latest valid Claude Code link on `branch` that can safely be resumed without history divergence. */
function findResumableLink(params: {
	branch: readonly SessionEntry[];
	allEntries: readonly SessionEntry[];
	saturnSessionId: string;
	cwd: string;
}): { link: ClaudeCodeSessionLink; linkEntryId: string } | undefined {
	const { branch, allEntries, saturnSessionId, cwd } = params;

	let latestLinkEntry: SessionEntry | undefined;
	let latestLink: ClaudeCodeSessionLink | undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const data = readLinkData(branch[i]!);
		if (data) {
			latestLinkEntry = branch[i];
			latestLink = data;
			break;
		}
	}
	if (!latestLinkEntry || !latestLink) return undefined;
	if (latestLink.status !== "completed" || !latestLink.assistantEntryId) return undefined;
	if (latestLink.saturnSessionId !== saturnSessionId) return undefined;
	if (latestLink.cwd !== cwd) return undefined;

	// Never resume a Claude Code session that was already continued or touched later on any branch
	// (for example after navigating back in `/tree` to an earlier turn).
	const linkGlobalIndex = allEntries.findIndex((entry) => entry.id === latestLinkEntry.id);
	if (linkGlobalIndex < 0) return undefined;
	for (let i = linkGlobalIndex + 1; i < allEntries.length; i++) {
		const laterLink = readLinkData(allEntries[i]!);
		if (laterLink && laterLink.claudeSessionId === latestLink.claudeSessionId) {
			return undefined;
		}
	}

	// Verify nothing on the current branch after the linked assistant turn altered the history
	// (no compaction, branch summary, context edit, other model response, or extra custom message).
	const assistantIndex = branch.findIndex((entry) => entry.id === latestLink.assistantEntryId);
	if (assistantIndex < 0) return undefined;

	let userMessageCount = 0;
	for (let i = assistantIndex + 1; i < branch.length; i++) {
		const entry = branch[i]!;
		if (entry.id === latestLinkEntry.id) continue;
		if (latestLink.toolsEntryId && entry.id === latestLink.toolsEntryId) continue;

		switch (entry.type) {
			case "model_change":
			case "thinking_level_change":
			case "label":
			case "session_info":
			case "usage":
			case "custom":
				continue;
			case "custom_message":
				if (entry.customType === TOOLS_MESSAGE_TYPE && userMessageCount === 0) continue;
				return undefined;
			case "message":
				if (entry.message.role === "user") {
					userMessageCount++;
					continue;
				}
				return undefined;
			case "compaction":
			case "branch_summary":
			case "context_edit":
				return undefined;
		}
	}

	if (userMessageCount === 0) return undefined;

	return { link: latestLink, linkEntryId: latestLinkEntry.id };
}

/** Counts consecutive user message entries at the tail of `branch`, ignoring non-message metadata. */
function countTrailingBranchUsers(branch: readonly SessionEntry[]): number | undefined {
	let count = 0;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i]!;
		switch (entry.type) {
			case "model_change":
			case "thinking_level_change":
			case "label":
			case "session_info":
			case "usage":
			case "custom":
				continue;
			case "message":
				if (entry.message.role === "user") {
					count++;
					continue;
				}
				return count > 0 ? count : undefined;
			default:
				return count > 0 ? count : undefined;
		}
	}
	return count > 0 ? count : undefined;
}

/** Decides whether the next Claude Code turn resumes the linked session or starts fresh with Saturn's context. */
export function resolveClaudeSessionAction(params: {
	branch: readonly SessionEntry[];
	allEntries: readonly SessionEntry[];
	saturnSessionId: string;
	cwd: string;
	transcript: TranscriptContext;
	newSessionId?: () => string;
}): ClaudeSessionAction {
	const trailingUsers = countTrailingBranchUsers(params.branch);
	const { priorMessages, currentText, currentImages } = splitTranscriptForClaude(params.transcript, trailingUsers);
	const resumable = findResumableLink(params);
	const fallbackPromptText = formatHandoffPrompt(priorMessages, currentText);

	if (resumable) {
		const userText = extractTrailingPromptFromBranch(params.branch, resumable.link.assistantEntryId!, currentText);
		return {
			kind: "resume",
			claudeSessionId: resumable.link.claudeSessionId,
			...(resumable.link.assistantMessageUuid ? { resumeSessionAt: resumable.link.assistantMessageUuid } : {}),
			userText,
			images: currentImages,
			fallbackPromptText,
		};
	}

	return {
		kind: "new",
		claudeSessionId: (params.newSessionId ?? randomUUID)(),
		promptText: fallbackPromptText,
		images: currentImages,
		hasPriorContext: priorMessages.length > 0,
	};
}

/**
 * Reads the new user prompt text directly from the branch entries after `assistantEntryId`, so a trailing
 * `claude-code-tools` custom message (which `convertToLlm` converts into a user role message) is never sent back to
 * the resumed Claude Code session.
 */
function extractTrailingPromptFromBranch(
	branch: readonly SessionEntry[],
	assistantEntryId: string,
	fallback: string,
): string {
	const assistantIndex = branch.findIndex((entry) => entry.id === assistantEntryId);
	if (assistantIndex < 0) return fallback;
	const parts: string[] = [];
	for (let i = assistantIndex + 1; i < branch.length; i++) {
		const entry = branch[i]!;
		if (entry.type !== "message" || entry.message.role !== "user") continue;
		const text = contentText(entry.message.content, "");
		if (text) parts.push(text);
	}
	return parts.length > 0 ? parts.join("\n\n") : fallback;
}
