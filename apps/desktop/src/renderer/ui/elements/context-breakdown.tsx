/** How full the context window is, and what went through it. */

import type { ReactNode } from "react";
import { cn, mono } from "./surfaces.tsx";

interface ContextBreakdownProps {
	summary: string;
	percent: number;
	rows: readonly { label: string; value: string }[];
	children?: ReactNode;
}

export function ContextBreakdown({ summary, percent, rows, children }: ContextBreakdownProps) {
	return (
		<div data-slot="context-breakdown" className="flex flex-col gap-3">
			<div className="flex items-baseline justify-between gap-4">
				<span className="font-medium text-[13.5px]">Context</span>
				<span className={cn(mono, "text-muted-foreground tabular-nums")}>{summary}</span>
			</div>
			<div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.09] forced-colors:border">
				<div className="h-full rounded-full bg-primary forced-color-adjust-none" style={{ width: `${percent}%` }} />
			</div>
			<dl className="flex flex-col gap-1.5">
				{rows.map(({ label, value }) => (
					<div key={label} className="flex items-center justify-between text-[13px]">
						<dt className="text-foreground/75">{label}</dt>
						<dd className={cn(mono, "text-muted-foreground tabular-nums")}>{value}</dd>
					</div>
				))}
			</dl>
			{children}
		</div>
	);
}
