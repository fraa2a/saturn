/** The contract between the page, the shell around it (src-tauri) and the engine (src/engine). */

import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";

/** A saved conversation, as the sidebar and the search show it. */
export interface ConversationSummary {
	/** The session file, which is also the conversation's identity in the app. */
	path: string;
	cwd: string;
	title: string;
	/** Start of the first message and of what follows, for the search. */
	text: string;
	modified: number;
}

/** What a session file holds, read without starting an agent. */
export interface ConversationHistory {
	entries: SessionEntry[];
	leafId: string | null;
}

/** Everything an agent process writes to its output, plus its end. */
export type AgentOutput =
	| RpcResponse
	| RpcExtensionUIRequest
	| JsonAgentSessionEvent
	| { type: "bash_execution_update"; id?: string; delta: string }
	| { type: "extension_error"; extensionPath: string; event: string; error: string }
	| { type: "agent_exit"; message: string };

/** The data of a successful response to a command. */
export type CommandResult<T extends RpcCommand["type"]> = Extract<
	RpcResponse,
	{ command: T; success: true }
> extends infer R
	? R extends { data: infer D }
		? D
		: undefined
	: never;

export type AgentCommand = RpcCommand | RpcExtensionUIResponse;

export type TrustState = "trusted" | "untrusted" | "undecided" | "not_needed";

export interface ChangedFile {
	path: string;
	status: "added" | "modified" | "deleted" | "renamed" | "untracked";
	additions: number;
	deletions: number;
	/** Unified diff, or empty for a binary file. */
	patch: string;
}

export type WorkspaceChanges =
	| { kind: "changes"; root: string; branch: string; files: ChangedFile[] }
	| { kind: "not_a_repository" };

export interface Account {
	id: string;
	name: string;
	/** How the user is signed in now. */
	connected?: "account" | "api_key" | "environment";
	canSignIn: boolean;
	canUseKey: boolean;
}

/** A question or a notice of a sign-in under way. */
export type SignInStep =
	| { kind: "ask"; id: string; secret: boolean; message: string; placeholder?: string }
	| { kind: "choose"; id: string; message: string; options: { id: string; label: string; description?: string }[] }
	| { kind: "withdrawn"; id: string }
	| { kind: "browser"; url: string; instructions?: string }
	| { kind: "code"; code: string; url: string }
	| { kind: "info"; message: string };

export interface InstalledPlugin {
	source: string;
	scope: "user" | "project";
	installed: boolean;
}

export interface Preferences {
	autoCompaction: boolean;
	autoRetry: boolean;
	projectTrust: "ask" | "always" | "never";
}

export interface AppInfo {
	version: string;
	agentVersion: string;
	dataFolder: string;
	home: string;
}

/** One line of the conversation of an AgentMesh agent. */
export interface AgentLogEntry {
	/** Its place in the conversation. A later line with the same number replaces it. */
	n: number;
	kind: "user" | "assistant" | "tool" | "notice" | "error";
	text: string;
	/** Whether a tool succeeded, on the line with its result. */
	ok: boolean | null;
}

/** What the engine does. Each is one function there with the same name. */
export interface EngineRequests {
	appInfo(): AppInfo;
	listConversations(): ConversationSummary[];
	readConversation(path: string): ConversationHistory;

	/** Starts an agent under `key`. Without `sessionPath` it begins a new conversation, saved at its first message. */
	startAgent(key: string, cwd: string, sessionPath?: string): void;
	sendToAgent(key: string, command: AgentCommand): void;
	stopAgent(key: string): void;
	/** Asked by the shell when a page loads: the conversations of the page before it are gone. */
	stopAllAgents(): void;

	getTrust(cwd: string): TrustState;
	setTrust(cwd: string, trusted: boolean): void;
	listFiles(cwd: string): string[];
	readImage(path: string): { mimeType: string; data: string } | undefined;
	readChanges(cwd: string): WorkspaceChanges;

	/** Follows the conversation of an AgentMesh agent, in place of the one followed before. */
	watchMeshAgent(id: string): void;
	leaveMeshAgent(): void;
	/** Tells an AgentMesh agent something. One that ended continues with it. */
	messageMeshAgent(id: string, text: string): void;
	stopMeshAgent(id: string): void;

	listAccounts(): Account[];
	/** Resolves once signed in, and rejects with the reason otherwise. */
	signIn(providerId: string, method: "account" | "api_key"): void;
	answerSignIn(id: string, value: string): void;
	cancelSignIn(): void;
	signOut(providerId: string): void;

	listPlugins(cwd: string): InstalledPlugin[];
	installPlugin(source: string): void;
	removePlugin(source: string): void;

	getPreferences(): Preferences;
	setPreferences(preferences: Preferences): void;
	/** The model new conversations start with, here and in the terminal. */
	setDefaultModel(provider: string, modelId: string): void;
}

/** What only the system can do. The shell does it, in src-tauri/src/system.rs. */
export interface SystemRequests {
	/** Moves the session file to the recycle bin. */
	trashConversation(path: string): void;
	chooseFolder(): string | null;
	chooseFiles(cwd: string): string[];
	/** Paths of the files copied in the file manager: a page sees their content only. */
	copiedFiles(): string[];
	openPath(path: string): void;
	showInFolder(path: string): void;
	openLink(url: string): void;
	/** Shows a notification while the window is in the background. A click opens the conversation. */
	notify(title: string, body: string, conversation: string): void;
}

export type Requests = EngineRequests & SystemRequests;
export type RequestName = keyof Requests;

/** What the page is told unasked. */
export type Push =
	| { kind: "agent"; key: string; output: AgentOutput }
	| { kind: "conversations_changed" }
	| { kind: "agent_log"; id: string; entries: AgentLogEntry[] }
	| { kind: "sign_in"; step: SignInStep }
	| { kind: "open_conversation"; path: string }
	/** The engine ended, and its agents with it. The next request starts it again. */
	| { kind: "engine_exit"; message: string };
