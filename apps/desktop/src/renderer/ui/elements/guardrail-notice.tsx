/** A prompt something held back: why, by whom, and what can be done. */

import type { ReactNode } from "react";
import { Icon } from "../Icon.tsx";
import { cn, GroupLabel, paper } from "./surfaces.tsx";

interface GuardrailNoticeProps {
	title: string;
	/** Who refused. */
	policy: string;
	explanation: string;
	actions?: ReactNode;
}

export function GuardrailNotice({ title, policy, explanation, actions }: GuardrailNoticeProps) {
	return (
		<div data-slot="guardrail-notice" className={cn(paper, "my-3 flex w-full flex-col gap-3 rounded-[20px] p-4")}>
			<div className="flex items-center gap-2.5">
				<span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-400">
					<Icon name="shield" className="size-4" />
				</span>
				<h3 className="min-w-0 flex-1 truncate font-medium text-[13.5px]">{title}</h3>
				<GroupLabel className="shrink-0">{policy}</GroupLabel>
			</div>
			<p className="select-text whitespace-pre-wrap text-[13.5px] text-foreground/75 leading-relaxed wrap-anywhere">
				{explanation}
			</p>
			{actions && <div className="flex justify-end">{actions}</div>}
		</div>
	);
}
