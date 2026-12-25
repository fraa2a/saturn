// Tests for the built-in AgentMesh extension: protocol parsing, sanitization, ordering, reconnects, scroll and UI.

import { KeybindingsManager, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { KEYBINDINGS } from "../src/core/keybindings.ts";
import { AgentConversation } from "../src/extensions/agentmesh/conversation.ts";
import { Feed } from "../src/extensions/agentmesh/feed.ts";
import {
	agentElapsed,
	busiestAgent,
	compareAgents,
	countWorking,
	formatContext,
	groupAgents,
	statusLook,
} from "../src/extensions/agentmesh/format.ts";
import { INSTALL_URL } from "../src/extensions/agentmesh/list.ts";
import { LogStream } from "../src/extensions/agentmesh/log.ts";
import { AgentsPanel } from "../src/extensions/agentmesh/panel.ts";
import {
	type ExitResult,
	type Launch,
	type ProcessHandlers,
	summarizeStderr,
} from "../src/extensions/agentmesh/process.ts";
import { type FeedAgent, type FeedRun, parseFeedLine, parseLogLine } from "../src/extensions/agentmesh/protocol.ts";
import { detectRunCommand, formatQuietStatus, hasOpenRun } from "../src/extensions/agentmesh/status.ts";
import { BACKOFF_MS, ReconnectingStream, STABLE_MS, type StreamState } from "../src/extensions/agentmesh/stream.ts";
import { cleanLine, cleanMultiline } from "../src/extensions/agentmesh/text.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

interface FakeProc {
	args: string[];
	stopped: boolean;
	emitLine(line: string): void;
	exit(result: ExitResult): void;
}

function createFakeLauncher() {
	const procs: FakeProc[] = [];
	const launch: Launch = (args, handlers: ProcessHandlers) => {
		const proc: FakeProc = {
			args,
			stopped: false,
			emitLine: (line) => handlers.onLine(line),
			exit: (result) => handlers.onExit(result),
		};
		procs.push(proc);
		return {
			stop() {
				proc.stopped = true;
			},
		};
	};
	return { launch, procs };
}

function makeAgent(overrides: Partial<FeedAgent> & { id: string }): FeedAgent {
	return {
		run: "r-1",
		task: "t-1",
		title: "Worker",
		provider: "anthropic",
		program: "claude",
		role: "worker",
		model: "sonnet",
		effort: "medium",
		status: "idle",
		branch: null,
		worktree: null,
		startedAt: 1000,
		updatedAt: 1010,
		endedAt: null,
		contextTokens: null,
		contextWindow: null,
		outputTokens: null,
		activity: null,
		error: null,
		...overrides,
	};
}

function makeRun(overrides: Partial<FeedRun> & { id: string }): FeedRun {
	return {
		title: "Main run",
		project: "saturn",
		status: "open",
		orchestrator: "saturn",
		...overrides,
	};
}

function createMockTui(columns: number, rows: number) {
	const requestRender = vi.fn();
	const tui = {
		terminal: { columns, rows },
		requestRender,
	} as unknown as TUI;
	return { tui, requestRender };
}

describe("agentmesh text sanitization", () => {
	it("strips ANSI CSI, OSC, DCS, APC, 8-bit escapes, C0/C1 controls and bidi overrides", () => {
		const evil =
			"\x1b[31mred\x1b[0m \x1b]52;c;ZGF0YQ==\x07\x1b]8;;https://evil.example\x1b\\link\x1b]8;;\x1b\\ " +
			"\x9b2Jclear\x1bP1$r\x1b\\\x1b_apc\x1b\\\x00\x07\u202ereversed\u202c\r\nsecond\tline";
		const multi = cleanMultiline(evil);
		expect(multi).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
		expect(multi).toBe("red link clearreversed\nsecond    line");

		const single = cleanLine(evil);
		expect(single).toBe("red link clearreversed second    line");
	});

	it("cleans box drawing and ANSI codes from stderr summaries", () => {
		const richError =
			"\x1b[31mUsage: agentmesh [OPTIONS]\x1b[0m\n" +
			"┌─ Error ─────┐\n" +
			"│ No such command 'feed'. │\n" +
			"└─────────────┘\n";
		expect(summarizeStderr(richError, 2)).toBe("No such command 'feed'.");
	});
});

describe("agentmesh protocol parsing", () => {
	it("parses hello, agents, ignores unknown types/fields, and keeps unknown values null", () => {
		expect(parseFeedLine('{"type":"hello","version":1,"extra":"ignored"}')).toEqual({ kind: "hello", version: 1 });
		expect(parseFeedLine('{"type":"future_event","data":123}')).toEqual({ kind: "ignored" });
		expect(parseFeedLine("not valid json")).toEqual({ kind: "ignored" });

		const parsed = parseFeedLine(
			JSON.stringify({
				type: "agents",
				runs: [
					{ id: "r-1", title: "\x1b[32mBuild\x1b[0m", project: "saturn", status: "open", orchestrator: "claude" },
				],
				agents: [
					{
						id: "s-1",
						run: "r-1",
						task: "t-1",
						title: "\x1b[1mFix \x1b]0;pwn\x07parser",
						provider: "openai",
						program: "codex",
						role: "worker",
						model: "gpt-5",
						effort: null,
						status: "running",
						branch: "feat/x",
						worktree: "/tmp/wt",
						started_at: 1700000000,
						updated_at: 1700000060,
						ended_at: null,
						context_tokens: null,
						context_window: null,
						output_tokens: null,
						activity: "npm test\x1b[2J",
						error: null,
						unknown_field: true,
					},
				],
			}),
		);

		expect(parsed.kind).toBe("agents");
		if (parsed.kind !== "agents") return;
		expect(parsed.runs[0]?.title).toBe("Build");
		const agent = parsed.agents[0]!;
		expect(agent.title).toBe("Fix parser");
		expect(agent.activity).toBe("npm test");
		expect(agent.contextTokens).toBeNull();
		expect(agent.contextWindow).toBeNull();
		expect(agent.outputTokens).toBeNull();
		expect(agent.endedAt).toBeNull();
		expect(formatContext(agent)).toBe("");
	});

	it("parses log entries and end events, stripping control sequences", () => {
		const entry = parseLogLine(
			JSON.stringify({
				type: "entry",
				n: 3,
				at: 1700000100,
				kind: "tool",
				text: "\x1b[33mgit status\x1b[0m\nok",
				tool: "bash",
				ok: true,
			}),
		);
		expect(entry).toEqual({
			kind: "entry",
			entry: { n: 3, at: 1700000100, kind: "tool", text: "git status\nok", tool: "bash", ok: true },
		});

		expect(parseLogLine('{"type":"end","status":"idle"}')).toEqual({ kind: "end", status: "idle" });
		expect(parseLogLine('{"type":"entry","n":4,"kind":"unknown_kind","text":"x"}')).toEqual({ kind: "ignored" });
	});
});

describe("agentmesh ordering and status formatting", () => {
	it("places working agents first, then waiting, failed, interrupted, idle, newest updated first", () => {
		const agents = [
			makeAgent({ id: "idle-new", status: "idle", updatedAt: 500 }),
			makeAgent({ id: "run-old", status: "running", updatedAt: 100 }),
			makeAgent({ id: "fail-1", status: "failed", updatedAt: 400 }),
			makeAgent({ id: "run-new", status: "running", updatedAt: 300, activity: "running tests" }),
			makeAgent({ id: "wait-1", status: "waiting", updatedAt: 200 }),
			makeAgent({ id: "int-1", status: "interrupted", updatedAt: 350 }),
		];

		const ordered = [...agents].sort(compareAgents).map((a) => a.id);
		expect(ordered).toEqual(["run-new", "run-old", "wait-1", "fail-1", "int-1", "idle-new"]);

		const groups = groupAgents(
			[makeRun({ id: "r-idle", status: "done" }), makeRun({ id: "r-active", status: "open" })],
			[
				makeAgent({ id: "a1", run: "r-idle", status: "idle", updatedAt: 999 }),
				makeAgent({ id: "a2", run: "r-active", status: "running", updatedAt: 100 }),
			],
		);
		expect(groups.map((g) => g.run?.id)).toEqual(["r-active", "r-idle"]);
	});

	it("reports state with both a mark and a word, and formats quiet status only while agents work", () => {
		initTheme("saturn-dark", false);
		for (const status of ["running", "waiting", "idle", "failed", "interrupted", null] as const) {
			const look = statusLook(status);
			expect(look.mark.length).toBeGreaterThan(0);
			expect(look.word.length).toBeGreaterThan(0);
		}

		const idleOnly = [makeAgent({ id: "a1", status: "idle" })];
		expect(countWorking(idleOnly)).toBe(0);
		expect(formatQuietStatus(idleOnly, 80, theme)).toBeNull();

		const working = [
			makeAgent({ id: "a1", status: "running", title: "Alpha", activity: null, updatedAt: 200 }),
			makeAgent({ id: "a2", status: "running", title: "Beta", activity: "npm run check", updatedAt: 150 }),
		];
		expect(busiestAgent(working)?.id).toBe("a2");
		const line = formatQuietStatus(working, 80, theme);
		expect(line).not.toBeNull();
		expect(line).toContain("2 agents working");
		expect(line).toContain("Beta: npm run check");
		expect(visibleWidth(line!)).toBeLessThanOrEqual(80);
	});

	it("detects run lifecycle commands and open runs", () => {
		expect(detectRunCommand('agentmesh run start --title "Work"')).toBe("start");
		expect(detectRunCommand("agentmesh run attach r-1")).toBe("start");
		expect(detectRunCommand("agentmesh agent start --task t-1")).toBe("start");
		expect(detectRunCommand("agentmesh run end --status done")).toBe("end");
		expect(detectRunCommand("git status")).toBe("none");

		expect(hasOpenRun([makeRun({ id: "r-1", status: "open" })])).toBe(true);
		expect(hasOpenRun([makeRun({ id: "r-1", status: "done" })])).toBe(false);
		expect(agentElapsed(makeAgent({ id: "a1", status: "idle", startedAt: 100, endedAt: 190 }), 500)).toBe(90);
	});
});

describe("agentmesh reconnecting stream and feed lifecycle", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("reconnects with growing backoff and resets backoff after staying live long enough", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100_000);
		const { launch, procs } = createFakeLauncher();
		const states: StreamState[] = [];
		const stream = new ReconnectingStream(launch, ["feed"], {
			onLine: () => {},
			onState: (state) => states.push(state),
		});

		stream.start();
		expect(procs).toHaveLength(1);
		procs[0]!.exit({ kind: "exited", code: 1, stderr: "boom" });
		expect(states.at(-1)).toEqual({ kind: "stopped", retryAt: 100_000 + BACKOFF_MS[0]!, reason: "boom" });

		vi.advanceTimersByTime(BACKOFF_MS[0]!);
		expect(procs).toHaveLength(2);
		procs[1]!.exit({ kind: "exited", code: 1, stderr: "boom again" });
		expect(states.at(-1)).toEqual({
			kind: "stopped",
			retryAt: 100_000 + BACKOFF_MS[0]! + BACKOFF_MS[1]!,
			reason: "boom again",
		});

		vi.advanceTimersByTime(BACKOFF_MS[1]!);
		expect(procs).toHaveLength(3);
		procs[2]!.emitLine('{"type":"hello","version":1}');
		expect(states.at(-1)).toEqual({ kind: "live" });

		// Stay live past STABLE_MS, then disconnect: backoff resets to BACKOFF_MS[0].
		vi.advanceTimersByTime(STABLE_MS + 1000);
		const beforeDrop = Date.now();
		procs[2]!.exit({ kind: "exited", code: 0, stderr: "" });
		expect(states.at(-1)).toEqual({ kind: "stopped", retryAt: beforeDrop + BACKOFF_MS[0]!, reason: "it ended" });

		stream.stop();
		expect(states.at(-1)).toEqual({ kind: "closed" });
	});

	it("stops without reconnecting when agentmesh is missing or too old for feed", () => {
		vi.useFakeTimers();
		const { launch, procs } = createFakeLauncher();
		const states: StreamState[] = [];
		const stream = new ReconnectingStream(launch, ["feed"], {
			onLine: () => {},
			onState: (s) => states.push(s),
		});

		stream.start();
		procs[0]!.exit({ kind: "missing" });
		expect(states.at(-1)).toEqual({ kind: "missing" });
		vi.advanceTimersByTime(60_000);
		expect(procs).toHaveLength(1);

		stream.start();
		procs[1]!.exit({ kind: "exited", code: 2, stderr: "No such command 'feed'." });
		expect(states.at(-1)).toEqual({ kind: "old" });
		vi.advanceTimersByTime(60_000);
		expect(procs).toHaveLength(2);
	});

	it("starts feed only when acquired and stops when last holder releases", () => {
		const { launch, procs } = createFakeLauncher();
		const feed = new Feed(launch);
		expect(procs).toHaveLength(0);

		const rel1 = feed.acquire();
		const rel2 = feed.acquire();
		expect(procs).toHaveLength(1);

		rel1();
		expect(procs[0]!.stopped).toBe(false);
		rel2();
		expect(procs[0]!.stopped).toBe(true);
	});
});

describe("agentmesh conversation scrolling and failed send preservation", () => {
	beforeAll(() => {
		initTheme("saturn-dark", false);
	});

	it("keeps the typed text and reports the reason when agent say fails, and clears on success", async () => {
		const { launch } = createFakeLauncher();
		const say = vi
			.fn<
				(
					_session: string,
					_msg: string,
				) => Promise<{ kind: "ok"; output: string } | { kind: "failed"; message: string }>
			>()
			.mockResolvedValueOnce({ kind: "failed", message: "session is locked" })
			.mockResolvedValueOnce({ kind: "ok", output: "" });

		const conv = new AgentConversation("s-1", theme, launch, say, () => {});
		for (const ch of "please check tests") conv.handleTextInput(ch);
		expect(conv.getInputValue()).toBe("please check tests");

		await conv.submit();
		expect(say).toHaveBeenCalledWith("s-1", "please check tests");
		expect(conv.getInputValue()).toBe("please check tests");
		expect(conv.getSendError()).toBe("session is locked");
		const inputLines = conv.renderInputLines(70);
		expect(inputLines.join("\n")).toContain("Send failed: session is locked");

		await conv.submit();
		expect(conv.getInputValue()).toBe("");
		expect(conv.getSendError()).toBeNull();
		conv.dispose();
	});

	it("follows live entries, stops pulling down when user scrolls up, and re-attaches at bottom", () => {
		const { launch, procs } = createFakeLauncher();
		const conv = new AgentConversation(
			"s-1",
			theme,
			launch,
			async () => ({ kind: "ok", output: "" }),
			() => {},
		);

		for (let i = 1; i <= 10; i++) {
			procs[0]!.emitLine(
				JSON.stringify({
					type: "entry",
					n: i,
					at: 1000 + i,
					kind: "assistant",
					text: `Line ${i}`,
					tool: null,
					ok: null,
				}),
			);
		}
		const initial = conv.renderTranscript(60, 6, 2000).join("\n");
		expect(initial).toContain("Line 10");
		expect(conv.isFollowing()).toBe(true);

		// Scroll up to read earlier messages.
		conv.scroll(-10);
		expect(conv.isFollowing()).toBe(false);
		const scrolledView = conv.renderTranscript(60, 6, 2000).join("\n");
		expect(scrolledView).not.toContain("Line 10");

		// New live entries arrive while the user is reading: view must not jump down.
		procs[0]!.emitLine(
			JSON.stringify({ type: "entry", n: 11, at: 1011, kind: "assistant", text: "Line 11", tool: null, ok: null }),
		);
		const stillReading = conv.renderTranscript(60, 6, 2000).join("\n");
		expect(stillReading).toBe(scrolledView);
		expect(conv.isFollowing()).toBe(false);

		// Scroll back to bottom: live follow resumes.
		conv.scrollToBottom();
		expect(conv.isFollowing()).toBe(true);
		expect(conv.renderTranscript(60, 6, 2000).join("\n")).toContain("Line 11");
		conv.dispose();
	});

	it("deduplicates replayed entries by sequence number and keeps full history beyond 5000 entries", () => {
		const { launch, procs } = createFakeLauncher();
		const conv = new AgentConversation(
			"s-long",
			theme,
			launch,
			async () => ({ kind: "ok", output: "" }),
			() => {},
		);

		const total = 5500;
		for (let i = 1; i <= total; i++) {
			procs[0]!.emitLine(
				JSON.stringify({
					type: "entry",
					n: i,
					at: null,
					kind: "assistant",
					text: `Msg ${i}`,
					tool: null,
					ok: null,
				}),
			);
		}
		// Replay the beginning (as happens on reconnect): entries stay deduplicated and complete.
		procs[0]!.emitLine(
			JSON.stringify({ type: "entry", n: 1, at: null, kind: "assistant", text: "Msg 1", tool: null, ok: null }),
		);
		expect(conv.snapshot().entries).toHaveLength(total);
		expect(conv.snapshot().entries[0]?.text).toBe("Msg 1");
		expect(conv.snapshot().entries[total - 1]?.text).toBe(`Msg ${total}`);

		// Latest entry is shown while following, and scrolling to the top reaches entry 1.
		expect(conv.renderTranscript(60, 6, 2000).join("\n")).toContain(`Msg ${total}`);
		conv.scrollToTop();
		expect(conv.renderTranscript(60, 6, 2000).join("\n")).toContain("Msg 1");
		conv.dispose();

		const log = new LogStream(launch, "s-end");
		log.start();
		procs[1]!.emitLine(
			JSON.stringify({ type: "entry", n: 1, at: null, kind: "user", text: "hi", tool: null, ok: null }),
		);
		procs[1]!.emitLine(JSON.stringify({ type: "end", status: "idle" }));
		expect(log.snapshot().ended).toBe("idle");
		expect(procs[1]!.stopped).toBe(true);
		log.stop();
	});
});

describe("AgentsPanel rendering and interactions", () => {
	it("handles interrupt confirmation inside the panel and renders cleanly at 120x36, 80x24 and 40x24 in dark and light themes", async () => {
		const kb = new KeybindingsManager(KEYBINDINGS);
		const { launch, procs } = createFakeLauncher();
		const feed = new Feed(launch);
		const release = feed.acquire();
		const interrupt = vi.fn().mockResolvedValue({ kind: "ok" as const, output: "" });
		const say = vi.fn().mockResolvedValue({ kind: "ok" as const, output: "" });
		const done = vi.fn();

		procs[0]!.emitLine('{"type":"hello","version":1}');
		procs[0]!.emitLine(
			JSON.stringify({
				type: "agents",
				runs: [
					{
						id: "r-1",
						title: "Release Saturn with a very long title that must truncate cleanly",
						project: "saturn",
						status: "open",
						orchestrator: "saturn",
					},
				],
				agents: [
					{
						id: "s-run",
						run: "r-1",
						task: "t-1",
						title: "Implement the extraordinarily long agent title that exceeds forty columns easily",
						provider: "anthropic",
						program: "claude",
						role: "worker",
						model: "claude-sonnet-4-5",
						effort: "high",
						status: "running",
						branch: "feat/agents",
						worktree: null,
						started_at: 900,
						updated_at: 1000,
						ended_at: null,
						context_tokens: 45_200,
						context_window: 200_000,
						output_tokens: 1200,
						activity: "npm run check",
						error: null,
					},
					{
						id: "s-fail",
						run: "r-1",
						task: "t-2",
						title: "Check docs",
						provider: "openai",
						program: "codex",
						role: "reviewer",
						model: "gpt-5",
						effort: null,
						status: "failed",
						branch: null,
						worktree: null,
						started_at: 800,
						updated_at: 950,
						ended_at: 950,
						context_tokens: 12_000,
						context_window: 128_000,
						output_tokens: null,
						activity: null,
						error: "exit code 1",
					},
				],
			}),
		);

		for (const themeName of ["saturn-dark", "saturn-light"] as const) {
			initTheme(themeName, false);
			for (const [cols, rows, width] of [
				[120, 36, 112],
				[80, 24, 78],
				[40, 24, 40],
			] as const) {
				const { tui } = createMockTui(cols, rows);
				const panel = new AgentsPanel({
					tui,
					theme,
					keybindings: kb,
					feed,
					launch,
					say,
					interrupt,
					done,
					now: () => 1025,
				});
				const lines = panel.render(width);
				for (const line of lines) {
					expect(visibleWidth(line)).toBeLessThanOrEqual(width);
				}
				const joined = lines.join("\n");
				expect(joined).toContain("running");
				expect(joined).toContain("failed");
				panel.dispose();
			}
		}

		// Test inline interrupt confirmation flow.
		initTheme("saturn-dark", false);
		const { tui } = createMockTui(80, 24);
		const panel = new AgentsPanel({
			tui,
			theme,
			keybindings: kb,
			feed,
			launch,
			say,
			interrupt,
			done,
			now: () => 1025,
		});
		panel.handleInput("\x18"); // ctrl+x -> app.agents.interrupt
		expect(panel.render(78).join("\n")).toContain("Interrupt ");
		expect(interrupt).not.toHaveBeenCalled();

		panel.handleInput("\r"); // enter -> tui.select.confirm
		await Promise.resolve();
		expect(interrupt).toHaveBeenCalledWith("s-run");

		panel.dispose();
		release();
	});

	it("renders clear states for missing AgentMesh, old AgentMesh, and no runs yet", () => {
		initTheme("saturn-dark", false);
		const kb = new KeybindingsManager(KEYBINDINGS);
		const { launch, procs } = createFakeLauncher();
		const feed = new Feed(launch);
		const release = feed.acquire();
		const { tui } = createMockTui(80, 24);
		const panel = new AgentsPanel({
			tui,
			theme,
			keybindings: kb,
			feed,
			launch,
			say: async () => ({ kind: "ok", output: "" }),
			interrupt: async () => ({ kind: "ok", output: "" }),
			done: () => {},
			now: () => 1000,
		});

		procs[0]!.exit({ kind: "missing" });
		const missingOut = panel.render(78).join("\n");
		expect(missingOut).toContain("AgentMesh is not installed");
		expect(missingOut).toContain(INSTALL_URL);

		// Re-open with old AgentMesh.
		release();
		const release2 = feed.acquire();
		procs[1]!.exit({ kind: "exited", code: 2, stderr: "No such command 'feed'." });
		expect(panel.render(78).join("\n")).toContain("too old");

		// Re-open with no runs yet.
		release2();
		const release3 = feed.acquire();
		procs[2]!.emitLine('{"type":"hello","version":1}');
		procs[2]!.emitLine('{"type":"agents","runs":[],"agents":[]}');
		expect(panel.render(78).join("\n")).toContain("No runs yet");

		panel.dispose();
		release3();
	});
});
