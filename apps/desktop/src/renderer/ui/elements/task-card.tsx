/** One agent at work: its state, what it is about, and its last action or its error. It opens in the side panel. */

import type { ReactNode } from "react";
import { cn, mono, paper } from "./surfaces.tsx";

interface TaskCardProps {
	label: string;
	/** Drawn before the label: the state. */
	icon: ReactNode;
	meta?: string;
	elapsed?: ReactNode;
	/** A line of code under the label: what it does now. */
	activity?: string;
	error?: string;
	onOpen: () => void;
}

export function TaskCard({ label, icon, meta, elapsed, activity, error, onOpen }: TaskCardProps) {
	return (
		<button
			type="button"
			data-slot="task-card"
			onClick={onOpen}
			className={cn(
				paper,
				"flex w-full flex-col overflow-hidden rounded-2xl text-start transition-colors hover:border-border hover:bg-(--field)",
			)}
		>
			<span className="flex w-full items-center gap-2.5 px-3.5 py-2.5">
				{icon}
				<span className="max-w-[68%] shrink-0 truncate text-[13.5px]">{label}</span>
				<span className={cn(mono, "min-w-0 flex-1 truncate text-end text-muted-foreground")}>{meta}</span>
				{elapsed}
			</span>
			{(error || activity) && (
				<span
					className={cn(
						"w-full border-border/60 border-t px-3.5 py-2 text-xs leading-relaxed",
						error ? "text-red-400 wrap-anywhere" : cn(mono, "truncate text-foreground/75"),
					)}
				>
					{error ?? activity}
				</span>
			)}
		</button>
	);
}
