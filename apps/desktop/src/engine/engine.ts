/**
 * The engine: a Node process beside the window, where the code of Saturn runs. The shell writes one request a line to
 * its input, `{ id, name, args }`, and reads back `{ id, result }` or `{ id, error }`, and `{ push }` for news.
 */

import { Console } from "node:console";
import { homedir } from "node:os";
import { getAgentDir, VERSION } from "@earendil-works/pi-coding-agent";
import type { EngineRequests, Push } from "../shared/api.ts";
import { Accounts } from "./accounts.ts";
import { Agents } from "./agents.ts";
import { listConversations, readConversation, watchConversations } from "./conversations.ts";
import { readLines } from "./lines.ts";
import { MeshLog, messageMeshAgent, stopMeshAgent } from "./mesh.ts";
import {
	getPreferences,
	installPlugin,
	listPlugins,
	removePlugin,
	setDefaultModel,
	setPreferences,
} from "./plugins.ts";
import { getTrust, listFiles, readChanges, readImage, setTrust } from "./workspace.ts";

declare const APP_VERSION: string;

type Handlers = {
	[N in keyof EngineRequests]: (
		...args: Parameters<EngineRequests[N]>
	) => ReturnType<EngineRequests[N]> | Promise<ReturnType<EngineRequests[N]>>;
};

interface Request {
	id: number;
	name: keyof EngineRequests;
	args: unknown[];
}

// The output belongs to the protocol: whatever a library prints goes beside it.
globalThis.console = new Console(process.stderr, process.stderr);

const agents = new Agents((key, output) => push({ kind: "agent", key, output }));
const meshLog = new MeshLog((id, entries) => push({ kind: "agent_log", id, entries }));
const accounts = new Accounts((step) => push({ kind: "sign_in", step }));

const handlers: Handlers = {
	appInfo: () => ({ version: APP_VERSION, agentVersion: VERSION, dataFolder: getAgentDir(), home: homedir() }),
	listConversations,
	readConversation,

	startAgent: (key, cwd, sessionPath) => agents.start(key, cwd, sessionPath),
	sendToAgent: (key, command) => agents.send(key, command),
	stopAgent: (key) => agents.stop(key),
	stopAllAgents: () => {
		agents.stopAll();
		meshLog.leave();
	},

	getTrust,
	setTrust,
	listFiles,
	readImage,
	readChanges,

	watchMeshAgent: (id) => meshLog.watch(id),
	leaveMeshAgent: () => meshLog.leave(),
	messageMeshAgent,
	stopMeshAgent,

	listAccounts: () => accounts.list(),
	signIn: (providerId, method) => accounts.signIn(providerId, method),
	answerSignIn: (id, value) => accounts.answer(id, value),
	cancelSignIn: () => accounts.cancel(),
	signOut: (providerId) => accounts.signOut(providerId),

	listPlugins,
	installPlugin,
	removePlugin,

	getPreferences,
	setPreferences,
	setDefaultModel,
};

readLines(process.stdin, (line) => void answer(JSON.parse(line) as Request));
// The shell is gone, also when it crashed: the agents save and end with their input.
process.stdin.on("end", () => {
	agents.stopAll();
	meshLog.leave();
	process.exit(0);
});
await watchConversations(() => push({ kind: "conversations_changed" }));

async function answer({ id, name, args }: Request): Promise<void> {
	try {
		const result = await (handlers[name] as (...args: unknown[]) => unknown)(...args);
		write({ id, result });
	} catch (error) {
		write({ id, error: error instanceof Error ? error.message : String(error) });
	}
}

function push(message: Push): void {
	write({ push: message });
}

function write(message: object): void {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}
