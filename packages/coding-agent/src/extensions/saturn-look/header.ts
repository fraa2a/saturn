/** The startup header: logo and text side by side, smaller or without the logo when the terminal is narrow. */

import { stripVTControlCharacters } from "node:util";
import { type TUI, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { APP_VERSION, VERSION } from "../../config.ts";
import { keyText } from "../../modes/interactive/components/keybinding-hints.ts";
import type { StartupHeader, StartupHeaderOptions } from "../../modes/interactive/startup-header.ts";
import { theme } from "../../modes/interactive/theme/theme.ts";
import {
	DARK_PALETTE,
	LARGE_LOGO,
	LIGHT_PALETTE,
	type LogoSize,
	renderLogo,
	renderPlainLogo,
	SMALL_LOGO,
} from "./logo.ts";
import { cometLine, starLine } from "./sky.ts";
import { canAnimate, getLogoStyle, hasColors } from "./terminal-support.ts";

const FRAME_MS = 45;
const FRAMES = 48;
const TWINKLE_MS = 600;
/** The stars twinkle for a while and then rest, so an idle session redraws nothing. */
const TWINKLE_STEPS = 40;
/** The part of the opening the shooting star flies in. */
const COMET_FROM = 0.25;
const COMET_TO = 0.85;
const MARGIN = 1;
const GAP = 3;

type Hint = [key: string, description: string];

/** Draws the header and turns the ring for a moment after the first frame. */
export class SaturnHeader implements StartupHeader {
	private readonly tui: TUI;
	private readonly keyHelp: () => string;
	private expanded: boolean;
	private frame = canAnimate() ? 0 : FRAMES;
	private timer: NodeJS.Timeout | undefined;
	private tick = 0;
	private disposed = false;
	private cache: { width: number; lines: string[] } | undefined;

	constructor(options: StartupHeaderOptions) {
		this.tui = options.tui;
		this.keyHelp = options.keyHelp;
		this.expanded = options.expanded;
	}

	render(width: number): readonly string[] {
		// Each drawn frame asks for the next one, so a header that is no longer shown stops by itself.
		if (!this.disposed && this.tick < TWINKLE_STEPS && canAnimate() && !this.timer) {
			this.timer = setTimeout(() => this.advance(), this.frame < FRAMES ? FRAME_MS : TWINKLE_MS);
			this.timer.unref();
		}
		if (this.cache?.width !== width) this.cache = { width, lines: this.build(width) };
		return this.cache.lines;
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.invalidate();
	}

	invalidate(): void {
		this.cache = undefined;
	}

	/** Stops the animation where it is. */
	dispose(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.frame = FRAMES;
		this.disposed = true;
	}

	private advance(): void {
		this.timer = undefined;
		// The regular renderer redraws the whole screen and clears the scrollback when a line above the screen
		// changes. Every frame is a complete picture, so the current one stays once the header can scroll away.
		const { terminal, mode } = this.tui;
		if (mode === "regular" && this.tui.render(terminal.columns).length > terminal.rows) {
			this.dispose();
			return;
		}
		if (this.frame < FRAMES) this.frame++;
		else this.tick++;
		this.invalidate();
		this.tui.requestRender();
	}

	private build(width: number): string[] {
		const lines = this.sky(this.layout(width - MARGIN), width - MARGIN);
		if (this.expanded) lines.push("", ...wrapTextWithAnsi(this.keyHelp(), Math.max(1, width - MARGIN)));
		const fitted = lines.map((line) => truncateToWidth(line && " ".repeat(MARGIN) + line, width, ""));
		return hasColors() ? fitted : fitted.map(stripVTControlCharacters);
	}

	/** Sets the layout in the night sky, with a row of it above and below. */
	private sky(layout: string[], width: number): string[] {
		if (getLogoStyle() !== "color" || layout.length < 3) return layout;
		const progress = this.frame / FRAMES;
		// The stars come out from left to right while the ring opens.
		const density = Math.min(1, progress * 1.6);
		const rows = ["", ...layout, ""].map((line, row) => starLine(line, row, width, this.tick, density));
		if (progress > COMET_FROM && progress < COMET_TO) {
			rows[0] = cometLine(width, (progress - COMET_FROM) / (COMET_TO - COMET_FROM), 0, this.tick);
		}
		return rows;
	}

	/** The largest layout that fits in `width` columns. */
	private layout(width: number): string[] {
		const style = getLogoStyle();
		for (const [size, text] of [
			[LARGE_LOGO, fullText()],
			[SMALL_LOGO, compactText()],
		] as const) {
			const textWidth = Math.max(...text.map(visibleWidth));
			if (style === "none") {
				if (textWidth <= width) return text;
				continue;
			}
			if (size.columns + GAP + textWidth > width) continue;
			const logo = style === "color" ? this.drawLogo(size) : renderPlainLogo(size);
			const top = Math.floor((logo.length - text.length) / 2);
			return logo.map((line, row) => {
				const beside = text[row - top];
				return beside ? line + " ".repeat(GAP) + beside : line;
			});
		}
		return [title()];
	}

	private drawLogo(size: LogoSize): string[] {
		const palette = theme.appearance === "light" ? LIGHT_PALETTE : DARK_PALETTE;
		return renderLogo(size, palette, this.frame / FRAMES, theme.getColorMode());
	}
}

function fullText(): string[] {
	return [
		title() + theme.fg("dim", ` on Pi ${VERSION}`),
		"",
		...hintLines([
			["/", "commands"],
			["$", "skills"],
			[keyText("app.model.select"), "select a model"],
			[keyText("app.interrupt"), "interrupt"],
			[keyText("app.exit"), "exit"],
			[keyText("app.tools.expand"), "all keys"],
		]),
	];
}

function compactText(): string[] {
	return [
		title(),
		...hintLines([
			["/", "commands"],
			[keyText("app.model.select"), "model"],
			[keyText("app.tools.expand"), "keys"],
		]),
	];
}

function title(): string {
	return `${theme.bold(theme.fg("accent", "Saturn"))} ${theme.fg("dim", `v${APP_VERSION}`)}`;
}

function hintLines(hints: Hint[]): string[] {
	// A binding the user removed has no key, so its hint goes.
	const bound = hints.filter(([key]) => key !== "");
	const keyWidth = Math.max(...bound.map(([key]) => visibleWidth(key)));
	return bound.map(([key, text]) => {
		const padding = " ".repeat(keyWidth - visibleWidth(key) + 2);
		return `${theme.fg("text", key)}${padding}${theme.fg("muted", text)}`;
	});
}
