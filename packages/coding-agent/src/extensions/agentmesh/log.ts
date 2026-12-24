// The conversation of one agent, from `agentmesh agent log <session> --follow`. Reads only while it is started.

import type { Launch } from "./process.ts";
import { type LogEntry, parseLogLine } from "./protocol.ts";
import { ReconnectingStream, type StreamState } from "./stream.ts";

export interface LogSnapshot {
	state: StreamState;
	entries: readonly LogEntry[];
	/** The status the conversation ended with, once it is over. */
	ended: string | null;
	/** Grows with every change to the entries. */
	version: number;
}

/** Entries kept, the newest. A log longer than this loses its start in the panel, not in AgentMesh. */
export const MAX_ENTRIES = 5000;

type Listener = () => void;

export class LogStream {
	private readonly stream: ReconnectingStream;
	private readonly listeners = new Set<Listener>();
	private current: LogSnapshot = { state: { kind: "closed" }, entries: [], ended: null, version: 0 };
	// Changed in place; `version` tells readers it changed.
	private entries: LogEntry[] = [];

	constructor(launch: Launch, session: string) {
		this.stream = new ReconnectingStream(launch, ["agent", "log", session, "--follow"], {
			onLine: (line) => this.receive(line),
			onState: (state) => this.publish({ state }),
		});
	}

	snapshot(): LogSnapshot {
		return this.current;
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	start(): void {
		if (this.current.ended !== null) this.publish({ ended: null });
		this.stream.start();
	}

	stop(): void {
		this.stream.stop();
	}

	private receive(line: string): void {
		const message = parseLogLine(line);
		if (message.kind === "entry") {
			this.place(message.entry);
			this.publish({ ended: null, entries: this.entries, version: this.current.version + 1 });
		} else if (message.kind === "end") {
			this.publish({ ended: message.status ?? "ended" });
			this.stream.stop();
		}
	}

	// A new connection replays the whole conversation, so an entry with a known number replaces the old one.
	private place(entry: LogEntry): void {
		let index = this.entries.length;
		while (index > 0 && this.entries[index - 1]!.n > entry.n) index--;
		if (index > 0 && this.entries[index - 1]!.n === entry.n) this.entries[index - 1] = entry;
		else this.entries.splice(index, 0, entry);
		if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
	}

	private publish(change: Partial<LogSnapshot>): void {
		this.current = { ...this.current, ...change };
		for (const listener of [...this.listeners]) listener();
	}
}
