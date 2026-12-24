// How agents are named, ordered and counted for the panel and the status line.

import type { FeedAgent, FeedRun } from "./protocol.ts";

export interface StatusLook {
	mark: string;
	word: string;
	color: "accent" | "warning" | "error" | "muted" | "dim";
}

/** A state is a mark and a word, so it reads without colour. */
export function statusLook(status: FeedAgent["status"]): StatusLook {
	switch (status) {
		case "running":
			return { mark: "\u25cf", word: "running", color: "accent" };
		case "waiting":
			return { mark: "\u25d0", word: "waiting", color: "warning" };
		case "idle":
			return { mark: "\u25cb", word: "idle", color: "muted" };
		case "failed":
			return { mark: "\u2715", word: "failed", color: "error" };
		case "interrupted":
			return { mark: "\u25a0", word: "interrupted", color: "warning" };
		case null:
			return { mark: "?", word: "unknown", color: "dim" };
	}
}

/** The widest word of {@link statusLook}, so the titles after it line up. */
export const STATUS_WORD_WIDTH = "interrupted".length;

/** "45s", "12m", "1h05m", "2d3h". */
export function formatDuration(seconds: number): string {
	const total = Math.max(0, Math.floor(seconds));
	if (total < 60) return `${total}s`;
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
	return `${Math.floor(hours / 24)}d${hours % 24}h`;
}

/** "950", "1.2k", "45k", "1.3M". */
export function formatTokens(tokens: number): string {
	if (tokens < 1000) return String(Math.round(tokens));
	if (tokens < 10_000) return `${(tokens / 1000).toFixed(1)}k`;
	if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
	return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** "45k/200k", or "45k" when the window is unknown, or "" when the use is unknown. */
export function formatContext(agent: FeedAgent): string {
	if (agent.contextTokens === null) return "";
	const used = formatTokens(agent.contextTokens);
	return agent.contextWindow === null ? used : `${used}/${formatTokens(agent.contextWindow)}`;
}

/** Seconds an agent has worked: until it ended or was last heard from, or until now while it works. */
export function agentElapsed(agent: FeedAgent, now: number): number | null {
	if (agent.startedAt === null) return null;
	const working = agent.status === "running" || agent.status === "waiting";
	const end = working ? now : (agent.endedAt ?? agent.updatedAt ?? now);
	return Math.max(0, end - agent.startedAt);
}

const RANK: Record<NonNullable<FeedAgent["status"]>, number> = {
	running: 0,
	waiting: 1,
	failed: 2,
	interrupted: 3,
	idle: 4,
};

function rank(agent: FeedAgent): number {
	return agent.status === null ? 5 : RANK[agent.status];
}

/** Agents at work first, then the ones that need a look, then the quiet ones; the latest news first in each. */
export function compareAgents(a: FeedAgent, b: FeedAgent): number {
	return rank(a) - rank(b) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const CLOSED_RUN_STATUSES = new Set([
	"done",
	"completed",
	"ended",
	"closed",
	"cancelled",
	"canceled",
	"failed",
	"stopped",
]);

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
	claude: "Claude Code",
	codex: "Codex",
	antigravity: "Antigravity",
};

/** True when a run from the feed is still open. */
export function isOpenRun(run: FeedRun): boolean {
	return run.status === null || !CLOSED_RUN_STATUSES.has(run.status.toLowerCase());
}

/** True when an agent in the feed represents a direct `/chat` conversation. */
export function isChatAgent(agent: FeedAgent): boolean {
	return agent.role === "chat";
}

/** Human-facing name of a chat program (`claude` -> `Claude Code`, `codex` -> `Codex`, `antigravity` -> `Antigravity`). */
export function providerLabel(name: string | null): string {
	if (!name) return "";
	return PROVIDER_LABELS[name.toLowerCase()] ?? name;
}

/** Human-facing program name for an agent, preferring its program field over its provider field. */
export function agentProgramLabel(agent: FeedAgent): string {
	return providerLabel(agent.program ?? agent.provider);
}

export type RunGroupKind = "run" | "chats" | "other";

export interface RunGroup {
	kind: RunGroupKind;
	/** The run for `kind === "run"`, null for Chats and Other agents. */
	run: FeedRun | null;
	agents: FeedAgent[];
}

export function isActiveAgent(agent: FeedAgent): boolean {
	return agent.status === "running" || agent.status === "waiting";
}

function groupPriority(group: RunGroup): number {
	if (group.agents.some((agent) => agent.status === "running")) return 0;
	if (group.agents.some((agent) => agent.status === "waiting")) return 1;
	if (group.kind === "run" && group.run !== null && isOpenRun(group.run)) return 2;
	if (group.kind === "chats") return 3;
	return 4;
}

/** Runs, Chats and other agents: working groups and open runs first, then latest news; agents ordered by {@link compareAgents}. */
export function groupAgents(runs: readonly FeedRun[], agents: readonly FeedAgent[]): RunGroup[] {
	const runGroups = new Map<string, RunGroup>();
	for (const run of runs) runGroups.set(run.id, { kind: "run", run, agents: [] });
	const chats: FeedAgent[] = [];
	const other: FeedAgent[] = [];
	for (const agent of agents) {
		if (isChatAgent(agent)) {
			chats.push(agent);
			continue;
		}
		const group = agent.run === null ? undefined : runGroups.get(agent.run);
		if (group) group.agents.push(agent);
		else other.push(agent);
	}
	const result: RunGroup[] = [...runGroups.values()];
	if (chats.length > 0) result.push({ kind: "chats", run: null, agents: chats });
	if (other.length > 0) result.push({ kind: "other", run: null, agents: other });
	const latest = (group: RunGroup) => Math.max(0, ...group.agents.map((agent) => agent.updatedAt ?? 0));
	for (const group of result) group.agents.sort(compareAgents);
	return result.sort(
		(a, b) =>
			groupPriority(a) - groupPriority(b) ||
			latest(b) - latest(a) ||
			(a.run?.id ?? a.kind).localeCompare(b.run?.id ?? b.kind),
	);
}

/** Counts agents that are actively working (`running` or `waiting`). */
export function countWorking(agents: readonly FeedAgent[]): number {
	return agents.filter(isActiveAgent).length;
}

/** The agent at work with the latest news: prefers running over waiting, and one with an activity line. */
export function busiestAgent(agents: readonly FeedAgent[]): FeedAgent | undefined {
	const active = agents.filter(isActiveAgent);
	if (active.length === 0) return undefined;
	return active.sort(
		(a, b) =>
			rank(a) - rank(b) ||
			Number(b.activity !== null) - Number(a.activity !== null) ||
			(b.updatedAt ?? 0) - (a.updatedAt ?? 0) ||
			(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
	)[0];
}

/** The name of an agent in a line of text. */
export function agentName(agent: FeedAgent): string {
	return agent.title ?? agent.role ?? agent.id;
}

/** Provider, program (deduplicated) and model in one compact label. */
export function agentRuntime(agent: FeedAgent): string {
	const who = [agent.provider, agent.program].filter((part, index, all) => part && all.indexOf(part) === index);
	return [who.join(" "), agent.model].filter(Boolean).join(" \u00b7 ");
}

/** Short local clock time (`HH:MM:SS`) for a Unix-seconds timestamp, or "" when unknown. */
export function formatTime(seconds: number | null): string {
	if (seconds === null) return "";
	const date = new Date(seconds * 1000);
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	const ss = String(date.getSeconds()).padStart(2, "0");
	return `${hh}:${mm}:${ss}`;
}
