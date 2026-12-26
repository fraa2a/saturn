import { useEffect, useState } from "react";
import { appWindow } from "../lib/shell.ts";

/** The window has no frame of the system: these are its buttons. */
export function WindowControls() {
	const [isMaximized, setIsMaximized] = useState(false);
	useEffect(() => {
		const read = () => void appWindow.isMaximized().then(setIsMaximized);
		read();
		const stop = appWindow.onResized(read);
		return () => void stop.then((unlisten) => unlisten());
	}, []);
	const resize = isMaximized ? "Restore" : "Maximize";
	return (
		<div className="window-controls">
			<button type="button" title="Minimize" aria-label="Minimize" onClick={() => void appWindow.minimize()}>
				<svg viewBox="0 0 10 10" aria-hidden="true">
					<path d="M0 5.5h10" />
				</svg>
			</button>
			<button type="button" title={resize} aria-label={resize} onClick={() => void appWindow.toggleMaximize()}>
				<svg viewBox="0 0 10 10" aria-hidden="true">
					{isMaximized ? <path d="M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z" /> : <path d="M.5 .5h9v9h-9z" />}
				</svg>
			</button>
			<button
				type="button"
				className="close"
				title="Close"
				aria-label="Close"
				onClick={() => void appWindow.close()}
			>
				<svg viewBox="0 0 10 10" aria-hidden="true">
					<path d="m.5 .5 9 9m0-9-9 9" />
				</svg>
			</button>
		</div>
	);
}
