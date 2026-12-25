/**
 * The night sky around Saturn: stars at fixed places that slowly twinkle, a shooting star while the header opens
 * and a comet crossing above the editor while the agent works.
 */

import { foregroundAnsi, type RgbColorValue, rgbColor } from "@earendil-works/pi-tui";
import { theme } from "../../modes/interactive/theme/theme.ts";

const RESET_FG = "\x1b[39m";
/** Share of free cells that hold a star. */
const DENSITY = 0.05;
/** A single row of sky needs more stars to read as one. */
export const HORIZON_DENSITY = 0.13;
/** Columns kept free of stars around text: more than half the widest gap between a key hint and its text. */
const MARGIN = 4;
const GLYPHS = ["·", "·", "·", "·", "∙", "∙", "⋆", "✧", "✦"];
const DARK_STARS = [
	rgbColor(120, 128, 170),
	rgbColor(150, 162, 214),
	rgbColor(186, 164, 240),
	rgbColor(236, 156, 214),
	rgbColor(148, 218, 244),
	rgbColor(250, 226, 168),
	rgbColor(244, 246, 255),
];
const LIGHT_STARS = [
	rgbColor(132, 140, 180),
	rgbColor(96, 108, 172),
	rgbColor(122, 90, 184),
	rgbColor(168, 76, 144),
	rgbColor(44, 120, 160),
	rgbColor(156, 112, 30),
	rgbColor(52, 58, 110),
];
/** From the faint end of a tail to its head. */
const TRAIL = ["·", "∙", "-", "─", "━", "✦"];
const TRAIL_COLORS = [0, 1, 2, 3, 4, 6];

/** The star at a cell of the sky at twinkle step `tick`, or a space. */
export function starAt(column: number, row: number, tick: number, share = DENSITY): string {
	const seed = hash(column, row);
	if ((seed % 1000) / 1000 >= share) return " ";
	const glyph = GLYPHS[(seed >>> 10) % GLYPHS.length]!;
	const color = (seed >>> 16) % DARK_STARS.length;
	// One star in four twinkles: it shrinks to a dim point for one step out of five.
	const resting = (seed >>> 20) % 4 === 0 && (tick + (seed >>> 22)) % 5 === 0;
	return paint(resting ? "·" : glyph, resting ? 0 : color);
}

/**
 * Puts stars in the empty parts of a line, away from its text, and fills it up to `width` columns. `reveal` is the
 * share of the width, from the left, whose stars are out.
 */
export function starLine(line: string, row: number, width: number, tick: number, reveal = 1, share = DENSITY): string {
	const parts = line.match(/\x1b\[[0-9;:]*m|./gu) ?? [];
	const cells: number[] = [];
	for (let i = 0; i < parts.length; i++) if (!parts[i]!.startsWith("\x1b")) cells.push(i);
	const isText = (column: number) => column >= 0 && column < cells.length && parts[cells[column]!] !== " ";
	const isSky = (column: number) => {
		if (column / width > reveal) return false;
		for (let near = column - MARGIN; near <= column + MARGIN; near++) if (isText(near)) return false;
		return true;
	};
	const stars: [number, string][] = [];
	for (let column = 0; column < cells.length; column++) {
		if (!isSky(column)) continue;
		const star = starAt(column, row, tick, share);
		if (star !== " ") stars.push([cells[column]!, star]);
	}
	for (const [index, star] of stars) parts[index] = star;
	let out = parts.join("");
	for (let column = cells.length; column < width; column++) {
		out += isSky(column) ? starAt(column, row, tick, share) : " ";
	}
	return out;
}

/** A shooting star of `progress` 0 to 1 across `width` columns, as the line it flies on. */
export function cometLine(width: number, progress: number, row: number, tick: number, share = DENSITY): string {
	const head = Math.floor(progress * (width + TRAIL.length));
	let line = "";
	for (let column = 0; column < width; column++) {
		const part = TRAIL.length - 1 - (head - column);
		line +=
			part >= 0 && part < TRAIL.length ? paint(TRAIL[part]!, TRAIL_COLORS[part]!) : starAt(column, row, tick, share);
	}
	return line;
}

function paint(glyph: string, index: number): string {
	const palette: readonly RgbColorValue[] = theme.appearance === "light" ? LIGHT_STARS : DARK_STARS;
	return `${foregroundAnsi(palette[index]!, theme.getColorMode())}${glyph}${RESET_FG}`;
}

/** A well mixed number for a cell, the same on every run. */
function hash(column: number, row: number): number {
	let value = Math.imul(column + 1, 0x27d4eb2d) ^ Math.imul(row + 7, 0x165667b1);
	value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
	value = Math.imul(value ^ (value >>> 13), 0x297a2d39);
	return (value ^ (value >>> 16)) >>> 0;
}
