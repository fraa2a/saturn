// A JSON-line child process that starts again by itself, with a growing pause, when it stops.

import type { ExitResult, Launch, LaunchedProcess } from "./process.ts";
import { summarizeStderr } from "./process.ts";

export type StreamState =
	| { kind: "closed" }
	| { kind: "connecting" }
	| { kind: "live" }
	| { kind: "stopped"; retryAt: number; reason: string }
	| { kind: "missing" }
	| { kind: "old" };

export interface StreamHandlers {
	onLine(line: string): void;
	onState(state: StreamState): void;
}

export const BACKOFF_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
/** A stream that stayed up this long before it stopped starts the pauses again from the shortest. */
export const STABLE_MS = 30_000;

// What the command line of AgentMesh says when `feed` or one of its options does not exist.
const UNKNOWN_COMMAND = /no such (command|option)|unknown (command|option)|invalid choice|unrecognized arguments/i;

/** Keeps `agentmesh <args>` running between `start()` and `stop()`, and reports what it prints and how it is. */
export class ReconnectingStream {
	private readonly launch: Launch;
	private readonly args: string[];
	private readonly handlers: StreamHandlers;
	private process: LaunchedProcess | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private generation = 0;
	private attempt = 0;
	private liveSince = 0;
	private running = false;

	constructor(launch: Launch, args: string[], handlers: StreamHandlers) {
		this.launch = launch;
		this.args = args;
		this.handlers = handlers;
	}

	/** Starts the process. Does nothing when it is already started. */
	start(): void {
		if (this.running) return;
		this.running = true;
		this.attempt = 0;
		this.connect();
	}

	/** Stops the process and any pause before the next try. */
	stop(): void {
		if (!this.running) return;
		this.running = false;
		this.generation++;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.process?.stop();
		this.process = null;
		this.handlers.onState({ kind: "closed" });
	}

	private connect(): void {
		this.timer = null;
		const generation = ++this.generation;
		this.liveSince = 0;
		this.handlers.onState({ kind: "connecting" });
		this.process = this.launch(this.args, {
			onLine: (line) => {
				if (generation !== this.generation) return;
				if (this.liveSince === 0) {
					this.liveSince = Date.now();
					this.handlers.onState({ kind: "live" });
				}
				this.handlers.onLine(line);
			},
			onExit: (result) => {
				if (generation === this.generation) this.exited(result);
			},
		});
	}

	private exited(result: ExitResult): void {
		this.process = null;
		if (result.kind === "missing") {
			this.running = false;
			this.handlers.onState({ kind: "missing" });
			return;
		}
		if (this.liveSince === 0 && result.code !== 0 && UNKNOWN_COMMAND.test(result.stderr)) {
			this.running = false;
			this.handlers.onState({ kind: "old" });
			return;
		}
		if (this.liveSince > 0 && Date.now() - this.liveSince >= STABLE_MS) this.attempt = 0;
		const pause = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)]!;
		this.attempt++;
		const reason = result.code === 0 ? "it ended" : summarizeStderr(result.stderr, result.code);
		this.handlers.onState({ kind: "stopped", retryAt: Date.now() + pause, reason });
		this.timer = setTimeout(() => this.connect(), pause);
		this.timer.unref();
	}
}
