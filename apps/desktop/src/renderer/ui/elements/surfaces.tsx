/** The surfaces, buttons and labels all elements share. */

import { type ClassValue, clsx } from "clsx";
import type { ComponentProps, ReactNode } from "react";
import { twMerge } from "tailwind-merge";

/** Joins class names. The last one wins where two set the same property. */
export function cn(...classes: ClassValue[]): string {
	return twMerge(clsx(classes));
}

export const paper = "border border-border/60 bg-popover";

export const floating = "border border-border bg-(--field) shadow-[0_14px_40px_rgb(0_0_0/0.55)]";

export const field = "bg-foreground/[0.06] forced-colors:border";

export const ghostButton =
	"flex items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,scale] duration-150 enabled:hover:bg-foreground/[0.09] enabled:hover:text-foreground enabled:active:scale-[0.96] motion-reduce:transition-none";

export const inkButton =
	"bg-primary text-primary-foreground transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] enabled:hover:opacity-90 enabled:active:scale-[0.96] motion-reduce:transition-none forced-colors:border";

export const iconSwap =
	"[grid-area:1/1] transition-[opacity,scale,filter] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none";

export const iconSwapIn = "scale-100 opacity-100 blur-none";

export const iconSwapOut = "scale-[0.25] opacity-0 blur-[4px]";

export const mono = "font-mono text-[11.5px] tracking-tight";

export const chip = "rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[11.5px] text-foreground/75";

/** Around rows as wide as their longest: on each row a background would end at the fold. */
export const codeSurface = "w-max min-w-full";

export function ShimmerLabel({ active = true, className, ...props }: ComponentProps<"span"> & { active?: boolean }) {
	return <span className={cn(active && "shimmer motion-reduce:animate-none", className)} {...props} />;
}

export function GroupLabel({ children, className }: { children: ReactNode; className?: string }) {
	return <span className={cn(mono, "text-muted-foreground", className)}>{children}</span>;
}
