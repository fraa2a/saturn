/** The editor between the night sky, its top border, and Saturn's ring, its bottom one. */

import { type EditorOptions, type EditorTheme, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ContextUsage } from "../../core/extensions/types.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { CustomEditor } from "../../modes/interactive/components/custom-editor.ts";
import type { StatusIndicator } from "../../modes/interactive/components/status-indicator.ts";
import { renderRing } from "./ring.ts";
import { cometLine, HORIZON_DENSITY, starLine } from "./sky.ts";
import { canAnimate } from "./terminal-support.ts";

/** How long the comet takes to cross, pause included. */
const COMET_MS = 3200;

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

	private status: StatusIndicator | undefined;

	override setWorkingStatusIndicator(indicator: StatusIndicator | undefined): void {
		this.status = indicator;
		super.setWorkingStatusIndicator(indicator);
	}

	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		// A shell command keeps its coloured line, and so does text scrolled out of view.
		if (hiddenLineCount > 0 || this.getText().trimStart().startsWith("!")) {
			return super.renderTopBorder(width, hiddenLineCount);
		}
		if (!this.status) return starLine("", 0, width, 0, 1, HORIZON_DENSITY);
		const status = truncateToWidth(`   ${this.status.renderInBorder(Math.max(1, width - 8))}   `, width, "");
		const rest = width - visibleWidth(status);
		if (!canAnimate()) return status + starLine("", 1, rest, 0, 1, HORIZON_DENSITY);
		// The indicator redraws the screen while it turns, which moves the comet along.
		return status + cometLine(rest, ((Date.now() % COMET_MS) / COMET_MS) * 1.4, 1, 0, HORIZON_DENSITY);
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		// The border says how many lines are below while the text scrolls.
		if (hiddenLineCount > 0) return super.renderBottomBorder(width, hiddenLineCount);
		return renderRing(this.contextUsage(), width);
	}
}
