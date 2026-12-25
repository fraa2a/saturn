// Small drawing helpers shared by the panel's views: fitting text to a width, box frames, backgrounds and key hints.

import {
	type Keybinding,
	type KeybindingsManager,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { formatKeyText } from "../../modes/interactive/components/keybinding-hints.ts";
import type { Theme, ThemeBg } from "../../modes/interactive/theme/theme.ts";

/** `text` cut with an ellipsis to at most `width` columns. */
export function clip(text: string, width: number): string {
	return truncateToWidth(text, Math.max(0, width), "\u2026");
}

/** `text` cut or padded with spaces to exactly `width` columns. */
export function pad(text: string, width: number): string {
	return truncateToWidth(text, Math.max(0, width), "\u2026", true);
}

/** Applies a background color across the whole line, re-applying after any SGR reset inside `line`. */
export function withBg(theme: Theme, bg: ThemeBg, line: string): string {
	const ansi = theme.getBgAnsi(bg);
	if (!ansi) return line;
	return `${ansi}${line.replaceAll("\x1b[0m", `\x1b[0m${ansi}`)}\x1b[49m`;
}

/** `text` split into lines of at most `width` columns, keeping its own line breaks and blank lines. */
export function wrap(text: string, width: number): string[] {
	const lines: string[] = [];
	const safeWidth = Math.max(1, width);
	for (const paragraph of text.split("\n")) {
		if (paragraph === "") lines.push("");
		else lines.push(...wrapTextWithAnsi(paragraph, safeWidth));
	}
	return lines;
}

/** Top border of a framed panel with a title on the left and an optional note on the right. */
export function boxTop(theme: Theme, title: string, note: string, width: number): string {
	const inner = Math.max(0, width - 2);
	const right = note ? ` ${note} ` : "";
	const maxRight = Math.max(0, Math.floor(inner / 2));
	const fittedRight =
		right && visibleWidth(right) <= maxRight ? right : note ? ` ${clip(note, Math.max(0, maxRight - 2))} ` : "";
	const rightW = note ? visibleWidth(fittedRight) : 0;
	const maxLeft = Math.max(0, inner - rightW - 2);
	const fittedLeft = title ? ` ${clip(title, Math.max(0, maxLeft - 2))} ` : "";
	const leftW = title ? visibleWidth(fittedLeft) : 0;
	const lead = inner > leftW + rightW ? 1 : 0;
	const tail = rightW > 0 && inner > lead + leftW + rightW ? 1 : 0;
	const fill = Math.max(0, inner - lead - leftW - rightW - tail);
	const border = (s: string) => theme.fg("border", s);
	return (
		border(`\u256d${"\u2500".repeat(lead)}`) +
		fittedLeft +
		border("\u2500".repeat(fill)) +
		(note ? fittedRight : "") +
		border(`${"\u2500".repeat(tail)}\u256e`)
	);
}

/** One content row inside a framed panel (`│ <content> │`), padded to `width`. */
export function boxRow(theme: Theme, content: string, width: number): string {
	const inner = Math.max(0, width - 2);
	const side = theme.fg("border", "\u2502");
	return `${side}${pad(content, inner)}${side}`;
}

/** Horizontal divider inside a framed panel (`├─...─┤`), with an optional right-aligned note. */
export function boxDivider(theme: Theme, width: number, note = ""): string {
	const inner = Math.max(0, width - 2);
	const border = (s: string) => theme.fg("borderMuted", s);
	const sideL = theme.fg("border", "\u251c");
	const sideR = theme.fg("border", "\u2524");
	if (!note || inner < 6) return `${sideL}${border("\u2500".repeat(inner))}${sideR}`;
	const right = ` ${clip(note, Math.max(0, inner - 4))} `;
	const fill = Math.max(0, inner - visibleWidth(right) - 1);
	return `${sideL}${border("\u2500".repeat(fill))}${right}${border("\u2500")}${sideR}`;
}

/** Bottom border of a framed panel (`╰─...─╯`). */
export function boxBottom(theme: Theme, width: number): string {
	const inner = Math.max(0, width - 2);
	return theme.fg("border", `\u2570${"\u2500".repeat(inner)}\u256f`);
}

/** One action: its first key that is set, and for a pair such as up and down the other direction's key. */
export type Hint = [keybinding: Keybinding | Keybinding[], label: string, opposite?: Keybinding];

/** "key label" pairs for the keys the user has set, joined with dots; actions without a key are left out. */
export function hintLine(theme: Theme, keybindings: KeybindingsManager, hints: Hint[], width: number): string {
	const compact = width < 54;
	const parts: string[] = [];
	for (const [ids, label, opposite] of hints) {
		const key = [ids].flat().flatMap((id) => keybindings.getKeys(id))[0];
		if (key === undefined) continue;
		const keyLabel = formatKeyText(key);
		const oppositeKey = opposite && keybindings.getKeys(opposite)[0];
		const pair = oppositeKey ? `${keyLabel}/${formatKeyText(oppositeKey)}` : keyLabel;
		const shortKey = compact && keyLabel === "escape" ? "esc" : pair;
		parts.push(`${theme.fg("muted", shortKey)} ${theme.fg("dim", label)}`);
	}
	return pad(` ${clip(parts.join(theme.fg("dim", " \u00b7 ")), Math.max(0, width - 2))}`, width);
}
