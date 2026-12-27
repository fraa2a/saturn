// Watches led open AgentMesh runs and batches ended agent turns into safe wake notices (name and state only).

import { clip } from "./draw.ts";
import type { FeedSnapshot } from "./feed.ts";
import { agentName, isActiveAgent, isOpenRun } from "./format.ts";
import type { AgentStatus, FeedAgent, FeedRun } from "./protocol.ts";

export type EndedStatus = "idle" | "failed" | "interrupted";

export interface EndedAgent {
	id: string;
	name: string;
	status: EndedStatus;
}

export interface RunWatcherOptions {
	/** Short window to combine agents ending just apart into one message. Default 200ms; 0 flushes synchronously. */
	coalesceMs?: number;
}

export const WAKE_MESSAGE_TYPE = "agentmesh-notice";

export const LED_RUN_PROMPT_LINE =
	"An AgentMesh run led by this session is open: you will be notified as soon as any agent finishes its turn, so do not block on `agentmesh run wait`.";

const DEFAULT_COALESCE_MS = 200;
const MAX_NAME_WIDTH = 60;
const SAFE_SHELL_TOKEN = /^[A-Za-z0-9._-]+$/;

function isEndedStatus(status: AgentStatus | null): status is EndedStatus {
	return status === "idle" || status === "failed" || status === "interrupted";
}

function shellToken(id: string): string {
	return SAFE_SHELL_TOKEN.test(id) ? id : JSON.stringify(id);
}

/** Short notice naming ended agents, their state, and the command that reads each result (no untrusted agent text). */
export function formatWakeNotice(ended: readonly EndedAgent[]): string {
	if (ended.length === 1) {
		const agent = ended[0]!;
		const label = agent.name === agent.id ? agent.id : `${agent.name} (${agent.id})`;
		return `Agent ended: ${label}, state: ${agent.status}. Read result: agentmesh agent result ${shellToken(agent.id)}`;
	}
	const lines = ["Agents ended:"];
	for (const agent of ended) {
		const label = agent.name === agent.id ? agent.id : `${agent.name} (${agent.id})`;
		lines.push(`- ${label}, state: ${agent.status} (agentmesh agent result ${shellToken(agent.id)})`);
	}
	return lines.join("\n");
}

interface SeenAgent {
	status: AgentStatus | null;
	endedAt: number | null;
}

/** Tracks agents of runs led by this session and notifies once per ended turn, never for old ends from before watch start. */
export class RunWatcher {
	private readonly onWake: (ended: EndedAgent[]) => void;
	private readonly coalesceMs: number;
	private active = false;
	private baselined = false;
	private watchAllOpen = false;
	private readonly watchedRunIds = new Set<string>();
	private readonly seen = new Map<string, SeenAgent>();
	private readonly pending = new Map<string, EndedAgent>();
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(onWake: (ended: EndedAgent[]) => void, options?: RunWatcherOptions) {
		this.onWake = onWake;
		this.coalesceMs = options?.coalesceMs ?? DEFAULT_COALESCE_MS;
	}

	isActive(): boolean {
		return this.active;
	}

	/** Whether the session leads this run, as far as it is known. */
	isWatching(run: FeedRun): boolean {
		return this.active && (this.watchedRunIds.has(run.id) || (this.watchAllOpen && isOpenRun(run)));
	}

	/** Starts watching led runs. Immediately baselines if the feed already has a snapshot, else on the first snapshot. */
	start(snapshot: FeedSnapshot, runId?: string): void {
		if (!this.active) {
			this.active = true;
			this.baselined = false;
			this.seen.clear();
			this.clearPending();
		}
		if (runId) this.watchedRunIds.add(runId);
		else this.watchAllOpen = true;
		if (!this.baselined && snapshot.version > 0) {
			this.baseline(snapshot.agents);
		}
	}

	/** Stops watching and drops any pending wake timer. */
	stop(): void {
		this.active = false;
		this.baselined = false;
		this.watchAllOpen = false;
		this.watchedRunIds.clear();
		this.seen.clear();
		this.clearPending();
	}

	/** True while watching and at least one watched run is open (or before the first live snapshot arrives). */
	hasWatchedOpenRun(snapshot: FeedSnapshot): boolean {
		if (!this.active) return false;
		if (snapshot.version === 0) return true;
		return snapshot.runs.some((run) => isOpenRun(run) && (this.watchAllOpen || this.watchedRunIds.has(run.id)));
	}

	/** Observes a live feed snapshot and schedules a wake notice for any watched agent that just finished a turn. */
	observe(snapshot: FeedSnapshot): void {
		if (!this.active || snapshot.version === 0) return;
		if (!this.baselined) {
			this.baseline(snapshot.agents);
			return;
		}
		const openRunIds = new Set<string>();
		for (const run of snapshot.runs) {
			if (isOpenRun(run) && (this.watchAllOpen || this.watchedRunIds.has(run.id))) {
				openRunIds.add(run.id);
			}
		}

		for (const agent of snapshot.agents) {
			const prev = this.seen.get(agent.id);
			this.seen.set(agent.id, { status: agent.status, endedAt: agent.endedAt });

			if (agent.run === null || !openRunIds.has(agent.run)) continue;
			if (!isEndedStatus(agent.status)) continue;

			const wasActive = prev !== undefined && (prev.status === "running" || prev.status === "waiting");
			const isNewEnded = prev === undefined;
			const hasNewerEnd =
				prev !== undefined &&
				isEndedStatus(prev.status) &&
				agent.endedAt !== null &&
				prev.endedAt !== null &&
				agent.endedAt > prev.endedAt;

			if (wasActive || isNewEnded || hasNewerEnd) {
				this.pending.set(agent.id, {
					id: agent.id,
					name: clip(agentName(agent), MAX_NAME_WIDTH),
					status: agent.status,
				});
			}
		}

		if (this.pending.size === 0) return;
		if (this.coalesceMs <= 0) {
			this.flush();
		} else if (!this.timer) {
			this.timer = setTimeout(() => this.flush(), this.coalesceMs);
			this.timer.unref();
		}
	}

	/** True when any agent of a watched open run is currently active. */
	hasWatchedWorkingAgent(snapshot: FeedSnapshot): boolean {
		if (!this.active || snapshot.version === 0) return false;
		const openRunIds = new Set<string>();
		for (const run of snapshot.runs) {
			if (isOpenRun(run) && (this.watchAllOpen || this.watchedRunIds.has(run.id))) {
				openRunIds.add(run.id);
			}
		}
		return snapshot.agents.some((agent) => agent.run !== null && openRunIds.has(agent.run) && isActiveAgent(agent));
	}

	private baseline(agents: readonly FeedAgent[]): void {
		for (const agent of agents) {
			this.seen.set(agent.id, { status: agent.status, endedAt: agent.endedAt });
		}
		this.baselined = true;
	}

	private clearPending(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.pending.clear();
	}

	private flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		if (!this.active || this.pending.size === 0) {
			this.pending.clear();
			return;
		}
		const batch = [...this.pending.values()];
		this.pending.clear();
		this.onWake(batch);
	}
}
