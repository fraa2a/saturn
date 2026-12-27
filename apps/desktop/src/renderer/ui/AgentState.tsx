/** How an agent is: a moon that goes round while it works, and the time it took. */

import type { AgentActivity } from "@earendil-works/pi-coding-agent";
import { Duration, Elapsed } from "./Duration.tsx";

export const STATE_NAMES: Record<AgentActivity["status"], string> = {
	waiting: "Waiting",
	running: "Working",
	done: "Done",
	failed: "Failed",
	stopped: "Stopped",
};

export function AgentState({ status }: { status: AgentActivity["status"] }) {
	if (status === "running") {
		return (
			<span className="orbit" role="img" aria-label={STATE_NAMES.running}>
				<i />
			</span>
		);
	}
	return <span className="moon" data-status={status} role="img" aria-label={STATE_NAMES[status]} />;
}

export function AgentTime({ agent: { status, startedAt, endedAt } }: { agent: AgentActivity }) {
	if (startedAt === undefined) return null;
	if (status === "running") return <Elapsed since={startedAt} />;
	return endedAt === undefined ? null : <Duration milliseconds={endedAt - startedAt} />;
}
