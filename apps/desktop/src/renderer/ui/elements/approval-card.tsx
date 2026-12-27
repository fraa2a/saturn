/** What a tool wants to do, and the buttons that let it or do not. */

import type { ReactNode } from "react";
import { Icon } from "../Icon.tsx";
import { cn, field } from "./surfaces.tsx";

interface ApprovalCardProps {
	title: string;
	subtitle?: string;
	/** What will run, word for word. */
	command?: string;
	description?: ReactNode;
	allowLabel: string;
	denyLabel: string;
	onAllow: () => void;
	onDeny: () => void;
}

export function ApprovalCard(props: ApprovalCardProps) {
	const { title, subtitle, command, description, allowLabel, denyLabel, onAllow, onDeny } = props;
	return (
		<div data-slot="approval-card" className="flex min-h-0 flex-col gap-3.5 p-5">
			<div className="flex items-center gap-3">
				<span
					aria-hidden="true"
					className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-400"
				>
					<Icon name={command ? "prompt" : "user-asking"} className="size-4.5" />
				</span>
				<div className="min-w-0">
					{/* The dialog around the card has the same name. */}
					<p aria-hidden="true" className="font-medium text-[15px] leading-snug wrap-anywhere">
						{title}
					</p>
					{subtitle && <p className="text-muted-foreground text-xs wrap-anywhere">{subtitle}</p>}
				</div>
			</div>
			{command && (
				<div
					className={cn(
						field,
						"max-h-60 select-text overflow-y-auto whitespace-pre-wrap rounded-xl px-3.5 py-2.5 font-mono text-[12.5px] text-foreground/85 wrap-anywhere",
					)}
				>
					{command}
				</div>
			)}
			{description && <div className="min-h-0 select-text overflow-y-auto text-foreground/75">{description}</div>}
			<div className="flex flex-wrap items-center justify-end gap-2">
				<button type="button" className="button" onClick={onDeny}>
					{denyLabel}
				</button>
				<button type="button" className="button primary" onClick={onAllow}>
					{allowLabel}
				</button>
			</div>
		</div>
	);
}
