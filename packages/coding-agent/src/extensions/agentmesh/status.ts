// Quiet status line near the editor while agents work, and detection of AgentMesh runs led by this session.

import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { clip } from "./draw.ts";
import { agentName, busiestAgent, countWorking, isOpenRun, statusLook } from "./format.ts";
import type { FeedAgent, FeedRun } from "./protocol.ts";

export { isOpenRun };

export type RunCommandAction = "start" | "end" | "none";

const RUN_START = /\bagentmesh(?:\.exe|\.cmd)?\s+(?:run\s+(?:start|attach)|agent\s+start)\b/i;
/** What `run start` and `run attach` print first. */
const RUN_PRINTED = /^run (t-\w+) in /m;
const RUN_NAMED =
	/\bagentmesh(?:\.exe|\.cmd)?\s+(?:run\s+attach\s+|agent\s+start\b[^\n]*?--run[\s=]+)(?!-)([^\s;&|"'`]+)/i;
const RUN_WAIT = /\bagentmesh(?:\.exe|\.cmd)?\s+run\s+wait\b/i;
const RUN_END = /\bagentmesh(?:\.exe|\.cmd)?\s+run\s+end\b/i;

/** Tells whether a shell command started/attached an AgentMesh run or ended one. */
export function detectRunCommand(command: string): RunCommandAction {
	if (RUN_START.test(command)) return "start";
	if (RUN_END.test(command)) return "end";
	return "none";
}

/** The run a command started or works on, from what it printed or else from its arguments. */
export function detectRunId(command: string, output: string): string | undefined {
	return RUN_PRINTED.exec(output)?.[1] ?? RUN_NAMED.exec(command)?.[1];
}

/** Whether a shell command waits for agents of a run. */
export function isRunWait(command: string): boolean {
	return RUN_WAIT.test(command);
}

/** True when at least one run from the feed is still open. */
export function hasOpenRun(runs: readonly FeedRun[]): boolean {
	return runs.some(isOpenRun);
}

/** One quiet line saying how many agents work and what the busiest does, or null when none works. */
export function formatQuietStatus(agents: readonly FeedAgent[], width: number, theme: Theme): string | null {
	const working = countWorking(agents);
	if (working === 0) return null;
	const busiest = busiestAgent(agents)!;
	const runningCount = agents.filter((agent) => agent.status === "running").length;
	const look = statusLook(runningCount > 0 ? "running" : "waiting");
	const verb = runningCount > 0 ? "working" : "waiting";
	const countText = width >= 50 ? `${working} ${working === 1 ? "agent" : "agents"} ${verb}` : `${working} ${verb}`;
	const subject = agentName(busiest);
	const detail = busiest.activity
		? `${clip(subject, Math.min(26, Math.max(10, Math.floor(width * 0.3))))}: ${busiest.activity}`
		: subject;
	const text = `${theme.fg(look.color, look.mark)} ${theme.fg("muted", countText)}${theme.fg("dim", ` \u00b7 ${detail}`)}`;
	return ` ${clip(text, Math.max(0, width - 2))}`;
}
