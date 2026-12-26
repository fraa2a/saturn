/** The agent processes: each open conversation is one Saturn in RPC mode, run by the engine's own Node. */

import { type ChildProcess, spawn } from "node:child_process";
import type { AgentCommand, AgentOutput } from "../shared/api.ts";
import { readLines } from "./lines.ts";
import { AGENT_ENTRY } from "./runtime.ts";

/** Enough of the error output to explain why an agent stopped. */
const MAX_ERROR_LENGTH = 4000;

export class Agents {
	private readonly processes = new Map<string, ChildProcess>();
	private readonly onOutput: (key: string, output: AgentOutput) => void;

	constructor(onOutput: (key: string, output: AgentOutput) => void) {
		this.onOutput = onOutput;
	}

	start(key: string, cwd: string, sessionPath?: string): void {
		if (this.processes.has(key)) return;
		const session = sessionPath ? ["--session", sessionPath] : [];
		const child = spawn(process.execPath, [AGENT_ENTRY, ...session], {
			cwd,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.processes.set(key, child);

		readLines(child.stdout, (line) => this.onOutput(key, JSON.parse(line) as AgentOutput));
		let errors = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (text: string) => {
			errors = (errors + text).slice(-MAX_ERROR_LENGTH);
		});
		// A write after the process ended fails here; its exit is reported below.
		child.stdin.on("error", () => {});
		const end = (message: string) => {
			// A stopped agent was already removed, and its key may belong to a new process.
			if (this.processes.get(key) !== child) return;
			this.processes.delete(key);
			this.onOutput(key, { type: "agent_exit", message });
		};
		child.on("error", (error) => end(error.message));
		child.on("close", (code) => end(errors.trim() || `Saturn stopped with code ${code}.`));
	}

	send(key: string, command: AgentCommand): void {
		const child = this.processes.get(key);
		if (!child?.stdin) throw new Error("This conversation's agent is not running.");
		child.stdin.write(`${JSON.stringify(command)}\n`);
	}

	/** Closes the agent's input: it saves, stops its commands and exits. */
	stop(key: string): void {
		const child = this.processes.get(key);
		this.processes.delete(key);
		child?.stdin?.end();
	}

	stopAll(): void {
		for (const key of [...this.processes.keys()]) this.stop(key);
	}
}
