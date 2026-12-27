/** Small buttons under a message. */

import { type ComponentProps, useEffect, useState } from "react";
import { Icon, type IconName } from "../Icon.tsx";
import { cn, ghostButton, iconSwap, iconSwapIn, iconSwapOut } from "./surfaces.tsx";

interface MessageActionProps extends Omit<ComponentProps<"button">, "children"> {
	label: string;
	icon: IconName;
}

export function MessageAction({ label, icon, className, ...props }: MessageActionProps) {
	return (
		<button
			type="button"
			title={label}
			aria-label={label}
			className={cn(ghostButton, "size-7", className)}
			{...props}
		>
			<Icon name={icon} className="size-4" />
		</button>
	);
}

export function CopyButton({ text, label }: { text: string; label: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<button
			type="button"
			title={copied ? "Copied" : label}
			aria-label={copied ? "Copied" : label}
			onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
			className={cn(ghostButton, "grid size-7 shrink-0 place-items-center", copied && "text-emerald-400")}
		>
			<Icon name="duplicate" className={cn(iconSwap, "size-4", copied ? iconSwapOut : iconSwapIn)} />
			<Icon name="check" className={cn(iconSwap, "size-4", copied ? iconSwapIn : iconSwapOut)} />
		</button>
	);
}
