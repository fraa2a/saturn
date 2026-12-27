/** A choice in one row: the selector of reasoning-effort, also used by the settings. */

import { useId } from "react";
import { cn, field } from "./surfaces.tsx";

interface SegmentedProps<T extends string> {
	label: string;
	options: readonly { value: T; label: string }[];
	value: T;
	onSelect: (value: T) => void;
	className?: string;
}

export function Segmented<T extends string>({ label, options, value, onSelect, className }: SegmentedProps<T>) {
	const name = useId();
	return (
		<div role="radiogroup" aria-label={label} className={cn(field, "flex gap-0.5 rounded-full p-0.5", className)}>
			{options.map((option) => (
				<label
					key={option.value}
					className="relative flex-1 rounded-full px-2 py-1 text-center text-muted-foreground text-xs transition-colors has-checked:bg-background has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-primary hover:text-foreground"
				>
					<input
						type="radio"
						name={name}
						checked={option.value === value}
						onChange={() => onSelect(option.value)}
						className="absolute inset-0 opacity-0"
					/>
					<span className="whitespace-nowrap">{option.label}</span>
				</label>
			))}
		</div>
	);
}
