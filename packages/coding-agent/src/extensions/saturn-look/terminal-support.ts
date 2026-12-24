/** What the terminal and the environment allow the header to draw. */

import { getTerminalColorMode, isAppleTerminalSession } from "@earendil-works/pi-tui";

/** `plain` draws half blocks in the default text colour; `none` leaves only text. */
export type LogoStyle = "color" | "plain" | "none";

function supportsHalfBlocks(env: NodeJS.ProcessEnv): boolean {
	// Apple Terminal draws gaps between rows and misaligns half blocks.
	if (env.TERM === "dumb" || isAppleTerminalSession()) return false;
	if (process.platform === "win32") return true;
	const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
	return !locale || /utf-?8/i.test(locale);
}

export function hasColors(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.NO_COLOR) return false;
	return getTerminalColorMode() === "truecolor" || (process.stdout.isTTY && process.stdout.getColorDepth(env) >= 8);
}

export function getLogoStyle(env: NodeJS.ProcessEnv = process.env): LogoStyle {
	if (!supportsHalfBlocks(env)) return "none";
	return hasColors(env) ? "color" : "plain";
}

/** Whether the ring may turn. AgentMesh reads the screen of the sessions it starts, so they stay still. */
export function canAnimate(env: NodeJS.ProcessEnv = process.env): boolean {
	return (
		process.stdout.isTTY &&
		getLogoStyle(env) === "color" &&
		!env.SATURN_REDUCED_MOTION &&
		!env.AGENTMESH_SESSION &&
		!env.AGENTMESH_TASK
	);
}
