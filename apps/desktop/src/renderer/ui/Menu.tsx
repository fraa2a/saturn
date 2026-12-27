/** A popup menu of commands on the browser's own popover, anchored to its button. */

import { type ReactNode, useId, useRef, useState } from "react";
import { Icon } from "./Icon.tsx";

interface MenuProps {
	/** Name of the button for a screen reader and its tooltip. */
	label: string;
	button: ReactNode;
	className?: string;
	align?: "start" | "end";
	children: ReactNode;
}

export function Menu({ label, button, className = "icon-button", align = "start", children }: MenuProps) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const group = useRef<HTMLDivElement>(null);
	/** Only a menu opened from the keyboard takes the focus. */
	const byKeyboard = useRef(false);

	return (
		<>
			<button
				ref={trigger}
				type="button"
				className={className}
				title={label}
				aria-label={label}
				aria-haspopup="menu"
				aria-expanded={open}
				commandfor={id}
				command="toggle-popover"
				onPointerDown={() => {
					byKeyboard.current = false;
				}}
				onKeyDown={(event) => {
					byKeyboard.current = true;
					if (event.key !== "ArrowDown") return;
					event.preventDefault();
					if (open) focusFirst(group.current);
					else trigger.current?.click();
				}}
			>
				{button}
			</button>
			<div
				id={id}
				popover="auto"
				data-tauri-drag-region="false"
				className={`menu align-${align}`}
				onToggle={(event) => {
					const isOpen = event.newState === "open";
					setOpen(isOpen);
					if (isOpen && byKeyboard.current) focusFirst(group.current);
				}}
			>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: a click on any command closes the menu */}
				{/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a command is a click too */}
				{/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the focusgroup makes it a menu, which takes a name */}
				<div
					ref={group}
					focusgroup="menu nomemory"
					aria-label={label}
					onClick={(event) => {
						if ((event.target as Element).closest("button")) event.currentTarget.parentElement?.hidePopover();
					}}
				>
					{open && children}
				</div>
			</div>
		</>
	);
}

function focusFirst(group: HTMLElement | null): void {
	// The commands render with the opening.
	requestAnimationFrame(() => group?.querySelector<HTMLElement>("button:not(:disabled)")?.focus());
}

interface MenuItemProps {
	icon?: ReactNode;
	hint?: string;
	checked?: boolean;
	danger?: boolean;
	disabled?: boolean;
	onSelect: () => void;
	children: ReactNode;
}

export function MenuItem({ icon, hint, checked, danger, disabled, onSelect, children }: MenuItemProps) {
	const choice = checked === undefined ? {} : { role: "menuitemradio", "aria-checked": checked };
	return (
		<button
			type="button"
			className="menu-item"
			data-danger={danger}
			disabled={disabled}
			onClick={onSelect}
			{...choice}
		>
			<span className="menu-icon">{checked ? <Icon name="check" size={15} /> : icon}</span>
			<span className="menu-text">{children}</span>
			{hint && (
				<span className="menu-hint" aria-hidden="true">
					{hint}
				</span>
			)}
		</button>
	);
}
