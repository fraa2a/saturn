import { X } from "lucide-react";
import { closeToast, useApp } from "../state/app.ts";

export function Toasts() {
	const toasts = useApp((state) => state.toasts);
	return (
		<section className="toasts" aria-label="Messages of the app" aria-live="polite">
			{toasts.map(({ id, tone, text }) => (
				<div className="toast" key={id} data-tone={tone}>
					<p>{text}</p>
					<button type="button" className="icon-button" aria-label="Close" onClick={() => closeToast(id)}>
						<X size={14} />
					</button>
				</div>
			))}
		</section>
	);
}
