/** Takes an agent that keeps hitting the same error back to before it, with a note on what did not work. */

import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI, SessionBoundaryDraft } from "../../core/extensions/types.ts";
import { CLAUDE_CODE_PROVIDER_ID } from "../claude-code/provider.ts";
import { Attempts, formatNote, REPEATS } from "./attempts.ts";
import { findWorkerWorktree, restoreSnapshot, type Snapshot, takeSnapshot } from "./worktree.ts";

const NOTE_TYPE = "saturn-went-back";

interface NoteDetails {
	filesRestored: boolean;
}

export default function stuckAgentExtension(pi: ExtensionAPI): void {
	let attempts = new Attempts();
	/** Once per prompt: an agent that gets stuck again needs a person. */
	let hasGoneBack = false;
	let hasWarned = false;
	/** The worker's files after the last turn. */
	let files: Snapshot | undefined;

	const remember = async (cwd: string) => {
		const worktree = findWorkerWorktree(cwd);
		files = worktree ? await takeSnapshot(worktree).catch(() => undefined) : undefined;
	};

	pi.on("before_agent_start", async (_event, ctx) => {
		attempts = new Attempts();
		hasGoneBack = false;
		hasWarned = false;
		await remember(ctx.cwd);
	});

	// The entries before a compaction are gone from the conversation.
	pi.on("session_compact", () => {
		attempts = new Attempts();
	});

	pi.on("turn_end", async (event, ctx) => {
		if (event.outcome !== "completed" || event.message.role !== "assistant") return undefined;
		// Claude Code keeps the conversation itself: nothing can be taken back from it.
		if (event.message.provider === CLAUDE_CODE_PROVIDER_ID) return undefined;
		const entryIds = [event.messageEntryId, ...event.toolResultEntryIds];
		const stuck = attempts.add(event.message, event.toolResults, entryIds, files);
		if (!stuck) {
			if (files && event.toolResults.length > 0) await remember(ctx.cwd);
			return undefined;
		}
		if (hasGoneBack) {
			if (!hasWarned)
				ctx.ui.notify(`The agent hit the same error ${REPEATS} times again. It may need your help.`, "warning");
			hasWarned = true;
			return undefined;
		}
		hasGoneBack = true;
		const worktree = findWorkerWorktree(ctx.cwd);
		const before = stuck.filesBefore;
		const filesRestored = worktree && before ? await restoreSnapshot(worktree, before).catch(() => false) : false;
		attempts = new Attempts();
		await remember(ctx.cwd);
		const dropped = stuck.entryIds.map(
			(targetId): SessionBoundaryDraft => ({ type: "context_edit", targetId, replacement: null }),
		);
		const details: NoteDetails = { filesRestored };
		const content = formatNote(stuck, filesRestored);
		return {
			entries: [...dropped, { type: "custom_message", customType: NOTE_TYPE, content, display: true, details }],
			continue: true,
		};
	});

	pi.registerMessageRenderer<NoteDetails>(NOTE_TYPE, (message, { expanded, outputPad }, theme) => {
		const files = message.details?.filesRestored ? " The files are back too." : "";
		const summary = `The same error came back ${REPEATS} times: Saturn went back to before it, with a note on what was tried.${files}`;
		const lines = [theme.fg("warning", summary)];
		if (expanded && typeof message.content === "string") lines.push(theme.fg("muted", message.content));
		return new Text(lines.join("\n"), outputPad, 0);
	});
}
