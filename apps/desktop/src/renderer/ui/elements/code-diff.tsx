/** The changes of one file, line by line, with the line numbers of both sides. */

import { cn, codeSurface } from "./surfaces.tsx";

export interface DiffLine {
	kind: "added" | "removed" | "context" | "hunk";
	before?: number;
	after?: number;
	text: string;
}

const GUTTER: Record<DiffLine["kind"], string> = { context: " ", hunk: " ", added: "+", removed: "-" };

export function CodeDiff({ lines, className }: { lines: readonly DiffLine[]; className?: string }) {
	const digits = String(Math.max(...lines.map(({ before = 0, after = 0 }) => Math.max(before, after)), 0)).length;
	const number = "shrink-0 select-none text-end text-muted-foreground tabular-nums";
	return (
		<div data-slot="code-diff" className={cn("overflow-auto py-1.5 font-mono text-[12.5px]", className)}>
			<div className={codeSurface}>
				{lines.map(({ kind, before, after, text }, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: lines have no other identity
						key={index}
						data-kind={kind}
						className={cn(
							"flex gap-2.5 whitespace-pre pe-4 ps-3 leading-[1.65]",
							kind === "context" && "text-foreground/75",
							kind === "hunk" && "my-1.5 border-border/60 border-y py-1 text-muted-foreground",
							kind === "added" && "bg-emerald-500/12",
							kind === "removed" && "bg-red-500/12",
						)}
					>
						<span className={number} style={{ width: `${digits}ch` }}>
							{before}
						</span>
						<span className={number} style={{ width: `${digits}ch` }}>
							{after}
						</span>
						<span
							className={cn(
								"shrink-0 select-none",
								kind === "added" && "text-emerald-400",
								kind === "removed" && "text-red-400",
							)}
						>
							{GUTTER[kind]}
						</span>
						<span className="select-text">{text}</span>
					</div>
				))}
			</div>
		</div>
	);
}

export function ChangeCount({ additions, deletions }: { additions: number; deletions: number }) {
	return (
		<span className="inline-flex shrink-0 gap-1.5 font-mono text-[11.5px] tabular-nums">
			{additions > 0 && <span className="text-emerald-400">+{additions}</span>}
			{deletions > 0 && <span className="text-red-400">-{deletions}</span>}
		</span>
	);
}
