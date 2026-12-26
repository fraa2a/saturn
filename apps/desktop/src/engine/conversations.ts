/** Saved conversations: the same session files the terminal's Saturn writes and resumes. */

import { type FSWatcher, watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, type SessionInfo, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ConversationHistory, ConversationSummary } from "../shared/api.ts";
import { splitSkills } from "../shared/skills.ts";

const SEARCH_TEXT_LENGTH = 4000;
const TITLE_LENGTH = 80;
/** An agent at work writes many times a second. */
const SETTLE_MS = 400;

export async function listConversations(): Promise<ConversationSummary[]> {
	const sessions = await SessionManager.listAll();
	return sessions.filter((session) => session.messageCount > 0).map(summarize);
}

export function readConversation(path: string): ConversationHistory {
	const session = SessionManager.open(path);
	return { entries: session.getEntries(), leafId: session.getLeafId() };
}

/** Calls back when a conversation is added, changed or removed, also by a Saturn in a terminal. */
export async function watchConversations(onChange: () => void): Promise<FSWatcher> {
	const folder = join(getAgentDir(), "sessions");
	await mkdir(folder, { recursive: true });
	let timer: NodeJS.Timeout | undefined;
	return watch(folder, { recursive: true }, () => {
		if (timer) return;
		timer = setTimeout(() => {
			timer = undefined;
			onChange();
		}, SETTLE_MS);
	});
}

function summarize(session: SessionInfo): ConversationSummary {
	return {
		path: session.path,
		cwd: session.cwd,
		title: session.name ?? titleOf(session.firstMessage),
		text: session.allMessagesText.slice(0, SEARCH_TEXT_LENGTH),
		modified: session.modified.getTime(),
	};
}

/** The first line of a first message, with the names of the skills it invokes. */
function titleOf(message: string): string {
	const { skills, text } = splitSkills(message);
	const line = [...skills.map((name) => `$${name}`), text.trim().split("\n", 1)[0]!.trim()].join(" ").trim();
	return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH).trimEnd()}...` : line;
}
