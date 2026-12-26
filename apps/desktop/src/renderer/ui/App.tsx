import { useEffect } from "react";
import { toggleFullscreen } from "../lib/shell.ts";
import {
	currentConversation,
	currentPage,
	newConversation,
	setOverlay,
	show,
	startApp,
	togglePanel,
	toggleSidebar,
	travel,
	useApp,
} from "../state/app.ts";
import { ConversationView } from "./ConversationView.tsx";
import { Overlays } from "./Overlays.tsx";
import { PluginsPage } from "./PluginsPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { SidePanel } from "./SidePanel.tsx";
import { TitleBar } from "./TitleBar.tsx";
import { Toasts } from "./Toasts.tsx";

/** Runs once, also when React mounts the app twice in development. */
let hasStarted = false;

const SHORTCUTS: Record<string, () => void> = {
	n: newConversation,
	k: () => setOverlay({ kind: "search" }),
	b: toggleSidebar,
	j: togglePanel,
	",": () => show({ kind: "settings" }),
};

export function App() {
	const page = useApp(currentPage);
	const conversation = useApp(currentConversation);
	const sidebar = useApp((state) => state.sidebar);
	const panel = useApp((state) => state.panel);

	useEffect(() => {
		if (!hasStarted) void startApp();
		hasStarted = true;
		window.addEventListener("keydown", handleShortcut);
		window.addEventListener("contextmenu", handleContextMenu);
		return () => {
			window.removeEventListener("keydown", handleShortcut);
			window.removeEventListener("contextmenu", handleContextMenu);
		};
	}, []);

	return (
		<div className="app" data-sidebar={sidebar} data-panel={panel && conversation !== undefined}>
			<TitleBar />
			<Sidebar />
			<main className="stage">
				{page?.kind === "conversation" && conversation && (
					<ConversationView key={conversation.key} conversation={conversation} />
				)}
				{page?.kind === "plugins" && <PluginsPage />}
				{page?.kind === "settings" && <SettingsPage />}
			</main>
			{panel && conversation && <SidePanel conversation={conversation} />}
			<Overlays />
			<Toasts />
		</div>
	);
}

/** Keys of the browser under the page that would reload it, print it or open its own search. */
const BROWSER_KEYS = new Set(["f", "g", "p", "r", "u"]);

function handleShortcut(event: KeyboardEvent): void {
	if (event.key === "F11") {
		event.preventDefault();
		void toggleFullscreen();
		return;
	}
	if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
		event.preventDefault();
		travel(event.key === "ArrowLeft" ? -1 : 1);
		return;
	}
	const action = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && SHORTCUTS[event.key];
	if (!action) {
		const isBrowserKey = (event.ctrlKey && BROWSER_KEYS.has(event.key.toLowerCase())) || /^F[357]$/u.test(event.key);
		if (isBrowserKey && !import.meta.env.DEV) event.preventDefault();
		return;
	}
	event.preventDefault();
	action();
}

/** The browser's menu serves text only: elsewhere it would offer to reload or print the app. */
function handleContextMenu(event: MouseEvent): void {
	const isText = (event.target as Element).closest("input, textarea") || !getSelection()?.isCollapsed;
	if (!isText) event.preventDefault();
}
