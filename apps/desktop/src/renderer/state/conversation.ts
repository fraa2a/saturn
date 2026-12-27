/** One open conversation, and how each line of its agent's output changes it. */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, Model, ToolCall } from "@earendil-works/pi-ai";
import type {
	AgentActivity,
	JsonAgentSessionEvent,
	RpcExtensionUIRequest,
	RpcSessionState,
	SessionEntry,
	SessionStats,
} from "@earendil-works/pi-coding-agent";
import type { AgentOutput, CommandResult, ConversationHistory } from "../../shared/api.ts";

export type AgentModel = Model<string>;
export type SlashCommand = CommandResult<"get_commands">["commands"][number];
export type ThinkingLevel = RpcSessionState["thinkingLevel"];

/** A dialog an extension opened and waits on. */
export type Question = Extract<RpcExtensionUIRequest, { method: "select" | "confirm" | "input" | "editor" }>;

export interface Item {
	/** The entry in the session file. A message that just arrived has none until the agent settles. */
	entryId?: string;
	message: AgentMessage;
}

export interface RunningTool {
	startedAt: number;
	output?: ToolOutput;
}

export interface ToolOutput {
	content: ({ type: "text"; text: string } | ImageContent)[];
	details?: unknown;
}

export interface Conversation {
	/** Names the agent process and the conversation in the app, also before it has a file. */
	key: string;
	cwd: string;
	path?: string;
	name?: string;
	agent: { kind: "starting" } | { kind: "ready" } | { kind: "stopped"; message: string };
	items: Item[];
	/** The user's message on its way to the agent. */
	sending?: { text: string; images: ImageContent[] };
	streaming?: AssistantMessage;
	/** Tool calls under way, by id. */
	running: Record<string, RunningTool>;
	/** When the agent began working, while it works. */
	workingSince?: number;
	activity?: "compacting" | "retrying";
	queue: { steering: readonly string[]; followUp: readonly string[] };
	questions: Question[];
	/** Subagents and background commands, by the extension that reports them. */
	agents: Record<string, readonly AgentActivity[]>;
	/** Lines extensions show above the composer, by extension. */
	widgets: Record<string, string[]>;
	model?: AgentModel;
	thinkingLevel: ThinkingLevel;
	thinkingLevels: ThinkingLevel[];
	models: AgentModel[];
	commands: SlashCommand[];
	stats?: SessionStats;
	/** The agent finished while the user was looking elsewhere. */
	unseen: boolean;
	draft: string;
}

export function createConversation(key: string, cwd: string, path?: string): Conversation {
	return {
		key,
		cwd,
		path,
		agent: { kind: "starting" },
		items: [],
		running: {},
		queue: { steering: [], followUp: [] },
		questions: [],
		agents: {},
		widgets: {},
		thinkingLevel: "off",
		thinkingLevels: [],
		models: [],
		commands: [],
		unseen: false,
		draft: "",
	};
}

/** Puts a message that did not reach the agent back into the composer. */
export function takeBack(conversation: Conversation): Conversation {
	const { sending, draft } = conversation;
	return { ...conversation, sending: undefined, draft: draft || (sending?.text ?? "") };
}

/** The conversation after one output line of its agent. Responses to commands are handled where they are awaited. */
export function applyOutput(conversation: Conversation, output: AgentOutput, now: number): Conversation {
	switch (output.type) {
		case "extension_ui_request":
			return applyExtensionRequest(conversation, output);
		case "agent_exit":
			return {
				...takeBack(endRun(conversation)),
				agent: { kind: "stopped", message: output.message },
				questions: [],
				agents: {},
				widgets: {},
			};
		case "response":
		case "bash_execution_update":
		case "extension_error":
			return conversation;
		default:
			return applyEvent(conversation, output, now);
	}
}

function applyEvent(conversation: Conversation, event: JsonAgentSessionEvent, now: number): Conversation {
	switch (event.type) {
		case "agent_start":
			return { ...conversation, workingSince: conversation.workingSince ?? now, activity: undefined };
		case "agent_settled":
			return endRun(conversation);
		case "message_start":
			return event.message.role === "assistant" ? { ...conversation, streaming: event.message } : conversation;
		case "message_update":
			return conversation.streaming
				? { ...conversation, streaming: applyDelta(conversation.streaming, event.assistantMessageEvent) }
				: conversation;
		case "message_end": {
			const { message } = event;
			const items = [...conversation.items, { message }];
			if (message.role === "assistant") return { ...conversation, items, streaming: undefined };
			if (message.role === "user") return { ...conversation, items, sending: undefined };
			return { ...conversation, items };
		}
		case "tool_execution_start":
			// A call made by another tool shows inside that tool's own output.
			if (event.parentToolCallId) return conversation;
			return setRunning(conversation, event.toolCallId, { startedAt: now });
		case "tool_execution_update": {
			const tool = conversation.running[event.toolCallId];
			if (!tool) return conversation;
			return setRunning(conversation, event.toolCallId, { ...tool, output: event.partialResult as ToolOutput });
		}
		case "tool_execution_end": {
			const { [event.toolCallId]: _ended, ...running } = conversation.running;
			return { ...conversation, running };
		}
		case "queue_update":
			return { ...conversation, queue: { steering: event.steering, followUp: event.followUp } };
		case "session_info_changed":
			return { ...conversation, name: event.name };
		case "thinking_level_changed":
			return { ...conversation, thinkingLevel: event.level };
		case "compaction_start":
			return { ...conversation, activity: "compacting" };
		case "compaction_end":
			return { ...conversation, activity: undefined };
		case "auto_retry_start":
			return { ...conversation, activity: "retrying" };
		case "auto_retry_end":
			return { ...conversation, activity: undefined };
		default:
			return conversation;
	}
}

function endRun(conversation: Conversation): Conversation {
	return { ...conversation, streaming: undefined, running: {}, workingSince: undefined, activity: undefined };
}

function setRunning(conversation: Conversation, id: string, tool: RunningTool): Conversation {
	return { ...conversation, running: { ...conversation.running, [id]: tool } };
}

type MessageDelta = Extract<JsonAgentSessionEvent, { type: "message_update" }>["assistantMessageEvent"];

/** Rebuilds the message being written: the stream carries only what was added. */
function applyDelta(message: AssistantMessage, event: MessageDelta): AssistantMessage {
	if (!("contentIndex" in event)) return message;
	const content = [...message.content];
	const index = event.contentIndex;
	const block = content[index];
	switch (event.type) {
		case "text_start":
			content[index] = { type: "text", text: "" };
			break;
		case "text_delta":
			if (block?.type === "text") content[index] = { ...block, text: block.text + event.delta };
			break;
		case "text_end":
			content[index] = { type: "text", text: event.content };
			break;
		case "thinking_start":
			content[index] = { type: "thinking", thinking: "" };
			break;
		case "thinking_delta":
			if (block?.type === "thinking") content[index] = { ...block, thinking: block.thinking + event.delta };
			break;
		case "thinking_end":
			content[index] = { type: "thinking", thinking: event.content };
			break;
		case "toolcall_start":
			content[index] = { type: "toolCall", id: event.id, name: event.toolName, arguments: {} } satisfies ToolCall;
			break;
		case "toolcall_end":
			content[index] = event.toolCall;
			break;
	}
	return { ...message, content };
}

function applyExtensionRequest(conversation: Conversation, request: RpcExtensionUIRequest): Conversation {
	switch (request.method) {
		case "select":
		case "confirm":
		case "input":
		case "editor":
			return { ...conversation, questions: [...conversation.questions, request] };
		case "set_editor_text":
			return { ...conversation, draft: request.text };
		case "setWidget": {
			const { [request.widgetKey]: _replaced, ...widgets } = conversation.widgets;
			const lines = request.widgetLines?.map(stripAnsi);
			return { ...conversation, widgets: lines?.length ? { ...widgets, [request.widgetKey]: lines } : widgets };
		}
		case "setAgents":
			return { ...conversation, agents: { ...conversation.agents, [request.source]: request.agents } };
		case "notify":
		case "setStatus":
		case "setTitle":
			return conversation;
	}
}

export function textOfOutput(output: ToolOutput): string {
	return output.content
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

/** Extensions write for a terminal, colours included. */
export function stripAnsi(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal sequences begin with one
	return text.replace(/\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/gu, "");
}

/** The messages on the way from the first entry to the current one: a session file also keeps abandoned branches. */
export function readItems({ entries, leafId }: ConversationHistory): Item[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const items: Item[] = [];
	for (let entry = byId.get(leafId ?? ""); entry; entry = byId.get(entry.parentId ?? "")) {
		const message = messageOf(entry);
		if (message) items.push({ entryId: entry.id, message });
	}
	return items.reverse();
}

function messageOf(entry: SessionEntry): AgentMessage | undefined {
	const timestamp = Date.parse(entry.timestamp);
	switch (entry.type) {
		case "message":
			return entry.message;
		case "compaction":
			return { role: "compactionSummary", summary: entry.summary, tokensBefore: entry.tokensBefore, timestamp };
		case "branch_summary":
			return { role: "branchSummary", summary: entry.summary, fromId: entry.fromId, timestamp };
		case "custom_message": {
			const { customType, content, display, details } = entry;
			return { role: "custom", customType, content, display, details, timestamp };
		}
		default:
			return undefined;
	}
}
