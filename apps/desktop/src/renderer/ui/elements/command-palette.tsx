/** A search field over a grouped list. The focus stays in the field: the arrow keys move the highlight. */

import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../Icon.tsx";
import { cn, GroupLabel, mono } from "./surfaces.tsx";

export interface PaletteEntry {
	id: string;
	label: string;
	/** Entries of a group follow each other. */
	group: string;
	icon?: ReactNode;
	detail?: ReactNode;
}

interface CommandPaletteProps<T extends PaletteEntry> {
	/** Those that match the query, in order. */
	entries: readonly T[];
	query: string;
	placeholder: string;
	/** Highlighted at first. */
	selectedId?: string;
	className?: string;
	onQueryChange: (query: string) => void;
	onRun: (entry: T) => void;
}

export function CommandPalette<T extends PaletteEntry>(props: CommandPaletteProps<T>) {
	const { entries, query, placeholder, selectedId, className, onQueryChange, onRun } = props;
	const listId = useId();
	const input = useRef<HTMLInputElement>(null);
	const [activeId, setActiveId] = useState(selectedId);
	const hasIcons = entries.some(({ icon }) => icon);
	const active = Math.max(
		0,
		entries.findIndex(({ id }) => id === activeId),
	);

	useEffect(() => input.current?.focus(), []);
	useEffect(() => {
		document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
	}, [active, listId]);

	const pressKey = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (step && entries.length > 0) {
			event.preventDefault();
			setActiveId(entries[(active + step + entries.length) % entries.length]!.id);
		} else if (event.key === "Enter" && entries[active]) {
			event.preventDefault();
			onRun(entries[active]);
		}
	};

	return (
		<div data-slot="command-palette" className={cn("flex min-h-0 flex-col", className)}>
			<div className="flex items-center gap-2.5 border-border/60 border-b px-4 py-3">
				<Icon name="search" className="size-4 text-muted-foreground" />
				<input
					ref={input}
					value={query}
					placeholder={placeholder}
					aria-label={placeholder}
					role="combobox"
					aria-expanded="true"
					aria-controls={listId}
					aria-autocomplete="list"
					aria-activedescendant={entries.length > 0 ? `${listId}-${active}` : undefined}
					onChange={(event) => {
						setActiveId(undefined);
						onQueryChange(event.target.value);
					}}
					onKeyDown={pressKey}
					className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
				/>
			</div>
			<div
				id={listId}
				role="listbox"
				aria-label={placeholder}
				className="flex min-h-0 flex-col overflow-y-auto p-1.5"
			>
				{entries.length === 0 && (
					<p className="px-2 py-6 text-center text-[13px] text-muted-foreground wrap-anywhere">
						Nothing matches "{query}"
					</p>
				)}
				{entries.map((entry, index) => (
					<div key={entry.id} role="presentation">
						{entry.group !== entries[index - 1]?.group && (
							<GroupLabel className="block px-2.5 pt-2.5 pb-1">{entry.group}</GroupLabel>
						)}
						{/* biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the search field */}
						{/* biome-ignore lint/a11y/useKeyWithClickEvents: the search field handles the keys */}
						<div
							id={`${listId}-${index}`}
							role="option"
							aria-selected={index === active}
							onClick={() => onRun(entry)}
							className="flex min-h-9 items-center gap-2.5 rounded-xl px-2.5 py-1.5 transition-colors hover:bg-foreground/[0.04] aria-selected:bg-foreground/[0.08]"
						>
							{hasIcons && (
								<span className="flex w-4 shrink-0 justify-center text-muted-foreground">{entry.icon}</span>
							)}
							<span className="min-w-0 flex-1 truncate text-[13.5px]">{entry.label}</span>
							{entry.detail && (
								<span
									className={cn(
										mono,
										"flex max-w-1/2 shrink-0 gap-1.5 truncate text-muted-foreground tabular-nums",
									)}
								>
									{entry.detail}
								</span>
							)}
						</div>
					</div>
				))}
			</div>
		</div>
	);
}
