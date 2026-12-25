/**
 * Saturn's own look: the startup header with its turning ring, the context ring under the editor and the orbiting
 * working indicator.
 */

import type { ContextUsage, ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { setStartupHeader } from "../../modes/interactive/startup-header.ts";
import { SaturnEditor } from "./editor.ts";
import { SaturnHeader } from "./header.ts";
import { orbitFrames } from "./ring.ts";
import { canAnimate, getLogoStyle } from "./terminal-support.ts";

const ORBIT_MS = 160;

export default function saturnLookExtension(pi: ExtensionAPI): void {
	setStartupHeader((options) => new SaturnHeader(options));

	// Reading the usage walks the session, so it is read when the session changes and not on every frame.
	let usage: ContextUsage | undefined;
	const refresh = (_event: unknown, ctx: ExtensionContext) => {
		usage = ctx.getContextUsage();
	};

	pi.on("session_start", (event, ctx) => {
		refresh(event, ctx);
		// The ring needs colour, and another extension's editor stays.
		if (ctx.mode !== "tui" || getLogoStyle() !== "color" || ctx.ui.getEditorComponent()) return;
		ctx.ui.setEditorComponent(
			(tui, editorTheme, keybindings) => new SaturnEditor(tui, editorTheme, keybindings, () => usage),
		);
		const frames = orbitFrames();
		ctx.ui.setWorkingIndicator({ frames: canAnimate() ? frames : frames.slice(0, 1), intervalMs: ORBIT_MS });
	});
	pi.on("turn_end", refresh);
	pi.on("agent_settled", refresh);
	pi.on("session_compact", refresh);
	pi.on("session_tree", refresh);
	pi.on("model_select", refresh);
}
