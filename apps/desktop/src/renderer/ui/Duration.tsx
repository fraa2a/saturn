/** How long something took, or has been taking. */

import { useEffect, useState } from "react";
import { formatDuration } from "../lib/format.ts";
import { cn, mono } from "./elements/surfaces.tsx";

export function Duration({ milliseconds }: { milliseconds: number }) {
	return (
		<span className={cn(mono, "shrink-0 text-muted-foreground tabular-nums")}>{formatDuration(milliseconds)}</span>
	);
}

/** Counts on, second by second. */
export function Elapsed({ since }: { since: number }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return <Duration milliseconds={now - since} />;
}
