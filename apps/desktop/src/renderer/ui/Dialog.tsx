/** A modal dialog. Escape and a click outside close it unless an answer is needed. */

import { type ReactNode, useEffect, useId, useRef } from "react";

interface DialogProps {
	title: string;
	onClose: () => void;
	className?: string;
	/** The content reaches the edges and shows the title itself. */
	isBare?: boolean;
	children: ReactNode;
}

export function Dialog({ title, onClose, className = "", isBare, children }: DialogProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const titleId = useId();
	useEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);
	return (
		<dialog
			ref={dialog}
			className={`dialog ${className}`}
			data-bare={isBare}
			closedby="any"
			aria-labelledby={titleId}
			onCancel={(event) => {
				// The owner decides: it removes the dialog, which closes it.
				event.preventDefault();
				onClose();
			}}
		>
			<h2 id={titleId} className={isBare ? "sr-only" : undefined}>
				{title}
			</h2>
			{children}
		</dialog>
	);
}
