/** Messages sent while the agent works, in the order it will read them. */

import { cn, field, GroupLabel, mono } from "./surfaces.tsx";

export function MessageQueue({ queued }: { queued: readonly string[] }) {
	return (
		<section data-slot="message-queue" aria-label="Waiting messages" className="flex w-full flex-col gap-2">
			<div className="flex items-baseline justify-between gap-3 px-1">
				<GroupLabel>{queued.length} waiting</GroupLabel>
				<GroupLabel>read after this step</GroupLabel>
			</div>
			<ol className="flex flex-col gap-1.5">
				{queued.map((text, index) => (
					<li
						key={`${index} ${text}`}
						className={cn(
							field,
							"fade-in slide-in-from-bottom-1 flex animate-in items-baseline gap-2.5 rounded-2xl px-3.5 py-2.5 duration-300 motion-reduce:animate-none",
						)}
					>
						<span className={cn(mono, "w-3 shrink-0 text-muted-foreground tabular-nums")}>{index + 1}</span>
						<span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap text-[13.5px] text-foreground/75 wrap-anywhere">
							{text}
						</span>
					</li>
				))}
			</ol>
		</section>
	);
}
