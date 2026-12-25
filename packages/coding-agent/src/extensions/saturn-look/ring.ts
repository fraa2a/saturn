/**
 * The ring under the editor: gold up to the share of the context window in use, with the planet at that point and
 * the value at the end, ice blue for what is still free.
 */

import { foregroundAnsi, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ContextUsage } from "../../core/extensions/types.ts";
import { formatTokens } from "../../modes/interactive/components/footer.ts";
import { theme } from "../../modes/interactive/theme/theme.ts";
import { DARK_PALETTE, LIGHT_PALETTE } from "./logo.ts";

/** The narrowest ring that still reads as a gauge next to its value. */
const MIN_ARC = 8;
const RESET_FG = "\x1b[39m";

/** Draws the ring `width` columns wide. Below the gauge's minimum it is a plain ring. */
export function renderRing(usage: ContextUsage | undefined, width: number): string {
	const percent = usage?.percent ?? undefined;
	const value = usage
		? `${percent === undefined ? "?" : `${Math.round(percent)}%`} of ${formatTokens(usage.contextWindow)}`
		: "";
	const label = value ? ` ${value} ` : "";
	// One column of ring stays after the value.
	const arc = width - visibleWidth(label) - 1;
	if (!label || arc < MIN_ARC) return truncateToWidth(ice("─".repeat(Math.max(0, width))), width, "");

	const tail = `${valueColor(percent, label)}${ice("─")}`;
	if (percent === undefined) return ice("─".repeat(arc)) + tail;
	const used = Math.round((Math.min(100, Math.max(0, percent)) / 100) * (arc - 1));
	return gold("━".repeat(used)) + gold("●") + ice("─".repeat(arc - 1 - used)) + tail;
}

/** The working indicator: a moon on its way around the planet. */
export function orbitFrames(): string[] {
	const planet = gold("●");
	const moon = ice("•");
	return [`${moon}${planet} `, ` ${moon} `, ` ${planet}${moon}`, ` ${planet} `];
}

function valueColor(percent: number | undefined, label: string): string {
	if (percent !== undefined && percent > 90) return theme.fg("error", label);
	if (percent !== undefined && percent > 70) return theme.fg("warning", label);
	return theme.fg("muted", label);
}

function gold(text: string): string {
	const palette = theme.appearance === "light" ? LIGHT_PALETTE : DARK_PALETTE;
	return `${foregroundAnsi(palette.planet[3]!, theme.getColorMode())}${text}${RESET_FG}`;
}

function ice(text: string): string {
	const palette = theme.appearance === "light" ? LIGHT_PALETTE : DARK_PALETTE;
	return `${foregroundAnsi(palette.ring[1]!, theme.getColorMode())}${text}${RESET_FG}`;
}
