import { useId, useState } from "react";
import { formatCost, formatTokens } from "../lib/format.ts";
import { compact } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";

const RADIUS = 6.5;
const LENGTH = 2 * Math.PI * RADIUS;

/** How full the context window is, with the conversation's tokens and cost behind it. */
export function ContextRing({ conversation }: { conversation: Conversation }) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const { stats } = conversation;
	const usage = stats?.contextUsage;
	if (!stats || !usage || stats.totalMessages === 0) return null;
	const percent = Math.round(usage.percent ?? 0);
	const canCompact = !conversation.workingSince && stats.assistantMessages > 0;
	return (
		<>
			<button
				type="button"
				className="context-button"
				title="Context window"
				aria-label={`Context window ${percent}% full`}
				aria-expanded={open}
				commandfor={id}
				command="toggle-popover"
			>
				<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
					<circle cx="9" cy="9" r={RADIUS} className="ring-track" />
					<circle
						cx="9"
						cy="9"
						r={RADIUS}
						className="ring-fill"
						data-full={percent >= 80}
						strokeDasharray={`${(LENGTH * percent) / 100} ${LENGTH}`}
						transform="rotate(-90 9 9)"
					/>
				</svg>
				{percent}%
			</button>
			<div
				id={id}
				popover="auto"
				className="menu context-details align-end"
				onToggle={(event) => setOpen(event.newState === "open")}
			>
				<dl>
					<dt>Context</dt>
					<dd>
						{usage.tokens === null ? "Known after the next answer" : formatTokens(usage.tokens)} of{" "}
						{formatTokens(usage.contextWindow)}
					</dd>
					<dt>Sent</dt>
					<dd>{formatTokens(stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite)}</dd>
					<dt>From cache</dt>
					<dd>{formatTokens(stats.tokens.cacheRead)}</dd>
					<dt>Written</dt>
					<dd>{formatTokens(stats.tokens.output)}</dd>
					<dt>Cost</dt>
					<dd>{formatCost(stats.cost)}</dd>
				</dl>
				<button
					type="button"
					className="button"
					disabled={!canCompact}
					onClick={(event) => {
						event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
						void compact(conversation.key);
					}}
				>
					Summarize earlier messages
				</button>
			</div>
		</>
	);
}
