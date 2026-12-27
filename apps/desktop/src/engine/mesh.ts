/** The agents of AgentMesh runs, through the `agentmesh` command: their conversations, and what the user tells them. */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { AgentLogEntry } from "../shared/api.ts";
import { readLines } from "./lines.ts";

const run = promisify(execFile);
/** A conversation arrives whole at first: its lines go to the page together. */
const BATCH_MS = 60;

export class MeshLog {
	private process: ChildProcess | undefined;
	private readonly onEntries: (id: string, entries: AgentLogEntry[]) => void;

	constructor(onEntries: (id: string, entries: AgentLogEntry[]) => void) {
		this.onEntries = onEntries;
	}

	watch(id: string): void {
		this.leave();
		const child = spawn("agentmesh", ["agent", "log", id, "--follow"], {
			stdio: ["pipe", "pipe", "ignore"],
			windowsHide: true,
		});
		this.process = child;
		let batch: AgentLogEntry[] = [];
		const flush = () => {
			if (this.process === child) this.onEntries(id, batch);
			batch = [];
		};
		readLines(child.stdout, (line) => {
			const message = JSON.parse(line) as { type: string } & AgentLogEntry;
			if (message.type !== "entry") return;
			if (batch.length === 0) setTimeout(flush, BATCH_MS);
			const { n, kind, text, ok } = message;
			batch.push({ n, kind, text, ok });
		});
		child.stdin.on("error", () => {});
		const fail = (text: string) =>
			this.onEntries(id, [{ n: Number.MAX_SAFE_INTEGER, kind: "error", text, ok: null }]);
		child.on("error", (error) => fail(explain(error)));
		child.on("exit", (code) => {
			if (code) fail("AgentMesh could not read this conversation.");
		});
	}

	leave(): void {
		// The command ends with its input.
		this.process?.stdin?.end();
		this.process = undefined;
	}
}

export async function messageMeshAgent(id: string, text: string): Promise<void> {
	await agentmesh("say", id, "--", text);
}

export async function stopMeshAgent(id: string): Promise<void> {
	await agentmesh("interrupt", id);
}

async function agentmesh(...args: string[]): Promise<void> {
	await run("agentmesh", ["agent", ...args], { windowsHide: true }).catch((error: Error) => {
		throw new Error(explain(error));
	});
}

function explain(error: NodeJS.ErrnoException & { stderr?: string }): string {
	if (error.code === "ENOENT") return "AgentMesh is not installed.";
	// The reason is drawn inside a box.
	const reason = error.stderr
		?.replace(/[\u2500-\u257f]/gu, " ")
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line && !/^(error|usage):?/iu.test(line));
	return reason ?? error.message;
}
