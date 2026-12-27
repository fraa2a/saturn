/** A stretch of work: one line that sums it up, its steps under it, and the files it changed. */

import { Icon, type IconName } from "../Icon.tsx";
import { ChangeCount } from "./code-diff.tsx";
import { chip, cn, mono, ShimmerLabel } from "./surfaces.tsx";

export interface TimelineStep {
	id: string;
	icon: IconName;
	verb: string;
	target?: string;
	/** Whether the target is code or a path, shown on a chip. */
	isCode: boolean;
	state: "running" | "done" | "failed";
}

export interface TimelineStat {
	file: string;
	additions: number;
	deletions: number;
}

interface ToolTimelineProps {
	/** Sums up the steps without a line of their own. */
	label?: string;
	duration?: string;
	failed: number;
	steps: readonly TimelineStep[];
	stats: readonly TimelineStat[];
	onOpen: (stepId?: string) => void;
}

export function ToolTimeline({ label, duration, failed, steps, stats, onOpen }: ToolTimelineProps) {
	return (
		<div data-slot="tool-timeline" className="flex w-full min-w-0 flex-col items-start">
			{label && (
				<button
					type="button"
					title="Show every step"
					onClick={() => onOpen()}
					className="group/trigger flex max-w-full items-center gap-1.5 rounded-md py-1 text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
				>
					<span className="truncate">{label}</span>
					{failed > 0 && <span className="shrink-0 text-red-400">{failed} failed</span>}
					{duration && <span className={cn(mono, "ms-1 shrink-0 tabular-nums")}>{duration}</span>}
					<Icon
						name="chevron-right"
						className="size-3.5 opacity-60 transition-transform duration-200 group-hover/trigger:translate-x-0.5 motion-reduce:transition-none"
					/>
				</button>
			)}
			{steps.length > 0 && (
				<ol className="flex w-full min-w-0 flex-col border-border/60 border-s ps-3">
					{steps.map((step) => (
						<li key={step.id} className="min-w-0">
							<button
								type="button"
								onClick={() => onOpen(step.id)}
								className="group/step flex min-h-7 max-w-full items-center gap-2 rounded-md text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
							>
								<StepLabel step={step} />
							</button>
						</li>
					))}
				</ol>
			)}
			{stats.length > 0 && (
				<div className="flex max-w-full flex-wrap gap-1.5 pt-1.5">
					{stats.map(({ file, additions, deletions }) => (
						<span key={file} title={file} className={cn(chip, "inline-flex max-w-full items-center gap-1.5")}>
							<span className="truncate">{file.split("/").at(-1)}</span>
							<ChangeCount additions={additions} deletions={deletions} />
						</span>
					))}
				</div>
			)}
		</div>
	);
}

export function StepLabel({ step: { icon, verb, target, isCode, state } }: { step: TimelineStep }) {
	return (
		<>
			<Icon
				name={icon}
				className={cn(
					"size-4 shrink-0",
					state === "running" && "text-blue-400",
					state === "failed" && "text-red-400",
				)}
			/>
			<ShimmerLabel active={state === "running"} className="shrink-0 whitespace-nowrap">
				{verb}
			</ShimmerLabel>
			{target && <span className={cn("min-w-0 truncate", isCode ? chip : "text-foreground/75")}>{target}</span>}
			{state === "failed" && <span className="shrink-0 text-red-400 text-xs">failed</span>}
		</>
	);
}
