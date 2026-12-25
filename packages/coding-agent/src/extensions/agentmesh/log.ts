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
	/** Grows only when an earlier entry is replaced or inserted out of order (not on append). */
	resetVersion: number;
}

type Listener = () => void;

function entriesEqual(a: LogEntry, b: LogEntry): boolean {
	return a.n === b.n && a.at === b.at && a.kind === b.kind && a.text === b.text && a.tool === b.tool && a.ok === b.ok;
}

export class LogStream {
	private readonly stream: ReconnectingStream;
	private readonly listeners = new Set<Listener>();
	private current: LogSnapshot = {
		state: { kind: "closed" },
		entries: [],
		ended: null,
		version: 0,
		resetVersion: 0,
	};
	// Changed in place; `version` and `resetVersion` tell readers what changed.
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
			const outcome = this.place(message.entry);
			if (outcome === "unchanged" && this.current.ended === null) return;
			this.publish({
				ended: null,
				entries: this.entries,
				version: this.current.version + 1,
				resetVersion: outcome === "rewrite" ? this.current.resetVersion + 1 : this.current.resetVersion,
			});
		} else if (message.kind === "end") {
			this.publish({ ended: message.status ?? "ended" });
			this.stream.stop();
		}
	}

	// A new connection replays the whole conversation, so an entry with a known number replaces the old one.
	// Fast-path O(1) append for live streaming; binary search O(log N) for replay or out-of-order entries.
	private place(entry: LogEntry): "appended" | "rewrite" | "unchanged" {
		const len = this.entries.length;
		if (len === 0 || this.entries[len - 1]!.n < entry.n) {
			this.entries.push(entry);
			return "appended";
		}
		let lo = 0;
		let hi = len - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >>> 1;
			const midN = this.entries[mid]!.n;
			if (midN === entry.n) {
				if (entriesEqual(this.entries[mid]!, entry)) return "unchanged";
				this.entries[mid] = entry;
				return "rewrite";
			}
			if (midN < entry.n) lo = mid + 1;
			else hi = mid - 1;
		}
		this.entries.splice(lo, 0, entry);
		return "rewrite";
	}

	private publish(change: Partial<LogSnapshot>): void {
		this.current = { ...this.current, ...change };
		for (const listener of [...this.listeners]) listener();
	}
}
