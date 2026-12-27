import { closeToast, useApp } from "../state/app.ts";
import { Icon } from "./Icon.tsx";

export function Toasts() {
	const toasts = useApp((state) => state.toasts);
	return (
		<section className="toasts" aria-label="Messages of the app" aria-live="polite">
			{toasts.map(({ id, tone, text }) => (
				<div className="toast" key={id} data-tone={tone}>
					<p>{text}</p>
					<button type="button" className="icon-button" aria-label="Close" onClick={() => closeToast(id)}>
						<Icon name="times" size={14} />
					</button>
				</div>
			))}
		</section>
	);
}
