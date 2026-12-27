/** Answers to choose from. Each one is sent as it is picked. */

import { useState } from "react";
import { Icon } from "../Icon.tsx";
import { cn } from "./surfaces.tsx";

export interface OptionListOption {
	id: string;
	label: string;
	description?: string;
	/** Present where several can be chosen. Those without it end the choice and show as buttons, the last one filled. */
	isChecked?: boolean;
}

interface OptionListProps {
	options: readonly OptionListOption[];
	onPick: (id: string) => void;
}

export function OptionList({ options, onPick }: OptionListProps) {
	const [pending, setPending] = useState<string>();
	const pick = (id: string) => {
		if (pending !== undefined) return;
		setPending(id);
		onPick(id);
	};
	const marked = options.filter(({ isChecked }) => isChecked !== undefined);
	const rows = marked.length > 0 ? marked : options;
	const ends = marked.length > 0 ? options.filter(({ isChecked }) => isChecked === undefined) : [];
	return (
		<div data-slot="option-list" aria-busy={pending !== undefined} className="flex w-full flex-col gap-1">
			{rows.map(({ id, label, description, isChecked }) => (
				<button
					key={id}
					type="button"
					{...(isChecked !== undefined && { role: "checkbox", "aria-checked": isChecked })}
					onClick={() => pick(id)}
					className={cn(
						"flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-start transition-colors",
						isChecked ? "bg-foreground/[0.06]" : "hover:bg-foreground/[0.05]",
					)}
				>
					{isChecked !== undefined && (
						<span aria-hidden="true" className="flex h-5 shrink-0 items-center">
							<span
								className={cn(
									"flex size-4 items-center justify-center rounded-[5px] border transition-colors",
									isChecked ? "border-primary bg-primary text-primary-foreground" : "border-foreground/35",
								)}
							>
								{isChecked && <Icon name="check" className="size-3" />}
							</span>
						</span>
					)}
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-[13.5px] leading-5 wrap-anywhere">{label}</span>
						{description && (
							<span className="text-muted-foreground text-xs leading-4 wrap-anywhere">{description}</span>
						)}
					</span>
					{pending === id && (
						<Icon
							name="spinner-earring"
							className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
						/>
					)}
				</button>
			))}
			{ends.length > 0 && (
				<div className="flex flex-wrap justify-end gap-2 pt-3">
					{ends.map(({ id, label }, index) => (
						<button
							key={id}
							type="button"
							className={index === ends.length - 1 ? "button primary" : "button"}
							onClick={() => pick(id)}
						>
							{label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
