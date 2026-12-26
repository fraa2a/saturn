// Runs `agentmesh` commands: long ones that print JSON lines, short ones whose output is read whole. Children end with Saturn.

import { type ChildProcess, spawnSync } from "node:child_process";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { spawnProcess } from "../../utils/child-process.ts";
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

export type CommandResult = { kind: "ok"; output: string } | { kind: "failed"; message: string };

const COMMAND = "agentmesh";
const STOP_GRACE_MS = 1000;
const COMMAND_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5000;
const STDERR_LIMIT = 8192;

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

function start(args: string[], cwd?: string): ChildProcess {
	installExitHook();
	const child = spawnProcess(COMMAND, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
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

/** Runs `agentmesh <args>` to its end, in `cwd` if given: ok when it exits with 0, else the reason in one line. */
export function runAgentmesh(args: string[], cwd?: string): Promise<CommandResult> {
	return new Promise((resolve) => {
		const child = start(args, cwd);
		const stderr = collectStderr(child);
		const timer = setTimeout(() => {
			killTree(child);
			resolve({ kind: "failed", message: "AgentMesh did not answer in time" });
		}, COMMAND_TIMEOUT_MS);
		timer.unref();
		const decoder = new StringDecoder("utf8");
		let output = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			output += decoder.write(chunk);
		});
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
			if (code === 0) settle({ kind: "ok", output: output + decoder.end() });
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
