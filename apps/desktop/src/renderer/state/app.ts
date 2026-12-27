/** The app's state and what the user can do with it. Components read it through `useApp`. */

import type { ImageContent } from "@earendil-works/pi-ai";
import type { RpcCommand, RpcExtensionUIResponse } from "@earendil-works/pi-coding-agent";
import { useSyncExternalStore } from "react";
import type {
	AgentLogEntry,
	AgentOutput,
	AppInfo,
	CommandResult,
	ConversationSummary,
	Push,
	SignInStep,
} from "../../shared/api.ts";
import { onPush, request } from "../lib/shell.ts";
import {
	type AgentModel,
	applyOutput,
	type Conversation,
	createConversation,
	readItems,
	stripAnsi,
	type ThinkingLevel,
	takeBack,
} from "./conversation.ts";

export type Page = { kind: "conversation"; key: string } | { kind: "plugins" } | { kind: "settings" };

export type PanelTab =
	| { kind: "agents"; agentId?: string }
	| { kind: "changes" }
	/** Without an id, the latest work. */
	| { kind: "work"; workId?: string; stepId?: string };

export type Overlay =
	| { kind: "search" }
	| { kind: "rename"; path: string; title: string }
	| { kind: "delete"; path: string; title: string }
	| { kind: "trust"; key: string; cwd: string };

export interface Toast {
	id: number;
	tone: "info" | "warning" | "error";
	text: string;
}

export interface AppState {
	info?: AppInfo;
	/** Undefined until read for the first time. */
	saved?: ConversationSummary[];
	open: Record<string, Conversation>;
	history: Page[];
	position: number;
	sidebar: boolean;
	grouping: "status" | "project";
	panel: boolean;
	/** What the side panel shows of each conversation. */
	tabs: Record<string, PanelTab>;
	/** The conversation of the AgentMesh agent on screen. */
	agentLog?: { id: string; entries: AgentLogEntry[] };
	overlay?: Overlay;
	toasts: Toast[];
	signIn: SignInStep[];
}

const LAST_FOLDER = "saturn.folder";
const SIDEBAR = "saturn.sidebar";
const GROUPING = "saturn.grouping";
/** Below this width the sidebar covers the conversation, so it starts closed. */
export const NARROW_WIDTH = 760;
const TOAST_MS = 6000;

let state: AppState = {
	open: {},
	history: [],
	position: -1,
	sidebar: window.innerWidth >= NARROW_WIDTH && localStorage.getItem(SIDEBAR) !== "closed",
	grouping: localStorage.getItem(GROUPING) === "project" ? "project" : "status",
	panel: false,
	tabs: {},
	toasts: [],
	signIn: [],
};
const listeners = new Set<() => void>();
const waiting = new Map<string, (output: Extract<AgentOutput, { type: "response" }>) => void>();
let requestCount = 0;

export function useApp<T>(select: (state: AppState) => T): T {
	return useSyncExternalStore(subscribe, () => select(state));
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function update(change: Partial<AppState>): void {
	state = { ...state, ...change };
	for (const listener of listeners) listener();
}

function updateConversation(key: string, change: (conversation: Conversation) => Conversation): void {
	const conversation = state.open[key];
	if (conversation) update({ open: { ...state.open, [key]: change(conversation) } });
}

export function currentPage(state: AppState): Page | undefined {
	return state.history[state.position];
}

export function currentConversation(state: AppState): Conversation | undefined {
	const page = currentPage(state);
	return page?.kind === "conversation" ? state.open[page.key] : undefined;
}

// Start

export async function startApp(): Promise<void> {
	await onPush(receive);
	window.addEventListener("focus", () => markSeen());
	matchMedia(`(width < ${NARROW_WIDTH}px)`).addEventListener("change", ({ matches }) => {
		update({ sidebar: !matches && localStorage.getItem(SIDEBAR) !== "closed" });
	});
	const [info] = await Promise.all([request("appInfo"), refreshSaved()]);
	update({ info });
	const recent = localStorage.getItem(LAST_FOLDER) ?? state.saved?.find(({ cwd }) => cwd)?.cwd ?? info.home;
	await startConversation(recent);
}

function receive(push: Push): void {
	switch (push.kind) {
		case "agent":
			receiveOutput(push.key, push.output);
			break;
		case "conversations_changed":
			void refreshSaved();
			break;
		case "agent_log":
			if (state.agentLog?.id === push.id) {
				update({ agentLog: { id: push.id, entries: placeEntries(state.agentLog.entries, push.entries) } });
			}
			break;
		case "sign_in":
			update({ signIn: applySignInStep(state.signIn, push.step) });
			break;
		case "open_conversation":
			void openSaved(push.path);
			break;
		case "engine_exit":
			for (const key of Object.keys(state.open)) receiveOutput(key, { type: "agent_exit", message: push.message });
	}
}

async function refreshSaved(): Promise<void> {
	update({ saved: await request("listConversations") });
}

/** Text arrives many times a frame: the state changes once for all of it. */
const buffered: { key: string; output: AgentOutput; at: number }[] = [];

function receiveOutput(key: string, output: AgentOutput): void {
	if (output.type === "response" && output.id) {
		waiting.get(output.id)?.(output);
		waiting.delete(output.id);
		return;
	}
	if (output.type === "agent_exit") rejectWaiting(key, output.message);
	if (buffered.length === 0) scheduleFlush();
	buffered.push({ key, output, at: Date.now() });
}

/** Frames stop while the window is hidden, where a timer goes on. */
function scheduleFlush(): void {
	if (document.hidden) setTimeout(flushOutput, 50);
	else requestAnimationFrame(flushOutput);
}

function flushOutput(): void {
	const batch = buffered.splice(0);
	const open = { ...state.open };
	for (const { key, output, at } of batch) {
		if (open[key]) open[key] = applyOutput(open[key], output, at);
	}
	update({ open });
	for (const { key, output } of batch) afterOutput(key, output);
}

function afterOutput(key: string, output: AgentOutput): void {
	if (output.type === "agent_settled") void settle(key);
	if (output.type === "compaction_end") {
		if (output.errorMessage) toast("error", output.errorMessage);
		void refreshItems(key);
	}
	if (output.type === "extension_error") toast("error", output.error);
	if (output.type === "extension_ui_request" && output.method === "notify") {
		toast(output.notifyType ?? "info", output.message);
	}
	if (output.type === "message_end" && output.message.role === "assistant") void refreshStats(key);
	if (output.type === "extension_ui_request" && "title" in output && output.method !== "setTitle") {
		notifyAway(key, output.title);
	}
}

async function settle(key: string): Promise<void> {
	const conversation = state.open[key];
	if (!conversation) return;
	const page = currentPage(state);
	const isSeen = page?.kind === "conversation" && page.key === key && document.hasFocus();
	if (!isSeen) updateConversation(key, (current) => ({ ...current, unseen: true }));
	notifyAway(key, "Finished");
	await Promise.all([refreshItems(key), refreshStats(key)]);
}

function notifyAway(key: string, body: string): void {
	const conversation = state.open[key];
	if (conversation?.path) void request("notify", titleOf(state.saved, conversation), body, conversation.path);
}

function markSeen(): void {
	const conversation = currentConversation(state);
	if (conversation?.unseen) updateConversation(conversation.key, (current) => ({ ...current, unseen: false }));
}

// Agents

const conversationOf = new Map<string, string>();

/** Sends a command to a conversation's agent and waits for its answer. */
async function call<T extends RpcCommand["type"]>(
	key: string,
	command: Extract<RpcCommand, { type: T }>,
): Promise<CommandResult<T>> {
	requestCount += 1;
	const id = `request-${requestCount}`;
	const answer = new Promise<CommandResult<T>>((resolve, reject) => {
		conversationOf.set(id, key);
		waiting.set(id, (response) => {
			conversationOf.delete(id);
			if (response.success) resolve(("data" in response ? response.data : undefined) as CommandResult<T>);
			else reject(new Error(response.error));
		});
	});
	await request("sendToAgent", key, { ...command, id });
	return answer;
}

function rejectWaiting(key: string, message: string): void {
	for (const [id, owner] of conversationOf) {
		if (owner !== key) continue;
		waiting.get(id)?.({ id, type: "response", command: "exit", success: false, error: message });
		waiting.delete(id);
	}
}

async function connect(key: string): Promise<void> {
	const conversation = state.open[key];
	if (!conversation) return;
	try {
		await request("startAgent", key, conversation.cwd, conversation.path);
		const [agentState, { models }, { levels }, { commands }] = await Promise.all([
			call(key, { type: "get_state" }),
			call(key, { type: "get_available_models" }),
			call(key, { type: "get_available_thinking_levels" }),
			call(key, { type: "get_commands" }),
		]);
		const held = state.open[key]?.sending;
		updateConversation(key, (current) => ({
			...current,
			agent: { kind: "ready" },
			sending: undefined,
			path: agentState.sessionFile,
			name: agentState.sessionName,
			model: agentState.model,
			thinkingLevel: agentState.thinkingLevel,
			thinkingLevels: levels,
			models,
			commands,
		}));
		if (held) void deliver(key, held.text, held.images);
		await refreshStats(key);
	} catch (error) {
		const message = messageOf(error);
		updateConversation(key, (current) => ({ ...takeBack(current), agent: { kind: "stopped", message } }));
	}
}

async function refreshItems(key: string): Promise<void> {
	const history = await call(key, { type: "get_entries" }).catch(() => undefined);
	// A new run may have begun meanwhile: its messages are not in what was read.
	if (history && !state.open[key]?.workingSince) {
		updateConversation(key, (current) => ({ ...current, items: readItems(history) }));
	}
}

async function refreshStats(key: string): Promise<void> {
	const stats = await call(key, { type: "get_session_stats" }).catch(() => undefined);
	if (stats) updateConversation(key, (current) => ({ ...current, stats }));
}

// Conversations

let conversationCount = 0;

/** Opens an empty conversation in a folder, reusing the one that is still empty there. */
export async function startConversation(cwd: string): Promise<void> {
	localStorage.setItem(LAST_FOLDER, cwd);
	const empty = Object.values(state.open).find((conversation) => isEmpty(conversation));
	if (empty?.cwd === cwd && empty.agent.kind !== "stopped") return show({ kind: "conversation", key: empty.key });
	const draft = empty?.draft ?? "";
	if (empty) await closeConversation(empty.key);
	await openConversation(cwd, undefined, draft);
}

export function newConversation(): void {
	const cwd = currentConversation(state)?.cwd ?? localStorage.getItem(LAST_FOLDER) ?? state.info?.home;
	if (cwd) void startConversation(cwd);
}

export async function openSaved(path: string): Promise<void> {
	const known = Object.values(state.open).find((conversation) => conversation.path === path);
	if (known) {
		show({ kind: "conversation", key: known.key });
		markSeen();
		return;
	}
	const cwd = state.saved?.find((summary) => summary.path === path)?.cwd;
	if (cwd) await openConversation(cwd, path);
}

async function openConversation(cwd: string, path?: string, draft = ""): Promise<void> {
	conversationCount += 1;
	const key = `conversation-${conversationCount}`;
	update({ open: { ...state.open, [key]: { ...createConversation(key, cwd, path), draft } } });
	show({ kind: "conversation", key });
	if (path) {
		// The file is read first: its messages show while the agent starts.
		const history = await request("readConversation", path).catch(() => undefined);
		if (history) updateConversation(key, (current) => ({ ...current, items: readItems(history) }));
	}
	if ((await request("getTrust", cwd)) === "undecided") update({ overlay: { kind: "trust", key, cwd } });
	else await connect(key);
}

export async function decideTrust(key: string, cwd: string, trusted: boolean): Promise<void> {
	update({ overlay: undefined });
	await request("setTrust", cwd, trusted);
	await connect(key);
}

export function restart(key: string): void {
	updateConversation(key, (current) => ({ ...current, agent: { kind: "starting" } }));
	void connect(key);
}

async function closeConversation(key: string): Promise<void> {
	await request("stopAgent", key);
	const { [key]: _closed, ...open } = state.open;
	const isOther = (page: Page) => page.kind !== "conversation" || page.key !== key;
	const history = state.history.filter(isOther);
	const before = state.history.slice(0, state.position + 1).filter(isOther).length;
	update({ open, history, position: Math.max(before - 1, history.length > 0 ? 0 : -1) });
}

export function isEmpty(conversation: Conversation): boolean {
	return conversation.items.every(({ message }) => message.role === "system") && !conversation.sending;
}

export function titleOf(saved: AppState["saved"], conversation: Conversation): string {
	if (conversation.name) return conversation.name;
	const summary = saved?.find(({ path }) => path === conversation.path);
	if (summary) return summary.title;
	if (isEmpty(conversation)) return "New conversation";
	if (conversation.sending) return conversation.sending.text;
	// Without a message to the model the conversation is not saved yet.
	const first = conversation.items.find(({ message }) => message.role === "bashExecution")?.message;
	return first?.role === "bashExecution" ? `! ${first.command}` : "Conversation";
}

export async function renameConversation(path: string, name: string): Promise<void> {
	update({ overlay: undefined });
	await openSaved(path);
	const conversation = Object.values(state.open).find((open) => open.path === path);
	if (conversation) await attempt(call(conversation.key, { type: "set_session_name", name }));
}

export async function deleteConversation(path: string): Promise<void> {
	update({ overlay: undefined });
	const open = Object.values(state.open).find((conversation) => conversation.path === path);
	if (open) await closeConversation(open.key);
	await attempt(request("trashConversation", path));
	if (!currentPage(state)) newConversation();
}

// What the user does in a conversation

export async function send(key: string, text: string, images: ImageContent[]): Promise<void> {
	const conversation = state.open[key];
	if (!conversation) return;
	setDraft(key, "");
	// `connect` delivers it once the agent is ready.
	if (conversation.agent.kind === "starting") {
		return updateConversation(key, (current) => ({ ...current, sending: { text, images } }));
	}
	await deliver(key, text, images);
}

async function deliver(key: string, text: string, images: ImageContent[]): Promise<void> {
	if (text.startsWith("!") && images.length === 0) {
		const isPrivate = text.startsWith("!!");
		const command = text.slice(isPrivate ? 2 : 1).trim();
		updateConversation(key, (current) => ({ ...current, workingSince: Date.now() }));
		await attempt(call(key, { type: "bash", command, excludeFromContext: isPrivate }));
		updateConversation(key, (current) => ({ ...current, workingSince: undefined }));
		return refreshItems(key);
	}
	const isQueued = state.open[key]?.workingSince !== undefined;
	if (!isQueued) updateConversation(key, (current) => ({ ...current, sending: { text, images } }));
	try {
		const { disposition } = await call(key, {
			type: "prompt",
			message: text,
			images,
			// The agent may have begun to work since the page last heard from it.
			streamingBehavior: "steer",
		});
		// A command of an extension leaves no message, and a queued one shows as such.
		if (disposition !== "started") updateConversation(key, (current) => ({ ...current, sending: undefined }));
	} catch (error) {
		updateConversation(key, (current) => ({ ...current, sending: undefined, draft: current.draft || text }));
		toast("error", messageOf(error));
	}
}

/** Stops the work and gives queued messages back to the composer. */
export async function stop(key: string): Promise<void> {
	if (state.open[key]?.agent.kind === "starting") return updateConversation(key, takeBack);
	const queued = await attempt(call(key, { type: "clear_queue" }));
	const texts = [...(queued?.steering ?? []), ...(queued?.followUp ?? [])];
	if (texts.length > 0) {
		updateConversation(key, (current) => ({
			...current,
			draft: [current.draft, ...texts].filter(Boolean).join("\n"),
		}));
	}
	await Promise.all([attempt(call(key, { type: "abort" })), attempt(call(key, { type: "abort_bash" }))]);
}

export function setDraft(key: string, draft: string): void {
	updateConversation(key, (current) => ({ ...current, draft }));
}

export async function setModel(key: string, model: AgentModel): Promise<void> {
	const changed = await attempt(call(key, { type: "set_model", provider: model.provider, modelId: model.id }));
	if (!changed) return;
	const [agentState, { levels }] = await Promise.all([
		call(key, { type: "get_state" }),
		call(key, { type: "get_available_thinking_levels" }),
	]);
	updateConversation(key, (current) => ({
		...current,
		model: agentState.model,
		thinkingLevel: agentState.thinkingLevel,
		thinkingLevels: levels,
	}));
	await refreshStats(key);
}

export async function setThinkingLevel(key: string, level: ThinkingLevel): Promise<void> {
	updateConversation(key, (current) => ({ ...current, thinkingLevel: level }));
	await attempt(call(key, { type: "set_thinking_level", level }));
}

export async function compact(key: string): Promise<void> {
	await attempt(call(key, { type: "compact" }));
	await refreshStats(key);
}

/** Begins again from one of the user's messages in a new session file, with that message back in the composer. */
export async function forkFrom(key: string, entryId: string): Promise<void> {
	const fork = await attempt(call(key, { type: "fork", entryId }));
	if (!fork || fork.cancelled) return;
	const agentState = await call(key, { type: "get_state" });
	updateConversation(key, (current) => ({
		...current,
		path: agentState.sessionFile,
		name: agentState.sessionName,
		draft: fork.text,
	}));
	await Promise.all([refreshItems(key), refreshStats(key)]);
	toast("info", "New conversation from that message. The original is unchanged.");
}

export async function exportHtml(key: string): Promise<void> {
	const exported = await attempt(call(key, { type: "export_html" }));
	if (exported) await attempt(request("showInFolder", exported.path));
}

export function answerQuestion(key: string, response: RpcExtensionUIResponse): void {
	updateConversation(key, (current) => ({
		...current,
		questions: current.questions.filter(({ id }) => id !== response.id),
	}));
	void request("sendToAgent", key, response);
}

/** Accounts changed: the agents read their models again when they start. */
export function restartIdleAgents(): void {
	for (const conversation of Object.values(state.open)) {
		if (conversation.workingSince || conversation.agent.kind === "starting") continue;
		void request("stopAgent", conversation.key).then(() => restart(conversation.key));
	}
}

// Getting around

export function show(page: Page): void {
	const current = currentPage(state);
	const isSame =
		current?.kind === page.kind &&
		(page.kind !== "conversation" || (current.kind === "conversation" && current.key === page.key));
	if (window.innerWidth < NARROW_WIDTH) update({ sidebar: false });
	if (isSame) return;
	const history = [...state.history.slice(0, state.position + 1), page];
	update({ history, position: history.length - 1 });
}

export function travel(steps: -1 | 1): void {
	const position = state.position + steps;
	if (!state.history[position]) return;
	update({ position });
	markSeen();
}

export function toggleSidebar(): void {
	const sidebar = !state.sidebar;
	localStorage.setItem(SIDEBAR, sidebar ? "open" : "closed");
	update({ sidebar });
}

export function setGrouping(grouping: AppState["grouping"]): void {
	localStorage.setItem(GROUPING, grouping);
	update({ grouping });
}

export function setOverlay(overlay: Overlay | undefined): void {
	update({ overlay });
}

export function clearSignIn(): void {
	update({ signIn: [] });
}

function applySignInStep(steps: SignInStep[], step: SignInStep): SignInStep[] {
	if (step.kind === "withdrawn") return steps.filter((known) => !("id" in known) || known.id !== step.id);
	return [...steps, step];
}

// Side panel

export function togglePanel(): void {
	update({ panel: !state.panel });
}

const AGENTS: PanelTab = { kind: "agents" };
const CHANGES: PanelTab = { kind: "changes" };

/** The tab a conversation's panel shows: its agents when it has any, until the user chooses. */
export function currentTab({ tabs }: AppState, conversation: Conversation): PanelTab {
	const hasAgents = Object.values(conversation.agents).some((agents) => agents.length > 0);
	return tabs[conversation.key] ?? (hasAgents ? AGENTS : CHANGES);
}

export function openTab(key: string, tab: PanelTab): void {
	update({ panel: true, tabs: { ...state.tabs, [key]: tab } });
}

/** Follows the conversation of an AgentMesh agent until the returned function is called. */
export function watchAgent(id: string): () => void {
	update({ agentLog: { id, entries: [] } });
	void attempt(request("watchMeshAgent", id));
	return () => {
		update({ agentLog: undefined });
		void request("leaveMeshAgent");
	};
}

/** Lines arrive in order, except when one is written again. */
function placeEntries(known: AgentLogEntry[], arrived: AgentLogEntry[]): AgentLogEntry[] {
	const entries = new Map(known.map((entry) => [entry.n, entry]));
	for (const entry of arrived) entries.set(entry.n, entry);
	return [...entries.values()].sort((a, b) => a.n - b.n);
}

// Messages to the user

let toastCount = 0;

export function toast(tone: Toast["tone"], text: string): void {
	toastCount += 1;
	const id = toastCount;
	update({ toasts: [...state.toasts, { id, tone, text: stripAnsi(text) }] });
	setTimeout(() => closeToast(id), TOAST_MS);
}

export function closeToast(id: number): void {
	update({ toasts: state.toasts.filter((shown) => shown.id !== id) });
}

/** The result, or undefined after telling the user why it failed. */
export async function attempt<T>(work: Promise<T>): Promise<T | undefined> {
	try {
		return await work;
	} catch (error) {
		toast("error", messageOf(error));
		return undefined;
	}
}

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
