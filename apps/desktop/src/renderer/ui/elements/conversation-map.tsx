/** One tick for each message of the user, at the side of the conversation. A card shows the message under the pointer. */

import { PreviewCard } from "@base-ui/react/preview-card";
import { type KeyboardEvent, useRef, useState } from "react";
import { cn, floating } from "./surfaces.tsx";

export interface ConversationMapEntry {
	id: string;
	title: string;
	preview?: string;
}

interface ConversationMapProps {
	entries: readonly ConversationMapEntry[];
	visibleIds: ReadonlySet<string>;
	onSelect: (id: string) => void;
}

export function ConversationMap({ entries, visibleIds, onSelect }: ConversationMapProps) {
	const rail = useRef<HTMLElement>(null);
	const [handle] = useState(() => PreviewCard.createHandle<ConversationMapEntry>());
	const [focused, setFocused] = useState<string>();
	const activeId = entries.findLast(({ id }) => visibleIds.has(id))?.id;
	const reachable = focused ?? activeId ?? entries[0]?.id;

	const pressKey = (event: KeyboardEvent) => {
		const ticks = [...rail.current!.querySelectorAll("button")];
		const current = ticks.indexOf(event.target as HTMLButtonElement);
		const next = { ArrowUp: current - 1, ArrowDown: current + 1, Home: 0, End: ticks.length - 1 }[event.key];
		if (next === undefined) return;
		event.preventDefault();
		ticks[Math.max(0, Math.min(next, ticks.length - 1))]!.focus();
	};

	return (
		<nav
			ref={rail}
			data-slot="conversation-map"
			aria-label="Your messages"
			onKeyDown={pressKey}
			className="group/rail -translate-y-1/2 absolute top-1/2 left-1.5 z-1 flex max-h-3/5 w-7 flex-col justify-center max-md:hidden"
		>
			{entries.map((entry) => {
				const isCurrent = entry.id === activeId;
				return (
					<PreviewCard.Trigger
						key={entry.id}
						handle={handle}
						payload={entry}
						delay={120}
						closeDelay={80}
						render={<button type="button" />}
						aria-label={entry.title}
						aria-current={isCurrent ? "true" : undefined}
						tabIndex={entry.id === reachable ? 0 : -1}
						onFocus={() => setFocused(entry.id)}
						onClick={() => onSelect(entry.id)}
						className="group flex max-h-3.5 min-h-1 flex-[1_1_14px] items-center"
					>
						<span
							className={cn(
								"w-3 rounded-full transition-[width,background-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
								"group-hover:w-6! group-focus-visible:w-6!",
								isCurrent
									? "h-[3px] bg-foreground/90 group-hover/rail:w-6"
									: cn(
											"h-0.5 group-hover:bg-primary group-focus-visible:bg-primary",
											visibleIds.has(entry.id)
												? "bg-foreground/50 group-hover/rail:w-[18px]"
												: "bg-foreground/25",
										),
							)}
						/>
					</PreviewCard.Trigger>
				);
			})}
			<PreviewCard.Root handle={handle}>
				{({ payload }) => (
					<PreviewCard.Portal>
						<PreviewCard.Positioner side="right" sideOffset={10} className="z-10">
							<PreviewCard.Popup
								className={cn(
									floating,
									"w-72 origin-(--transform-origin) rounded-2xl p-3.5",
									"transition-[opacity,scale] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
									"data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0",
									"data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0",
								)}
							>
								<p className="line-clamp-2 font-medium text-[13px] leading-snug wrap-anywhere">
									{payload?.title}
								</p>
								{payload?.preview && (
									<p className="mt-1 line-clamp-3 text-[13px] text-muted-foreground leading-relaxed wrap-anywhere">
										{payload.preview}
									</p>
								)}
							</PreviewCard.Popup>
						</PreviewCard.Positioner>
					</PreviewCard.Portal>
				)}
			</PreviewCard.Root>
		</nav>
	);
}
