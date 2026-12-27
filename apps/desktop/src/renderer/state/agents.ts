/** The agents of a conversation: those extensions report now, and those only its messages still tell of. */

import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentActivity } from "@earendil-works/pi-coding-agent";
import { type Conversation, textOfOutput } from "./conversation.ts";

/** An agent with what it was asked and what it answered, where the conversation knows. */
export interface Agent extends AgentActivity {
	/** Whether AgentMesh runs it: only those can be written to. */
	isMesh: boolean;
	prompt?: string;
}

export interface AgentGroup {
	id: string;
	name: string;
	agents: Agent[];
}

/** Tools that start an agent, in lower case. */
const AGENT_TOOLS = new Set(["agent", "task", "subagent"]);
const MESH = "agentmesh";

export function isAgentTool(name: string): boolean {
	return AGENT_TOOLS.has(name.toLowerCase());
}

/** The agents of the conversation itself first, then those of each AgentMesh run. */
export function groupAgents(conversation: Conversation): AgentGroup[] {
	const own: Agent[] = [];
	const reported = new Map(
		Object.entries(conversation.agents).flatMap(([source, agents]) =>
			source === MESH ? [] : agents.map((agent) => [agent.toolCallId ?? agent.id, agent] as const),
		),
	);
	const results = new Map<string, ToolResultMessage>();
	for (const { message } of conversation.items) {
		if (message.role === "toolResult") results.set(message.toolCallId, message);
	}
	for (const { message } of conversation.items) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type !== "toolCall" || !isAgentTool(block.name)) continue;
			const result = results.get(block.id);
			const known = reported.get(block.id);
			reported.delete(block.id);
			own.push({
				...(known ?? readCall(block.id, block.arguments, message.timestamp, result, conversation)),
				isMesh: false,
				prompt: readText(block.arguments.prompt),
				report: known?.report ?? (result && !isStart(result) ? textOfOutput(result) : undefined),
			});
		}
	}
	for (const agent of reported.values()) own.push({ ...agent, isMesh: false });

	const groups: AgentGroup[] = own.length > 0 ? [{ id: "own", name: "This conversation", agents: own }] : [];
	for (const agent of conversation.agents[MESH] ?? []) {
		const id = agent.run?.id ?? MESH;
		let group = groups.find((known) => known.id === id);
		if (!group) {
			group = { id, name: agent.run?.title ?? "AgentMesh", agents: [] };
			groups.push(group);
		}
		group.agents.push({ ...agent, isMesh: true });
	}
	return groups;
}

export function countWorking(conversation: Conversation): number {
	return Object.values(conversation.agents)
		.flat()
		.filter(({ status }) => status === "running").length;
}

/** An agent of an earlier session, from its call alone. */
function readCall(
	id: string,
	args: Record<string, unknown>,
	startedAt: number,
	result: ToolResultMessage | undefined,
	{ workingSince }: Conversation,
): AgentActivity {
	return {
		id,
		kind: "agent",
		title: readText(args.description) ?? readText(args.task) ?? "Agent",
		status: result && !isStart(result) ? (result.isError ? "failed" : "done") : workingSince ? "running" : "stopped",
		toolCallId: id,
		role: readText(args.subagent_type) ?? readText(args.agent),
		model: readText(args.model),
		startedAt,
		endedAt: result && !isStart(result) ? result.timestamp : undefined,
	};
}

/** Whether the result only says that the agent went on in the background. */
function isStart({ details }: ToolResultMessage): boolean {
	return (details as { isBackground?: boolean } | undefined)?.isBackground === true;
}

function readText(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}
