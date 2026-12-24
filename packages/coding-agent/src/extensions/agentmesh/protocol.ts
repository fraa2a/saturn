// The JSON-line formats of `agentmesh` (`feed`, `agent log`, `chat providers`, `chat start`), parsed into plain data.

import { cleanLine, cleanMultiline } from "./text.ts";

export type AgentStatus = "waiting" | "running" | "idle" | "failed" | "interrupted";

export interface ChatProvider {
	name: string;
	label: string;
	ready: boolean;
	reason: string | null;
	models: string[];
}

export interface StartedChat {
	session: string;
	provider: string;
	model: string | null;
}

export interface FeedRun {
	id: string;
	title: string | null;
	project: string | null;
	status: string | null;
	orchestrator: string | null;
}

export interface FeedAgent {
	id: string;
	run: string | null;
	task: string | null;
	title: string | null;
	provider: string | null;
	program: string | null;
	role: string | null;
	model: string | null;
	effort: string | null;
	status: AgentStatus | null;
	branch: string | null;
	worktree: string | null;
	startedAt: number | null;
	updatedAt: number | null;
	endedAt: number | null;
	contextTokens: number | null;
	contextWindow: number | null;
	outputTokens: number | null;
	activity: string | null;
	error: string | null;
}

export type FeedMessage =
	| { kind: "hello"; version: number }
	| { kind: "agents"; runs: FeedRun[]; agents: FeedAgent[] }
	| { kind: "ignored" };

export type LogEntryKind = "user" | "assistant" | "tool" | "notice" | "error";

export interface LogEntry {
	n: number;
	at: number | null;
	kind: LogEntryKind;
	text: string;
	tool: string | null;
	ok: boolean | null;
}

export type LogMessage =
	| { kind: "entry"; entry: LogEntry }
	| { kind: "end"; status: string | null }
	| { kind: "ignored" };

const IGNORED = { kind: "ignored" } as const;
const STATUSES: readonly string[] = ["waiting", "running", "idle", "failed", "interrupted"];
const ENTRY_KINDS: readonly string[] = ["user", "assistant", "tool", "notice", "error"];

type Wire = Record<string, unknown>;

// The wire is a trust boundary: every field is checked, and a value of the wrong type is null.
function parseObject(line: string): Wire | null {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return null;
	}
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Wire) : null;
}

function text(value: unknown): string | null {
	if (typeof value !== "string") return null;
	return cleanLine(value) || null;
}

function count(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function objects(value: unknown): Wire[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is Wire => typeof item === "object" && item !== null && !Array.isArray(item));
}

function parseRun(wire: Wire): FeedRun | null {
	const id = text(wire.id);
	if (id === null) return null;
	return {
		id,
		title: text(wire.title),
		project: text(wire.project),
		status: text(wire.status),
		orchestrator: text(wire.orchestrator),
	};
}

function parseAgent(wire: Wire): FeedAgent | null {
	const id = text(wire.id);
	if (id === null) return null;
	const status = text(wire.status);
	return {
		id,
		run: text(wire.run),
		task: text(wire.task),
		title: text(wire.title),
		provider: text(wire.provider),
		program: text(wire.program),
		role: text(wire.role),
		model: text(wire.model),
		effort: text(wire.effort),
		status: status !== null && STATUSES.includes(status) ? (status as AgentStatus) : null,
		branch: text(wire.branch),
		worktree: text(wire.worktree),
		startedAt: count(wire.started_at),
		updatedAt: count(wire.updated_at),
		endedAt: count(wire.ended_at),
		contextTokens: count(wire.context_tokens),
		contextWindow: count(wire.context_window),
		outputTokens: count(wire.output_tokens),
		activity: text(wire.activity),
		error: text(wire.error),
	};
}

/** One line of `agentmesh feed`. Lines that are not JSON, or of a type this version does not know, are ignored. */
export function parseFeedLine(line: string): FeedMessage {
	const wire = parseObject(line);
	if (wire === null) return IGNORED;
	if (wire.type === "hello") return { kind: "hello", version: count(wire.version) ?? 0 };
	if (wire.type !== "agents") return IGNORED;
	const runs = objects(wire.runs).flatMap((item) => parseRun(item) ?? []);
	const agents = objects(wire.agents).flatMap((item) => parseAgent(item) ?? []);
	return { kind: "agents", runs, agents };
}

/** One line of `agentmesh agent log`. Lines that are not JSON, or of a type or entry kind not known, are ignored. */
export function parseLogLine(line: string): LogMessage {
	const wire = parseObject(line);
	if (wire === null) return IGNORED;
	if (wire.type === "end") return { kind: "end", status: text(wire.status) };
	if (wire.type !== "entry") return IGNORED;
	const n = count(wire.n);
	const kind = wire.kind;
	if (n === null || typeof kind !== "string" || !ENTRY_KINDS.includes(kind)) return IGNORED;
	return {
		kind: "entry",
		entry: {
			n,
			at: count(wire.at),
			kind: kind as LogEntryKind,
			text: typeof wire.text === "string" ? cleanMultiline(wire.text) : "",
			tool: text(wire.tool),
			ok: typeof wire.ok === "boolean" ? wire.ok : null,
		},
	};
}

function strings(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		const cleaned = text(item);
		if (cleaned !== null && !seen.has(cleaned)) {
			seen.add(cleaned);
			out.push(cleaned);
		}
	}
	return out;
}

/** One JSON line from `agentmesh chat providers`, or null if malformed. */
export function parseChatProviders(line: string): ChatProvider[] | null {
	const wire = parseObject(line);
	if (wire === null || !Array.isArray(wire.providers)) return null;
	const providers: ChatProvider[] = [];
	for (const item of objects(wire.providers)) {
		const name = text(item.name);
		if (name === null) continue;
		const ready = typeof item.ready === "boolean" ? item.ready : false;
		providers.push({
			name,
			label: text(item.label) ?? name,
			ready,
			reason: text(item.reason),
			models: strings(item.models),
		});
	}
	return providers;
}

/** One JSON line from `agentmesh chat start`, or null if malformed. */
export function parseChatStart(line: string): StartedChat | null {
	const wire = parseObject(line);
	if (wire === null) return null;
	const session = text(wire.session);
	const provider = text(wire.provider);
	if (session === null || provider === null) return null;
	return {
		session,
		provider,
		model: text(wire.model),
	};
}
