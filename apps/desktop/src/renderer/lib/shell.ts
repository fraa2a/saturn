/** The page's way out: requests to the shell and the engine behind it, their news, and the window's own controls. */

import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Push, RequestName, Requests } from "../../shared/api.ts";

export const appWindow = getCurrentWindow();

/** Requests about agents go one after the other: sent together they could overtake each other. */
const IN_ORDER = new Set<RequestName>(["startAgent", "sendToAgent", "stopAgent", "watchMeshAgent", "leaveMeshAgent"]);
let lastInOrder: Promise<unknown> = Promise.resolve();

export function request<N extends RequestName>(
	name: N,
	...args: Parameters<Requests[N]>
): Promise<ReturnType<Requests[N]>> {
	const ask = () =>
		invoke<ReturnType<Requests[N]>>("request", { name, args }).catch((error: unknown) => {
			throw new Error(String(error));
		});
	if (!IN_ORDER.has(name)) return ask();
	const answer = lastInOrder.then(ask);
	lastInOrder = answer.catch(() => undefined);
	return answer;
}

export function onPush(listener: (push: Push) => void): Promise<void> {
	return invoke("connect", { news: new Channel(listener) });
}

/** Files dragged over the window. The shell sees their paths, which a page does not. */
export function onFileDrag(listener: (drag: "over" | "left" | { dropped: string[] }) => void): () => void {
	const stop = getCurrentWebview().onDragDropEvent(({ payload }) => {
		if (payload.type === "drop") listener({ dropped: payload.paths });
		else listener(payload.type === "leave" ? "left" : "over");
	});
	return () => void stop.then((unlisten) => unlisten());
}

export async function toggleFullscreen(): Promise<void> {
	await appWindow.setFullscreen(!(await appWindow.isFullscreen()));
}
