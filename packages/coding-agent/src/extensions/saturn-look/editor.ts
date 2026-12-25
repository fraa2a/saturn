/** The editor whose bottom border is Saturn's ring. */

import type { EditorOptions, EditorTheme, TUI } from "@earendil-works/pi-tui";
import type { ContextUsage } from "../../core/extensions/types.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { CustomEditor } from "../../modes/interactive/components/custom-editor.ts";
import { renderRing } from "./ring.ts";

export class SaturnEditor extends CustomEditor {
	private readonly contextUsage: () => ContextUsage | undefined;

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		contextUsage: () => ContextUsage | undefined,
		options?: EditorOptions,
	) {
		super(tui, theme, keybindings, { ...options, embedWorkingStatus: true });
		this.contextUsage = contextUsage;
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		// The border says how many lines are below while the text scrolls.
		if (hiddenLineCount > 0) return super.renderBottomBorder(width, hiddenLineCount);
		return renderRing(this.contextUsage(), width);
	}
}
