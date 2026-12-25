import { stripVTControlCharacters } from "node:util";
import { type EditorTheme, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { SaturnEditor } from "../src/extensions/saturn-look/editor.ts";
import { starLine } from "../src/extensions/saturn-look/sky.ts";
import type { StatusIndicator } from "../src/modes/interactive/components/status-indicator.ts";
import { getEditorTheme, initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

describe("Saturn's sky", () => {
	beforeAll(() => {
		initTheme("saturn-dark", false);
	});

	it("puts stars only away from the text", () => {
		const text = `      ${theme.fg("accent", "/")}       commands`;
		const line = starLine(text, 1, 200, 0, 1, 1);
		const plain = stripVTControlCharacters(line);
		expect(plain).toHaveLength(200);
		// The gap between the slash and the word is a key hint's widest: no star in it.
		expect(plain.slice(2, 26)).toBe("    /       commands    ");
		expect(plain.slice(26)).not.toContain(" ");
	});

	it("keeps the editor's lines within the width while working", () => {
		const tui = { terminal: { rows: 30, columns: 80 }, requestRender() {} } as unknown as TUI;
		const editorTheme: EditorTheme = getEditorTheme();
		const editor = new SaturnEditor(tui, editorTheme, new KeybindingsManager(), () => ({
			tokens: 50_000,
			contextWindow: 200_000,
			percent: 25,
		}));
		const indicator = { renderInBorder: (width: number) => "Working".slice(0, width) };
		editor.setWorkingStatusIndicator(indicator as unknown as StatusIndicator);
		for (let width = 1; width <= 90; width++) {
			for (const line of editor.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});
});
