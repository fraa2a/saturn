/** The parts of the message box: its bar, the menu above it, pictures, and its buttons. */

import { type ComponentProps, useEffect, useRef } from "react";
import { Icon, type IconName } from "../Icon.tsx";
import { cn, field, floating, ghostButton, iconSwap, iconSwapIn, iconSwapOut, inkButton, mono } from "./surfaces.tsx";

export function ComposerBar({ isDropping, className, ...props }: ComponentProps<"div"> & { isDropping?: boolean }) {
	return (
		<div
			data-slot="composer-bar"
			className={cn(
				"relative flex w-full flex-col gap-1 rounded-[24px] border bg-popover p-2.5 transition-colors",
				isDropping ? "border-primary" : "border-border focus-within:border-foreground/40",
				className,
			)}
			{...props}
		/>
	);
}

/** Grows with its text. */
export function ComposerInput({ className, ...props }: ComponentProps<"textarea">) {
	return (
		<textarea
			data-slot="composer-input"
			rows={1}
			className={cn(
				"field-sizing-content max-h-[38vh] min-h-9 w-full resize-none select-text bg-transparent px-2.5 py-1.5 text-[15px] leading-6 caret-primary outline-none placeholder:text-muted-foreground placeholder-shown:overflow-hidden placeholder-shown:text-ellipsis placeholder-shown:whitespace-nowrap",
				className,
			)}
			{...props}
		/>
	);
}

export interface ComposerSuggestion {
	id: string;
	label: string;
	detail?: string;
}

interface ComposerMenuProps<T extends ComposerSuggestion> {
	id: string;
	icon: IconName;
	suggestions: readonly T[];
	active: number;
	onChoose: (suggestion: T) => void;
}

/** What completes the word being typed. The field keeps the focus and handles the keys. */
export function ComposerMenu<T extends ComposerSuggestion>(props: ComposerMenuProps<T>) {
	const { id, icon, suggestions, active, onChoose } = props;
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		list.current?.children[active]?.scrollIntoView({ block: "nearest" });
	}, [active]);
	return (
		<div
			ref={list}
			id={id}
			data-slot="composer-menu"
			role="listbox"
			aria-label="Suggestions"
			className={cn(
				floating,
				"fade-in zoom-in-[0.98] absolute bottom-full z-10 mb-2 flex max-h-[min(320px,40vh)] w-full origin-bottom animate-in flex-col gap-0.5 overflow-y-auto rounded-2xl p-1.5 duration-150 motion-reduce:animate-none",
			)}
		>
			{suggestions.map((suggestion, index) => (
				// biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the text field
				// biome-ignore lint/a11y/useKeyWithClickEvents: the text field handles the keys
				<div
					key={suggestion.id}
					id={`${id}-${index}`}
					role="option"
					aria-selected={index === active}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => onChoose(suggestion)}
					className="flex w-full shrink-0 items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[13.5px] hover:bg-foreground/[0.04] aria-selected:bg-foreground/[0.08]"
				>
					<Icon name={icon} className="size-3.5 text-muted-foreground" />
					<span className="shrink-0 font-medium font-mono text-[13px]">{suggestion.label}</span>
					<span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">{suggestion.detail}</span>
					{index === active && (
						<kbd className="rounded bg-foreground/[0.08] px-1.5 font-mono text-[11px] text-muted-foreground">
							Tab
						</kbd>
					)}
				</div>
			))}
		</div>
	);
}

interface ComposerAttachmentProps {
	name: string;
	meta: string;
	source: string;
	onRemove: () => void;
}

export function ComposerAttachment({ name, meta, source, onRemove }: ComposerAttachmentProps) {
	return (
		<div
			data-slot="composer-attachment"
			className={cn(field, "flex items-center gap-2.5 rounded-[14px] py-1.5 ps-1.5 pe-2")}
		>
			<img src={source} alt="" className="size-10 rounded-[10px] object-cover" />
			<span className="flex flex-col">
				<span className="font-medium text-xs">{name}</span>
				<span className={cn(mono, "text-muted-foreground")}>{meta}</span>
			</span>
			<button type="button" aria-label={`Remove ${name}`} onClick={onRemove} className={cn(ghostButton, "size-6")}>
				<Icon name="times" className="size-3.5" />
			</button>
		</div>
	);
}

/** Opens the popover named by `commandfor`. */
export function ComposerModelTrigger({
	model,
	level,
	...props
}: ComponentProps<"button"> & { model: string; level?: string }) {
	return (
		<button
			type="button"
			data-slot="composer-model-trigger"
			className="flex h-8 min-w-0 items-center gap-1.5 rounded-full px-3 text-[13px] text-muted-foreground transition-colors hover:bg-foreground/[0.09] hover:text-foreground aria-expanded:bg-foreground/[0.09]"
			{...props}
		>
			<span className="truncate text-foreground">{model}</span>
			{level && <span className="shrink-0">{level}</span>}
			<Icon name="chevron-down" className="size-3.5 opacity-60" />
		</button>
	);
}

const CONTEXT_LENGTH = 2 * Math.PI * 6;
const NEARLY_FULL = 85;

/** A ring that fills with the context window. */
export function ComposerContext({ percent, ...props }: ComponentProps<"button"> & { percent: number }) {
	return (
		<button
			type="button"
			data-slot="composer-context"
			aria-label={`Context window ${percent}% full`}
			className={cn(
				ghostButton,
				mono,
				"h-8 gap-1.5 px-2.5 tabular-nums aria-expanded:bg-foreground/[0.09]",
				percent > NEARLY_FULL && "text-amber-400",
			)}
			{...props}
		>
			<svg viewBox="0 0 16 16" className="-rotate-90 size-4" aria-hidden="true">
				<circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-border" />
				<circle
					cx="8"
					cy="8"
					r="6"
					fill="none"
					strokeWidth="2.5"
					strokeLinecap="round"
					className={cn(
						"transition-[stroke-dashoffset] duration-700 motion-reduce:transition-none",
						percent > NEARLY_FULL ? "stroke-amber-400" : "stroke-primary",
					)}
					strokeDasharray={CONTEXT_LENGTH}
					strokeDashoffset={CONTEXT_LENGTH * (1 - Math.min(percent, 100) / 100)}
				/>
			</svg>
			{percent}%
		</button>
	);
}

/** Stops the work while there is nothing to send, else sends. */
export function ComposerSend({ isStop, className, ...props }: ComponentProps<"button"> & { isStop: boolean }) {
	return (
		<button
			type="button"
			data-slot="composer-send"
			className={cn(
				"grid size-8 shrink-0 place-items-center rounded-full",
				props.disabled ? "bg-foreground/[0.09] text-muted-foreground opacity-100!" : inkButton,
				className,
			)}
			{...props}
		>
			<Icon name="arrow-up" className={cn(iconSwap, "size-4.5", isStop ? iconSwapOut : iconSwapIn)} />
			<span
				aria-hidden="true"
				className={cn(iconSwap, "size-2.5 rounded-[2px] bg-current", isStop ? iconSwapIn : iconSwapOut)}
			/>
		</button>
	);
}
