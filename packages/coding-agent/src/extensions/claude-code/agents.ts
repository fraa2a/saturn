// The subagents and background commands of a Claude Code session, as its task events report them.

import type { SDKAssistantMessage, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentActivity } from "../../core/extensions/types.ts";
import { describeToolTarget } from "./protocol.ts";

type SystemMessage = Extract<SDKMessage, { type: "system" }>;

export class ClaudeAgents {
	private readonly agents = new Map<string, AgentActivity>();
	private readonly onChange: (agents: readonly AgentActivity[]) => void;
	private background = 0;
	/** What the last task that ended was, in one sentence. */
	lastEnd: string | undefined;

	constructor(onChange: (agents: readonly AgentActivity[]) => void) {
		this.onChange = onChange;
	}

	/** Whether Claude Code has work of its own that outlives a turn and may start another one when it ends. */
	get hasBackgroundWork(): boolean {
		return this.background > 0;
	}

	handleSystem(message: SystemMessage): void {
		switch (message.subtype) {
			case "background_tasks_changed":
				this.background = message.tasks.filter((task) => !task.ambient).length;
				return;
			case "task_started": {
				const isAgent = message.task_type === "local_agent";
				if (message.ambient || message.skip_transcript) return;
				// A command in the foreground is a step of whoever runs it.
				if (!isAgent && !message.is_backgrounded) return;
				this.agents.set(message.task_id, {
					id: message.task_id,
					kind: isAgent ? "agent" : "command",
					title: message.description,
					status: "running",
					startedAt: Date.now(),
					...(message.tool_use_id && { toolCallId: message.tool_use_id }),
					...(message.subagent_type && { role: message.subagent_type }),
				});
				break;
			}
			case "task_progress":
				if (!this.update(message.task_id, { activity: message.description, tokens: message.usage.total_tokens }))
					return;
				break;
			case "task_notification": {
				const status = message.status === "completed" ? "done" : message.status;
				const tokens = message.usage?.total_tokens;
				// Newer than the types of the SDK. Without the mark the summary only repeats how the task ended.
				const isReport = (message as { summary_is_report?: boolean }).summary_is_report === true;
				const changes: Partial<AgentActivity> = {
					status,
					endedAt: Date.now(),
					...(tokens && { tokens }),
					...(isReport && { report: message.summary }),
					...(status === "failed" && { error: message.summary }),
				};
				if (!this.update(message.task_id, changes)) return;
				this.lastEnd = describeEnd(this.agents.get(message.task_id)!);
				break;
			}
			default:
				return;
		}
		this.publish();
	}

	/** A message of a subagent. */
	handleNested(message: SDKAssistantMessage): void {
		const agent = [...this.agents.values()].find((entry) => entry.toolCallId === message.parent_tool_use_id);
		if (!agent) return;
		const tool = message.message.content.findLast((block) => block.type === "tool_use");
		const activity = tool && `${tool.name} ${describeToolTarget(tool.name, tool.input as Record<string, unknown>)}`;
		const report = message.message.content.findLast((block) => block.type === "text")?.text;
		if (agent.model === message.message.model && !activity && !report) return;
		this.update(agent.id, { model: message.message.model, ...(activity && { activity }), ...(report && { report }) });
		this.publish();
	}

	/** The process is gone, and its agents with it. */
	stopAll(): void {
		this.background = 0;
		const running = [...this.agents.values()].filter((agent) => agent.status === "running");
		if (running.length === 0) return;
		for (const agent of running) this.update(agent.id, { status: "stopped", endedAt: Date.now() });
		this.publish();
	}

	private update(id: string, changes: Partial<AgentActivity>): boolean {
		const agent = this.agents.get(id);
		if (!agent) return false;
		this.agents.set(id, { ...agent, ...changes });
		return true;
	}

	private publish(): void {
		this.onChange([...this.agents.values()]);
	}
}

function describeEnd({ kind, title, status }: AgentActivity): string {
	const how = status === "done" ? "finished" : status === "failed" ? "failed" : "was stopped";
	return `${kind === "agent" ? "Agent" : "Command"} "${title}" ${how}.`;
}
