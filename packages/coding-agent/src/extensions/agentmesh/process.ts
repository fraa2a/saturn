// Runs `agentmesh` commands: streaming JSON lines, short actions, and JSON responses. Children end with Saturn.

import { type ChildProcess, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { spawnProcess } from "../../utils/child-process.ts";
import { type ChatProvider, parseChatProviders, parseChatStart, type StartedChat } from "./protocol.ts";
import { cleanLine } from "./text.ts";

export type ExitResult = { kind: "missing" } | { kind: "exited"; code: number | null; stderr: string };

export interface ProcessHandlers {
	onLine(line: string): void;
	onExit(result: ExitResult): void;
}

export interface LaunchedProcess {
	/** Close its stdin (the contract's way to stop), then end it if it lingers. */
	stop(): void;
}

/** Starts `agentmesh <args>` and reports its stdout line by line. */
export type Launch = (args: string[], handlers: ProcessHandlers) => LaunchedProcess;

export type CommandResult = { kind: "ok" } | { kind: "failed"; message: string };

export type ChatProvidersResult =
	| { kind: "ok"; providers: ChatProvider[] }
	| { kind: "missing" }
	| { kind: "old" }
	| { kind: "failed"; message: string };

export interface StartChatOptions {
	provider: string;
	model: string | null;
	cwd: string;
	prompt: string;
}

export type StartChatResult =
	| { kind: "ok"; chat: StartedChat }
	| { kind: "missing" }
	| { kind: "old" }
	| { kind: "failed"; message: string };

/** What the command line of AgentMesh says when a subcommand or option does not exist. */
export const UNKNOWN_COMMAND =
	/no such (command|option)|unknown (command|option)|invalid choice|unrecognized arguments/i;

const COMMAND = "agentmesh";
const STOP_GRACE_MS = 1000;
const COMMAND_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5000;
const STDERR_LIMIT = 8192;
const STDOUT_LIMIT = 65_536;

const children = new Set<ChildProcess>();
let exitHookInstalled = false;

function killTree(child: ChildProcess): void {
	if (child.pid === undefined || child.exitCode !== null) return;
	// On Windows `kill` ends only the process it started, and a launcher can have started the real one.
	if (process.platform === "win32") {
		const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
		spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
	} else {
		child.kill("SIGKILL");
	}
}

function installExitHook(): void {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.on("exit", () => {
		for (const child of children) killTree(child);
	});
}

function start(args: string[]): ChildProcess {
	installExitHook();
	const child = spawnProcess(COMMAND, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
	children.add(child);
	child.once("close", () => children.delete(child));
	// A closed pipe is the normal end of a stopped child.
	child.stdin?.on("error", () => {});
	return child;
}

/** Collects stderr up to a limit, so a chatty child cannot grow memory. */
function collectStderr(child: ChildProcess): () => string {
	const decoder = new StringDecoder("utf8");
	let stderr = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		if (stderr.length < STDERR_LIMIT) stderr += decoder.write(chunk);
	});
	return () => stderr;
}

/** Launches `agentmesh` for a stream of JSON lines (UTF-8, one object per line). */
export const spawnAgentmesh: Launch = (args, handlers) => {
	const child = start(args);
	const stderr = collectStderr(child);
	const decoder = new StringDecoder("utf8");
	let pending = "";
	let finished = false;

	const emit = (line: string) => {
		const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
		if (trimmed) handlers.onLine(trimmed);
	};
	child.stdout?.on("data", (chunk: Buffer) => {
		pending += decoder.write(chunk);
		let newline = pending.indexOf("\n");
		while (newline >= 0) {
			emit(pending.slice(0, newline));
			pending = pending.slice(newline + 1);
			newline = pending.indexOf("\n");
		}
	});
	const finish = (result: ExitResult) => {
		if (finished) return;
		finished = true;
		pending += decoder.end();
		if (pending) emit(pending);
		handlers.onExit(result);
	};
	child.once("error", (error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") finish({ kind: "missing" });
		else finish({ kind: "exited", code: null, stderr: error.message });
	});
	child.once("close", (code) => finish({ kind: "exited", code, stderr: stderr() }));

	return {
		stop() {
			child.stdin?.end();
			const timer = setTimeout(() => killTree(child), STOP_GRACE_MS);
			timer.unref();
			child.once("close", () => clearTimeout(timer));
		},
	};
};

/** The first meaningful line of a command's stderr: tables drawn around it and a bare "Error" title are skipped. */
export function summarizeStderr(stderr: string, code: number | null): string {
	for (const raw of stderr.split("\n")) {
		const line = cleanLine(raw.replace(/[\u2500-\u257f]/g, " "));
		if (line && !/^error:?$/i.test(line) && !/^usage:/i.test(line)) return line;
	}
	return code === null ? "the command did not finish" : `the command exited with code ${code}`;
}

/** Runs `agentmesh <args>` to its end: ok when it exits with 0, else the reason in one line. */
export function runAgentmesh(args: string[]): Promise<CommandResult> {
	return new Promise((resolve) => {
		const child = start(args);
		const stderr = collectStderr(child);
		const timer = setTimeout(() => {
			killTree(child);
			resolve({ kind: "failed", message: "AgentMesh did not answer in time" });
		}, COMMAND_TIMEOUT_MS);
		timer.unref();
		child.stdout?.resume();
		child.stdin?.end();
		let settled = false;
		const settle = (result: CommandResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		child.once("error", (error: NodeJS.ErrnoException) => {
			const message = error.code === "ENOENT" ? "AgentMesh is not installed" : error.message;
			settle({ kind: "failed", message });
		});
		child.once("close", (code) => {
			if (code === 0) settle({ kind: "ok" });
			else settle({ kind: "failed", message: summarizeStderr(stderr(), code) });
		});
	});
}

/** Sends a message to an agent. A message that starts with a dash goes after `--` so it is not read as an option. */
export function sayToAgent(session: string, message: string): Promise<CommandResult> {
	const tail = message.startsWith("-") ? ["--", message] : [message];
	return runAgentmesh(["agent", "say", session, ...tail]);
}

/** Interrupts the current turn of an agent. */
export function interruptAgent(session: string): Promise<CommandResult> {
	return runAgentmesh(["agent", "interrupt", session]);
}

type JsonCommandResult =
	| { kind: "ok"; stdout: string }
	| { kind: "missing" }
	| { kind: "old" }
	| { kind: "failed"; message: string };

function runAgentmeshJson(args: string[]): Promise<JsonCommandResult> {
	return new Promise((resolve) => {
		const child = start(args);
		const stderr = collectStderr(child);
		const outDecoder = new StringDecoder("utf8");
		let stdout = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			if (stdout.length < STDOUT_LIMIT) stdout += outDecoder.write(chunk);
		});
		const timer = setTimeout(() => {
			killTree(child);
			settle({ kind: "failed", message: "AgentMesh did not answer in time" });
		}, COMMAND_TIMEOUT_MS);
		timer.unref();
		child.stdin?.end();
		let settled = false;
		const settle = (result: JsonCommandResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") settle({ kind: "missing" });
			else settle({ kind: "failed", message: error.message });
		});
		child.once("close", (code) => {
			stdout += outDecoder.end();
			if (code === 0) {
				settle({ kind: "ok", stdout });
				return;
			}
			const errText = stderr();
			if (UNKNOWN_COMMAND.test(errText)) {
				settle({ kind: "old" });
				return;
			}
			settle({ kind: "failed", message: summarizeStderr(errText, code) });
		});
	});
}

function firstJsonLine(stdout: string): string {
	for (const raw of stdout.split("\n")) {
		const trimmed = raw.trim();
		if (trimmed) return trimmed;
	}
	return "";
}

/** Lists chat programs, their readiness and models via `agentmesh chat providers`. */
export async function listChatProviders(): Promise<ChatProvidersResult> {
	const result = await runAgentmeshJson(["chat", "providers"]);
	if (result.kind !== "ok") return result;
	const providers = parseChatProviders(firstJsonLine(result.stdout));
	if (providers === null) return { kind: "failed", message: "AgentMesh returned an invalid provider list" };
	return { kind: "ok", providers };
}

/** Starts a direct chat via `agentmesh chat start`, passing the prompt through a temporary file. */
export async function startChat(options: StartChatOptions): Promise<StartChatResult> {
	let dir: string;
	let promptFile: string;
	try {
		dir = mkdtempSync(join(tmpdir(), "saturn-chat-"));
		promptFile = join(dir, "prompt.txt");
		writeFileSync(promptFile, options.prompt, { encoding: "utf8", mode: 0o600 });
	} catch (error) {
		return {
			kind: "failed",
			message: error instanceof Error ? error.message : "Could not write temporary prompt file",
		};
	}
	try {
		const args = ["chat", "start", "--provider", options.provider];
		if (options.model) args.push("--model", options.model);
		if (options.cwd) args.push("--path", options.cwd);
		args.push("--prompt-file", promptFile);
		const result = await runAgentmeshJson(args);
		if (result.kind !== "ok") return result;
		const chat = parseChatStart(firstJsonLine(result.stdout));
		if (chat === null) return { kind: "failed", message: "AgentMesh returned an invalid chat response" };
		return { kind: "ok", chat };
	} finally {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
}

/** Checks whether the `agentmesh` command is installed on PATH (false only on ENOENT). */
export function isAgentmeshAvailable(): Promise<boolean> {
	return new Promise((resolve) => {
		const child = start(["--version"]);
		const timer = setTimeout(() => {
			killTree(child);
			settle(true);
		}, PROBE_TIMEOUT_MS);
		timer.unref();
		child.stdout?.resume();
		child.stderr?.resume();
		child.stdin?.end();
		let settled = false;
		const settle = (available: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(available);
		};
		child.once("error", (error: NodeJS.ErrnoException) => {
			settle(error.code !== "ENOENT");
		});
		child.once("close", () => settle(true));
	});
}
