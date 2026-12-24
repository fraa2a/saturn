/**
 * Lets a built-in extension supply the startup header. Extension factories run before the interactive mode
 * draws its first frame, so the replaced header never shows. `quietStartup`, `--verbose` and a header set
 * by another extension through `ctx.ui.setHeader()` work the same as with the original header.
 */

import type { Component, TUI } from "@earendil-works/pi-tui";

export interface StartupHeaderOptions {
	tui: TUI;
	/** The full list of keys, one per line, shown while the header is expanded. */
	keyHelp: () => string;
	expanded: boolean;
}

export type StartupHeader = Component & { setExpanded(expanded: boolean): void };

type StartupHeaderFactory = (options: StartupHeaderOptions) => StartupHeader;

let startupHeaderFactory: StartupHeaderFactory | undefined;

/** Use this header at the next start instead of the original one. */
export function setStartupHeader(factory: StartupHeaderFactory): void {
	startupHeaderFactory = factory;
}

/** Create the supplied startup header, or undefined when no extension supplied one. */
export function createStartupHeader(options: StartupHeaderOptions): StartupHeader | undefined {
	return startupHeaderFactory?.(options);
}
