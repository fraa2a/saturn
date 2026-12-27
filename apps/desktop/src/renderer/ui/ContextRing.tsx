import { useId, useState } from "react";
import { formatCost, formatTokens } from "../lib/format.ts";
import { compact } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { ComposerContext } from "./elements/composer.tsx";
import { ContextBreakdown } from "./elements/context-breakdown.tsx";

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
			<ComposerContext
				percent={percent}
				title="Context window"
				aria-expanded={open}
				commandfor={id}
				command="toggle-popover"
			/>
			<div
				id={id}
				popover="auto"
				className="menu context-details align-end"
				onToggle={(event) => setOpen(event.newState === "open")}
			>
				<ContextBreakdown
					percent={percent}
					summary={`${usage.tokens === null ? "after the next answer" : formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)}`}
					rows={[
						{
							label: "Sent",
							value: formatTokens(stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite),
						},
						{ label: "From cache", value: formatTokens(stats.tokens.cacheRead) },
						{ label: "Written", value: formatTokens(stats.tokens.output) },
						{ label: "Cost", value: formatCost(stats.cost) },
					]}
				>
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
				</ContextBreakdown>
			</div>
		</>
	);
}
