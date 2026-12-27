import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentActivity } from "@earendil-works/pi-coding-agent";
import { groupAgents } from "../src/renderer/state/agents.ts";
import { applyOutput, type Conversation, createConversation } from "../src/renderer/state/conversation.ts";
import { groupTurns } from "../src/renderer/state/turns.ts";

type Output = Parameters<typeof applyOutput>[1];
type Message = Conversation["items"][number]["message"];

function play(...outputs: Output[]): Conversation {
	return outputs.reduce((now, output) => applyOutput(now, output, 1), createConversation("key", "/work"));
}

function say(message: object): Output {
	return { type: "message_end", message: { timestamp: 1, ...message } as Message } as Output;
}

function startAgent(id: string): Output {
	const call = { type: "toolCall", id, name: "Agent", arguments: { description: id, prompt: "Look" } };
	return say({ role: "assistant", content: [call], stopReason: "toolUse" });
}

function answer(toolCallId: string, text: string, details?: object): Output {
	return say({ role: "toolResult", toolCallId, toolName: "Agent", content: [{ type: "text", text }], details });
}

function report(source: string, ...agents: AgentActivity[]): Output {
	return { type: "extension_ui_request", id: source, method: "setAgents", source, agents };
}

test("agents of messages and of extensions become one list", () => {
	const conversation = play(
		startAgent("old"),
		answer("old", "All good"),
		startAgent("live"),
		answer("live", "Started", { isBackground: true }),
		report("claude-code", { id: "a1", kind: "agent", title: "Live", status: "running", toolCallId: "live" }),
		report("agentmesh", {
			id: "s-1",
			kind: "agent",
			title: "Worker",
			status: "done",
			run: { id: "t-1", title: "Orbit" },
		}),
	);
	const groups = groupAgents(conversation).map(({ name, agents }) => ({
		name,
		agents: agents.map(({ title, status, report, isMesh }) => ({ title, status, report, isMesh })),
	}));
	assert.deepEqual(groups, [
		{
			name: "This conversation",
			agents: [
				{ title: "old", status: "done", report: "All good", isMesh: false },
				{ title: "Live", status: "running", report: undefined, isMesh: false },
			],
		},
		{ name: "Orbit", agents: [{ title: "Worker", status: "done", report: undefined, isMesh: true }] },
	]);
});

test("a background agent nobody reports has no result", () => {
	const conversation = play(startAgent("lost"), answer("lost", "Started", { isBackground: true }));
	const [agent] = groupAgents(conversation)[0]!.agents;
	assert.equal(agent!.status, "stopped");
	assert.equal(agent!.report, undefined);
});

test("a prompt a hook refused shows its reason", () => {
	const conversation = play(
		say({ role: "user", content: "Go on" }),
		say({ role: "assistant", content: [], stopReason: "error", errorMessage: "Not sent: the cache is cold" }),
	);
	const block = groupTurns(conversation).at(-1)!.blocks.at(-1)!;
	assert.equal(block.kind === "refused" && block.reason, "the cache is cold");
});
