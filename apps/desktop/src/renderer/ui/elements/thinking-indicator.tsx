/** Says what goes on while nothing else on the page does. */

import type { ReactNode } from "react";
import { ShimmerLabel } from "./surfaces.tsx";

interface ThinkingIndicatorProps {
	icon: ReactNode;
	label: string;
	elapsed?: ReactNode;
}

export function ThinkingIndicator({ icon, label, elapsed }: ThinkingIndicatorProps) {
	return (
		<div data-slot="thinking-indicator" className="flex min-h-7 items-center gap-2.5 text-muted-foreground text-sm">
			{icon}
			<ShimmerLabel key={label} className="fade-in animate-in truncate duration-300 motion-reduce:animate-none">
				{label}
			</ShimmerLabel>
			{elapsed}
		</div>
	);
}
