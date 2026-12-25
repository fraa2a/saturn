// The live list of runs and agents, from `agentmesh feed`. The process runs only while someone holds it.

import type { Launch } from "./process.ts";
import { type FeedAgent, type FeedRun, parseFeedLine } from "./protocol.ts";
import { ReconnectingStream, type StreamState } from "./stream.ts";

export interface FeedSnapshot {
	state: StreamState;
	runs: readonly FeedRun[];
	agents: readonly FeedAgent[];
	/** Grows with every `agents` message received from the live feed; 0 before the first one. */
	version: number;
}

type Listener = () => void;

/** The feed of AgentMesh: started by the first `acquire()`, stopped when the last holder lets go. */
export class Feed {
	private readonly stream: ReconnectingStream;
	private readonly listeners = new Set<Listener>();
	private holders = 0;
	private current: FeedSnapshot = { state: { kind: "closed" }, runs: [], agents: [], version: 0 };

	constructor(launch: Launch) {
		this.stream = new ReconnectingStream(launch, ["feed"], {
			onLine: (line) => this.receive(line),
			onState: (state) => this.update({ ...this.current, state }),
		});
	}

	snapshot(): FeedSnapshot {
		return this.current;
	}

	/** Calls `listener` after every change. Returns the function that stops it. */
	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Holds the feed open. Returns the function that lets go, which does nothing when called again. */
	acquire(): () => void {
		this.holders++;
		if (this.holders === 1) this.stream.start();
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.holders--;
			if (this.holders === 0) this.close();
		};
	}

	/** Stops the feed whoever holds it, for the end of the session. */
	shutdown(): void {
		this.holders = 0;
		this.close();
	}

	private close(): void {
		this.stream.stop();
		this.update({ state: { kind: "closed" }, runs: [], agents: [], version: 0 });
	}

	private receive(line: string): void {
		const message = parseFeedLine(line);
		if (message.kind === "agents") {
			this.update({
				...this.current,
				runs: message.runs,
				agents: message.agents,
				version: this.current.version + 1,
			});
		}
	}

	private update(snapshot: FeedSnapshot): void {
		this.current = snapshot;
		for (const listener of [...this.listeners]) listener();
	}
}
