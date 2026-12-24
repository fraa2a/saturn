import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Provider,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/cli/args.ts";
import { checkProviderAuth, createAuthCheckModelRuntime } from "../src/cli/auth-check.ts";
import { listModels } from "../src/cli/list-models.ts";
import { createAgentSessionFromServices, createAgentSessionServices } from "../src/core/agent-session-services.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionUIContext } from "../src/core/extensions/types.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { findClaudeExecutable, parseAuthStatusOutput } from "../src/extensions/claude-code/process.ts";
import {
	buildPlanUsage,
	buildUserInputLine,
	describeToolTarget,
	ENDED_EARLY_ERROR,
	formatClaudeError,
	NOT_INSTALLED_ERROR,
	NOT_SIGNED_IN_ERROR,
	parseStreamLine,
} from "../src/extensions/claude-code/protocol.ts";
import { CLAUDE_CODE_PROVIDER_ID } from "../src/extensions/claude-code/provider.ts";
import {
	type ClaudeCodeSessionLink,
	SESSION_LINK_ENTRY_TYPE,
	TOOLS_MESSAGE_TYPE,
} from "../src/extensions/claude-code/session-link.ts";
import { builtInExtensions } from "../src/extensions/index.ts";
import { runPrintMode } from "../src/modes/print-mode.ts";

interface FakeClaudeInvocation {
	args: string[];
	cwd: string;
	stdinLines: unknown[];
}

interface FakeClaudeEnv {
	dir: string;
	binDir: string;
	homeDir: string;
	logFile: string;
	scenarioFile: string;
	setScenario(scenario: Record<string, unknown>): void;
	readInvocations(): FakeClaudeInvocation[];
}

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

/**
 * Installs a cross-platform fake `claude` CLI first on PATH in an isolated temp home so tests
 * never touch ~/.pi, ~/.saturn, ~/.claude, or a real Claude quota.
 */
function setupFakeClaude(initialScenario: Record<string, unknown> = {}): FakeClaudeEnv {
	const dir = createTempDir("saturn-claude-code-");
	const logFile = join(dir, "invocations.jsonl");
	const scenarioFile = join(dir, "scenario.json");
	const actualBinDir = mkdtempSync(join(dir, "bin-"));
	const actualHomeDir = mkdtempSync(join(dir, "home-"));
	const actualAgentDir = mkdtempSync(join(dir, "agent-"));

	writeFileSync(scenarioFile, JSON.stringify(initialScenario), "utf8");

	const scriptPath = join(actualBinDir, "fake-claude.mjs");
	const script = `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const scenarioPath = process.env.FAKE_CLAUDE_SCENARIO;
const logPath = process.env.FAKE_CLAUDE_LOG;
const scenario = scenarioPath ? JSON.parse(readFileSync(scenarioPath, "utf8")) : {};

const writeJson = (obj) => {
  process.stdout.write(JSON.stringify(obj) + "\\n");
};

if (args[0] === "--version") {
  process.stdout.write("2.1.354 (Fake Claude Code)\\n");
  process.exit(0);
}

if (args[0] === "auth" && args[1] === "status") {
  const loggedIn = scenario.loggedIn !== false;
  writeJson({
    loggedIn,
    authMethod: loggedIn ? "claude.ai" : "none",
    apiProvider: "firstParty",
  });
  process.exit(loggedIn ? 0 : 1);
}

const stdinLines = [];
const logInvocation = () => {
  if (!logPath) return;
  appendFileSync(logPath, JSON.stringify({ args, cwd: process.cwd(), stdinLines }) + "\\n", "utf8");
};

const sessionIdFlag = args.indexOf("--session-id");
const resumeFlag = args.indexOf("--resume");
const sessionId =
  (resumeFlag >= 0 ? args[resumeFlag + 1] : undefined) ||
  (sessionIdFlag >= 0 ? args[sessionIdFlag + 1] : undefined) ||
  "fake-session-1";
const modelFlag = args.indexOf("--model");
const model = modelFlag >= 0 ? args[modelFlag + 1] : "sonnet";

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let handledUser = false;
let pendingControlResolve = null;

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  stdinLines.push(parsed);

  if (parsed.type === "control_response" && pendingControlResolve) {
    const resolve = pendingControlResolve;
    pendingControlResolve = null;
    resolve(parsed);
    return;
  }

  if (parsed.type !== "user" || handledUser) return;
  handledUser = true;
  const mode = scenario.mode || "normal";

  if (mode === "crash") {
    logInvocation();
    if (scenario.stderr) process.stderr.write(scenario.stderr + "\\n");
    process.exit(scenario.exitCode ?? 1);
  }

  if (mode === "stall") {
    logInvocation();
    writeJson({ type: "system", subtype: "init", session_id: sessionId, model: "claude-" + model });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Starting..." } },
    });
    // Stay alive until aborted by Saturn.
    setInterval(() => {}, 10_000);
    return;
  }

  if (mode === "rate_limit") {
    logInvocation();
    if (scenario.resetsAt) {
      writeJson({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          resetsAt: scenario.resetsAt,
        },
      });
    }
    writeJson({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      session_id: sessionId,
      result: scenario.errorText || "You have hit your session limit.",
    });
    process.exit(0);
  }

  if (mode === "model_unavailable") {
    logInvocation();
    writeJson({
      type: "result",
      subtype: "error",
      is_error: true,
      session_id: sessionId,
      result: "Model not found: " + model,
    });
    process.exit(0);
  }

  if (mode === "resume_missing_once" && resumeFlag >= 0) {
    logInvocation();
    writeJson({
      type: "result",
      subtype: "error",
      is_error: true,
      session_id: sessionId,
      result: "No conversation found with session ID: " + sessionId,
    });
    process.exit(0);
  }

  writeJson({ type: "system", subtype: "init", session_id: sessionId, model: "claude-" + model });

  if (scenario.emitMalformedAndSplit) {
    process.stdout.write("not json at all\\n");
    process.stdout.write("{broken json\\n");
    const splitLine = JSON.stringify({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    });
    process.stdout.write(splitLine.slice(0, 25));
    await new Promise((r) => setTimeout(r, 15));
    process.stdout.write(splitLine.slice(25) + "\\n");
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking files." } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_stop", index: 0 },
    });
  }

  if (mode === "permission") {
    const reqId = "perm-1";
    writeJson({
      type: "control_request",
      request_id: reqId,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "git status" },
        decision_reason: "Shell commands require approval",
      },
    });
    const decision = await new Promise((resolve) => {
      pendingControlResolve = resolve;
    });
    const behavior = decision?.response?.response?.behavior;
    writeJson({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        model: "claude-" + model,
        content: [{ type: "tool_use", id: "tool-perm-1", name: "Bash", input: { command: "git status" } }],
      },
    });
    writeJson({
      type: "user",
      parent_tool_use_id: null,
      message: {
        content: [{ type: "tool_result", tool_use_id: "tool-perm-1", is_error: behavior !== "allow" }],
      },
    });
    const reply = behavior === "allow" ? "Permission granted and git status ran." : "Command was denied.";
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_stop", index: 0 },
    });
    logInvocation();
    writeJson({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: sessionId,
      result: reply,
      total_cost_usd: 0.12,
      usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 },
      permission_denials:
        behavior === "allow" ? [] : [{ tool_name: "Bash", tool_use_id: "tool-perm-1", tool_input: { command: "git status" } }],
    });
    process.exit(0);
  }

  if (scenario.emitTools) {
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Read" } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"file_path":"package.json"}' },
      },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_stop", index: 1 },
    });
    writeJson({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        model: "claude-" + model,
        content: [
          { type: "tool_use", id: "t1", name: "Read", input: { file_path: "package.json" } },
          { type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } },
        ],
      },
    });
    writeJson({
      type: "user",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "tool_result", tool_use_id: "t1", is_error: false },
          { type: "tool_result", tool_use_id: "t2", is_error: true },
        ],
      },
    });
  }

  const userContent = parsed.message?.content;
  const promptPreview = typeof userContent === "string"
    ? userContent
    : Array.isArray(userContent)
      ? userContent.filter((b) => b.type === "text").map((b) => b.text).join(" ")
      : "";
  const reply = scenario.reply || ("Reply from " + model + ": " + promptPreview.slice(0, 60));

  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
  });
  const half = Math.max(1, Math.floor(reply.length / 2));
  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: reply.slice(0, half) } },
  });
  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: reply.slice(half) } },
  });
  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_stop", index: 2 },
  });

  logInvocation();
  writeJson({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: sessionId,
    result: reply,
    total_cost_usd: 0.42,
    usage: { input_tokens: 200, output_tokens: 45, cache_read_input_tokens: 80, cache_creation_input_tokens: 20 },
    permission_denials: scenario.automaticDenials || [],
  });
  process.exit(0);
});
`;
	writeFileSync(scriptPath, script, "utf8");

	if (process.platform === "win32") {
		const cmdPath = join(actualBinDir, "claude.cmd");
		writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, "utf8");
	} else {
		const shPath = join(actualBinDir, "claude");
		writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
		chmodSync(shPath, 0o755);
	}

	const originalPath = process.env.PATH ?? "";
	vi.stubEnv("PATH", `${actualBinDir}${delimiter}${originalPath}`);
	vi.stubEnv("HOME", actualHomeDir);
	vi.stubEnv("USERPROFILE", actualHomeDir);
	vi.stubEnv("CLAUDE_CONFIG_DIR", join(actualHomeDir, ".claude"));
	vi.stubEnv("PI_CODING_AGENT_DIR", actualAgentDir);
	vi.stubEnv("PI_OFFLINE", "1");
	vi.stubEnv("FAKE_CLAUDE_SCENARIO", scenarioFile);
	vi.stubEnv("FAKE_CLAUDE_LOG", logFile);

	return {
		dir,
		binDir: actualBinDir,
		homeDir: actualHomeDir,
		logFile,
		scenarioFile,
		setScenario(next) {
			writeFileSync(scenarioFile, JSON.stringify(next), "utf8");
		},
		readInvocations() {
			try {
				const raw = readFileSync(logFile, "utf8").trim();
				if (!raw) return [];
				return raw.split(/\r?\n/u).map((line) => JSON.parse(line) as FakeClaudeInvocation);
			} catch {
				return [];
			}
		},
	};
}

function createStubUI(overrides: Partial<ExtensionUIContext> = {}): {
	ui: ExtensionUIContext;
	notifications: Array<{ message: string; type?: string }>;
	widgets: Array<{ key: string; content: unknown }>;
} {
	const notifications: Array<{ message: string; type?: string }> = [];
	const widgets: Array<{ key: string; content: unknown }> = [];
	const ui: ExtensionUIContext = {
		select: async (_title, options) => options[0],
		confirm: async () => true,
		input: async () => undefined,
		notify: (message, type) => {
			notifications.push({ message, type });
		},
		onTerminalInput: () => () => {},
		setStatus: () => {},
		setWorkingMessage: () => {},
		setWorkingVisible: () => {},
		setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {},
		setWidget: (key, content) => {
			widgets.push({ key, content });
		},
		setFooter: () => {},
		setHeader: () => {},
		setTitle: () => {},
		custom: async () => undefined as never,
		pasteToEditor: () => {},
		setEditorText: () => {},
		getEditorText: () => "",
		editor: async () => undefined,
		addAutocompleteProvider: () => {},
		setEditorComponent: () => {},
		getEditorComponent: () => undefined,
		theme: {
			fg: (_c: string, text: string) => text,
		} as ExtensionUIContext["theme"],
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({ success: true }),
		getToolsExpanded: () => false,
		setToolsExpanded: () => {},
		...overrides,
	};
	return { ui, notifications, widgets };
}

async function createClaudeSession(options: {
	cwd: string;
	sessionManager?: SessionManager;
	modelId?: string;
	ui?: ExtensionUIContext;
	mode?: "tui" | "print" | "rpc" | "json";
	customTools?: Parameters<typeof createAgentSessionFromServices>[0]["customTools"];
}) {
	const agentDir = process.env.PI_CODING_AGENT_DIR!;
	const settingsManager = SettingsManager.inMemory({
		compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 1 },
	});
	const modelRuntime = await ModelRuntime.create({
		credentials: AuthStorage.inMemory(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	const services = await createAgentSessionServices({
		cwd: options.cwd,
		agentDir,
		settingsManager,
		modelRuntime,
		resourceLoaderOptions: { extensionFactories: builtInExtensions },
	});
	const model = services.modelRuntime.getModel(CLAUDE_CODE_PROVIDER_ID, options.modelId ?? "sonnet");
	expect(model).toBeDefined();
	const sessionManager = options.sessionManager ?? SessionManager.inMemory(options.cwd);
	const created = await createAgentSessionFromServices({
		services,
		sessionManager,
		model: model!,
		customTools: options.customTools,
	});
	await created.session.bindExtensions({
		mode: options.mode ?? "tui",
		uiContext: options.ui,
	});
	return { session: created.session, services, sessionManager };
}

afterEach(() => {
	vi.unstubAllEnvs();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
});

describe("claude-code protocol and formatting", () => {
	it("ignores empty and malformed lines and parses valid stream-json events", () => {
		expect(parseStreamLine("")).toBeUndefined();
		expect(parseStreamLine("not json")).toBeUndefined();
		expect(parseStreamLine("{partial")).toBeUndefined();
		expect(parseStreamLine("42")).toBeUndefined();

		const init = parseStreamLine(
			JSON.stringify({ type: "system", subtype: "init", session_id: "s1", model: "claude-sonnet" }),
		);
		expect(init?.kind).toBe("init");

		const delta = parseStreamLine(
			JSON.stringify({
				type: "stream_event",
				parent_tool_use_id: null,
				event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
			}),
		);
		expect(delta?.kind).toBe("stream_event");

		const rate = parseStreamLine(
			JSON.stringify({
				type: "rate_limit_event",
				rate_limit_info: {
					unifiedWindows: { five_hour: { utilization: 1, status: "rejected", resetsAt: 1700000000 } },
				},
			}),
		);
		expect(rate?.kind).toBe("rate_limit");
		if (rate?.kind === "rate_limit") {
			expect(rate.resetsAt).toBe(1700000000 * 1000);
		}
	});

	it("formats tool targets, images, plan usage, and plain one-sentence errors", () => {
		expect(describeToolTarget("Bash", { command: "npm test\nsecond line" })).toBe("npm test second line");
		expect(describeToolTarget("Read", { file_path: "src/index.ts" })).toBe("src/index.ts");
		expect(describeToolTarget("Grep", { pattern: "foo", path: "src" })).toBe("foo in src");

		const imageLine = JSON.parse(
			buildUserInputLine("Describe this", [{ type: "image", mimeType: "image/png", data: "AAAA" }]),
		);
		expect(imageLine.message.content).toEqual([
			{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
			{ type: "text", text: "Describe this" },
		]);

		const usage = buildPlanUsage({
			input_tokens: 100,
			output_tokens: 50,
			cache_read_input_tokens: 20,
			cache_creation_input_tokens: 10,
		});
		expect(usage.totalTokens).toBe(180);
		expect(usage.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

		expect(formatClaudeError({ missing: true, modelId: "sonnet" })).toBe(NOT_INSTALLED_ERROR);
		expect(formatClaudeError({ rawMessage: "Not logged in", modelId: "sonnet" })).toBe(NOT_SIGNED_IN_ERROR);
		expect(
			formatClaudeError({
				rawMessage: "hit your limit",
				resetsAtMs: Date.UTC(2026, 5, 1, 14, 30),
				modelId: "sonnet",
			}),
		).toMatch(/^Claude Code usage limit reached; resets at .+\.$/);
		expect(formatClaudeError({ rawMessage: "model not found: unknown", modelId: "unknown" })).toBe(
			'Model "unknown" is not available in Claude Code.',
		);
		expect(formatClaudeError({ modelId: "sonnet" })).toBe(ENDED_EARLY_ERROR);
		expect(parseAuthStatusOutput('{"loggedIn":false}', 1)).toEqual({ kind: "signed_out" });
		expect(parseAuthStatusOutput('{"loggedIn":true,"authMethod":"claude.ai"}', 0)).toEqual({
			kind: "signed_in",
			authMethod: "claude.ai",
		});
	});
});

describe("claude-code end-to-end with fake claude CLI", () => {
	it("streams thinking and text across split/malformed lines, sends images and effort, and reports plan usage with zero cost", async () => {
		const fake = setupFakeClaude({ emitMalformedAndSplit: true, reply: "Image received." });
		const cwd = createTempDir("saturn-cwd-");
		const { ui } = createStubUI();
		const { session } = await createClaudeSession({ cwd, ui, modelId: "opus" });

		session.setThinkingLevel("high");
		const deltas: string[] = [];
		const thinkingDeltas: string[] = [];
		session.subscribe((event) => {
			if (event.type !== "message_update") return;
			if (event.assistantMessageEvent.type === "text_delta") deltas.push(event.assistantMessageEvent.delta);
			if (event.assistantMessageEvent.type === "thinking_delta")
				thinkingDeltas.push(event.assistantMessageEvent.delta);
		});

		// Real 1x1 PNG so AgentSession._normalizePromptImages accepts it.
		const onePixelPng =
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
		await session.prompt("Inspect this screenshot", {
			images: [{ type: "image", mimeType: "image/png", data: onePixelPng }],
		});

		expect(thinkingDeltas.join("")).toBe("Checking files.");
		expect(deltas.join("")).toBe("Image received.");

		const assistant = session.messages.find((m): m is AssistantMessage => m.role === "assistant");
		expect(assistant).toBeDefined();
		expect(assistant!.usage.input).toBe(200);
		expect(assistant!.usage.output).toBe(45);
		expect(assistant!.usage.cacheRead).toBe(80);
		expect(assistant!.usage.cost.total).toBe(0);

		const invocations = fake.readInvocations();
		expect(invocations).toHaveLength(1);
		expect(invocations[0]!.args).toContain("--effort");
		expect(invocations[0]!.args).toContain("high");
		expect(invocations[0]!.args).not.toContain("--dangerously-skip-permissions");
		expect(invocations[0]!.args).not.toContain("bypassPermissions");
		const firstStdin = invocations[0]!.stdinLines[0] as { message: { content: Array<{ type: string }> } };
		expect(firstStdin.message.content[0]?.type).toBe("image");

		session.dispose();
	});

	it("shows Claude Code tool activity compactly without ever executing Saturn tools", async () => {
		setupFakeClaude({ emitTools: true, reply: "Read package.json and ran tests." });
		const cwd = createTempDir("saturn-cwd-");
		const { ui, widgets } = createStubUI();
		const saturnToolSpy = vi.fn(async () => ({
			content: [{ type: "text" as const, text: "should not run" }],
			details: {},
		}));

		const { session, sessionManager } = await createClaudeSession({
			cwd,
			ui,
			mode: "rpc",
			customTools: [
				{
					name: "Bash",
					label: "Bash",
					description: "Spy Bash tool",
					parameters: { type: "object", properties: { command: { type: "string" } } } as never,
					execute: saturnToolSpy,
				},
				{
					name: "Read",
					label: "Read",
					description: "Spy Read tool",
					parameters: { type: "object", properties: { file_path: { type: "string" } } } as never,
					execute: saturnToolSpy,
				},
			],
		});

		await session.prompt("Check tests");

		// Saturn must never run Claude Code's tools.
		expect(saturnToolSpy).not.toHaveBeenCalled();

		const assistant = session.messages.find((m): m is AssistantMessage => m.role === "assistant");
		expect(assistant?.content.some((block) => block.type === "toolCall")).toBe(false);

		// Live widget received updates and cleared at turn end.
		const toolWidgetUpdates = widgets.filter((w) => w.key === "claude-code-tools");
		expect(
			toolWidgetUpdates.some(
				(w) => Array.isArray(w.content) && w.content.some((line) => String(line).includes("Read package.json")),
			),
		).toBe(true);
		expect(toolWidgetUpdates.at(-1)?.content).toBeUndefined();

		// Completed tool summary is recorded in Saturn's history for later models.
		const toolEntry = sessionManager
			.getBranch()
			.find((entry) => entry.type === "custom_message" && entry.customType === TOOLS_MESSAGE_TYPE);
		expect(toolEntry).toBeDefined();
		if (toolEntry?.type === "custom_message") {
			expect(toolEntry.content).toContain("Read package.json (ok)");
			expect(toolEntry.content).toContain("Bash npm test (failed)");
		}

		session.dispose();
	});

	it("handles permission requests through Saturn's Allow/Deny dialog and reports automatic refusals", async () => {
		const fake = setupFakeClaude({ mode: "permission" });
		const cwd = createTempDir("saturn-cwd-");

		let promptTitle = "";
		let promptOptions: string[] = [];
		const { ui } = createStubUI({
			select: async (title, options) => {
				promptTitle = title;
				promptOptions = options;
				return "Allow";
			},
		});

		const { session } = await createClaudeSession({ cwd, ui });
		await session.prompt("Run git status");

		expect(promptTitle).toContain("Bash");
		expect(promptTitle).toContain("git status");
		expect(promptOptions).toEqual(["Allow", "Deny"]);
		const assistant = session.messages.find((m): m is AssistantMessage => m.role === "assistant");
		expect(assistant?.content.map((b) => (b.type === "text" ? b.text : "")).join("")).toContain("Permission granted");

		const controlReply = fake.readInvocations()[0]!.stdinLines[1] as {
			type: string;
			response: { subtype: string; request_id: string; response: { behavior: string } };
		};
		expect(controlReply.type).toBe("control_response");
		expect(controlReply.response.request_id).toBe("perm-1");
		expect(controlReply.response.response.behavior).toBe("allow");
		session.dispose();

		// Automatic refusal notification when Claude Code denies without user dialog.
		fake.setScenario({
			mode: "normal",
			reply: "Could not edit file.",
			automaticDenials: [{ tool_name: "Write", tool_input: { file_path: ".env" } }],
		});
		const { ui: ui2, notifications } = createStubUI();
		const { session: session2 } = await createClaudeSession({ cwd, ui: ui2 });
		await session2.prompt("Write .env");
		expect(notifications.some((n) => n.message.includes("Write (.env)") && n.message.includes("/permissions"))).toBe(
			true,
		);
		session2.dispose();
	});

	it("resumes on consecutive turns, starts fresh on tree backtrack, fork, compaction, and history change, and persists across Saturn resume", async () => {
		const fake = setupFakeClaude({ reply: "Turn reply." });
		const cwd = createTempDir("saturn-cwd-");
		const sessionsDir = createTempDir("saturn-sessions-");
		const sessionManager = SessionManager.create(cwd, sessionsDir);
		const { ui } = createStubUI();
		const { session } = await createClaudeSession({ cwd, sessionManager, ui });

		// Turn 1: fresh Claude Code session.
		await session.prompt("First question");
		const inv1 = fake.readInvocations()[0]!;
		const sidIndex = inv1.args.indexOf("--session-id");
		expect(sidIndex).toBeGreaterThan(-1);
		const claudeSession1 = inv1.args[sidIndex + 1]!;
		const leafAfterTurn1 = sessionManager.getLeafId()!;

		// Turn 2: consecutive turn resumes the same Claude Code session with only the new prompt.
		await session.prompt("Second question");
		const inv2 = fake.readInvocations()[1]!;
		expect(inv2.args).toContain("--resume");
		expect(inv2.args).toContain(claudeSession1);
		const turn2Stdin = inv2.stdinLines[0] as { message: { content: string } };
		expect(turn2Stdin.message.content).toBe("Second question");

		// Persist & reopen the Saturn session: next turn still resumes claudeSession1!
		const sessionFile = sessionManager.getSessionFile()!;
		session.dispose();
		const reopenedManager = SessionManager.open(sessionFile);
		const { session: resumedSession } = await createClaudeSession({ cwd, sessionManager: reopenedManager, ui });
		await resumedSession.prompt("Third question after Saturn resume");
		const inv3 = fake.readInvocations()[2]!;
		expect(inv3.args).toContain("--resume");
		expect(inv3.args).toContain(claudeSession1);

		// Go back in the tree to Turn 1: claudeSession1 already knows Turn 2 & 3, so Saturn must start a NEW session!
		await resumedSession.navigateTree(leafAfterTurn1, { summarize: false });
		await resumedSession.prompt("Alternate second question");
		const inv4 = fake.readInvocations()[3]!;
		expect(inv4.args).not.toContain("--resume");
		const claudeSession2 = inv4.args[inv4.args.indexOf("--session-id") + 1]!;
		expect(claudeSession2).not.toBe(claudeSession1);
		const turn4Stdin = inv4.stdinLines[0] as { message: { content: string } };
		expect(turn4Stdin.message.content).toContain("First question");
		expect(turn4Stdin.message.content).toContain("Alternate second question");

		// Add one more turn so prepareCompaction has earlier messages before the kept tail.
		await resumedSession.prompt("One more turn before compact");
		fake.setScenario({ reply: "## Goal\nSummary of work." });
		const compactResult = await resumedSession.compact();
		expect(compactResult.summary).toContain("Summary of work.");
		const compactInv = fake.readInvocations()[5]!;
		expect(compactInv.args).toContain("--tools");
		expect(compactInv.args[compactInv.args.indexOf("--tools") + 1]).toBe("");
		expect(compactInv.args).toContain("--no-session-persistence");
		expect(compactInv.args).not.toContain("--resume");

		fake.setScenario({ reply: "After compact." });
		await resumedSession.prompt("Continue after compact");
		const invAfterCompact = fake.readInvocations()[6]!;
		expect(invAfterCompact.args).not.toContain("--resume");
		expect(invAfterCompact.args[invAfterCompact.args.indexOf("--session-id") + 1]).not.toBe(claudeSession2);
		resumedSession.dispose();

		// Forked Saturn session (different saturnSessionId) must not resume the parent's Claude session.
		const forkedFile = reopenedManager.createBranchedSession(leafAfterTurn1)!;
		const forkedManager = SessionManager.open(forkedFile);
		const { session: forkedSession } = await createClaudeSession({ cwd, sessionManager: forkedManager, ui });
		await forkedSession.prompt("Question on fork");
		const forkInv = fake.readInvocations()[7]!;
		expect(forkInv.args).not.toContain("--resume");
		forkedSession.dispose();
	});

	it("aborts cleanly on Escape and does not resume the aborted Claude session", async () => {
		const fake = setupFakeClaude({ mode: "stall" });
		const cwd = createTempDir("saturn-cwd-");
		const { ui } = createStubUI();
		const { session, sessionManager } = await createClaudeSession({ cwd, ui });

		let sawPartial = false;
		session.subscribe((event) => {
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				sawPartial = true;
				void session.abort();
			}
		});

		await session.prompt("Long task");
		expect(sawPartial).toBe(true);

		const abortedMsg = session.messages.find((m): m is AssistantMessage => m.role === "assistant");
		expect(abortedMsg?.stopReason).toBe("aborted");

		const linkEntry = sessionManager
			.getEntries()
			.find((entry) => entry.type === "custom" && entry.customType === SESSION_LINK_ENTRY_TYPE);
		expect(linkEntry).toBeDefined();
		if (linkEntry?.type === "custom") {
			expect((linkEntry.data as ClaudeCodeSessionLink).status).toBe("aborted");
		}

		// Subsequent turn starts fresh instead of resuming the aborted session.
		fake.setScenario({ mode: "normal", reply: "Fresh start." });
		await session.prompt("Try again");
		const nextInv = fake.readInvocations()[1]!;
		expect(nextInv.args).not.toContain("--resume");
		session.dispose();
	});

	it("reports not signed in, usage limit with reset time, model unavailable, and early exit in one plain sentence", async () => {
		const fake = setupFakeClaude({ loggedIn: false });
		const cwd = createTempDir("saturn-cwd-");
		const { ui, notifications } = createStubUI();
		const { session, services } = await createClaudeSession({ cwd, ui });

		// Choosing a Claude Code model when not signed in notifies with one sentence.
		await session.setModel(services.modelRuntime.getModel(CLAUDE_CODE_PROVIDER_ID, "opus")!);
		expect(notifications.some((n) => n.message === NOT_SIGNED_IN_ERROR)).toBe(true);

		// Prompting while not signed in returns the same one-sentence error.
		await session.prompt("Hello");
		const notSignedInMsg = session.messages.at(-1) as AssistantMessage;
		expect(notSignedInMsg.stopReason).toBe("error");
		expect(notSignedInMsg.errorMessage).toBe(NOT_SIGNED_IN_ERROR);
		session.dispose();

		// Usage limit with reset time.
		fake.setScenario({ loggedIn: true, mode: "rate_limit", resetsAt: Date.UTC(2026, 6, 1, 15, 0) });
		const { session: limitSession } = await createClaudeSession({ cwd, ui });
		await limitSession.prompt("Hello");
		const limitMsg = limitSession.messages.at(-1) as AssistantMessage;
		expect(limitMsg.stopReason).toBe("error");
		expect(limitMsg.errorMessage).toMatch(/^Claude Code usage limit reached; resets at .+\.$/);
		limitSession.dispose();

		// Model not available.
		fake.setScenario({ loggedIn: true, mode: "model_unavailable" });
		const { session: modelSession } = await createClaudeSession({ cwd, ui });
		await modelSession.prompt("Hello");
		const modelMsg = modelSession.messages.at(-1) as AssistantMessage;
		expect(modelMsg.stopReason).toBe("error");
		expect(modelMsg.errorMessage).toBe('Model "sonnet" is not available in Claude Code.');
		modelSession.dispose();

		// Early crash without output.
		fake.setScenario({ loggedIn: true, mode: "crash", exitCode: 1 });
		const { session: crashSession } = await createClaudeSession({ cwd, ui });
		await crashSession.prompt("Hello");
		const crashMsg = crashSession.messages.at(-1) as AssistantMessage;
		expect(crashMsg.stopReason).toBe("error");
		expect(crashMsg.errorMessage).toBe(ENDED_EARLY_ERROR);
		crashSession.dispose();
	});

	it("works with auth check, --list-models, print mode (-p), and hides provider when claude is not installed", async () => {
		const fake = setupFakeClaude({ loggedIn: true, emitTools: true, reply: "Printed answer." });
		const cwd = createTempDir("saturn-cwd-");

		// auth check when signed in -> ready.
		const authRuntimeReady = await createAuthCheckModelRuntime(AuthStorage.inMemory());
		const readyCheck = await checkProviderAuth(parseArgs(["--provider", "claude-code"]), authRuntimeReady, {
			refresh: true,
		});
		expect(readyCheck).toEqual({ status: "ready", provider: "claude-code", authType: "api_key" });

		// auth check when signed out -> not_ready.
		fake.setScenario({ loggedIn: false });
		const authRuntimeSignedOut = await createAuthCheckModelRuntime(AuthStorage.inMemory());
		const signedOutCheck = await checkProviderAuth(parseArgs(["--provider", "claude-code"]), authRuntimeSignedOut, {
			refresh: true,
		});
		expect(signedOutCheck).toEqual({
			status: "not_ready",
			provider: "claude-code",
			reason: "credentials_not_configured",
		});

		// --list-models includes opus, sonnet, haiku.
		fake.setScenario({ loggedIn: true, emitTools: true, reply: "Printed answer." });
		const { services, session } = await createClaudeSession({ cwd, mode: "print" });
		const printedLines: string[] = [];
		const logSpy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
			printedLines.push(String(line));
		});
		try {
			await listModels(services.modelRuntime, "claude-code");
		} finally {
			logSpy.mockRestore();
		}
		const table = printedLines.join("\n");
		expect(table).toContain("claude-code");
		expect(table).toContain("opus");
		expect(table).toContain("sonnet");
		expect(table).toContain("haiku");

		// Print mode (-p) prints the final answer text cleanly even when Claude Code ran tools.
		const stdoutChunks: string[] = [];
		const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
			chunk: string | Uint8Array,
			encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
			cb?: (err?: Error | null) => void,
		) => {
			stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
			const done = typeof encodingOrCb === "function" ? encodingOrCb : cb;
			done?.(null);
			return true;
		}) as typeof process.stdout.write);
		try {
			const runtimeHost = {
				session,
				setRebindSession: () => {},
				takeUnreportedDiagnostics: () => [],
				dispose: async () => session.dispose(),
				newSession: async () => ({ cancelled: false }),
				fork: async () => ({ cancelled: false }),
				switchSession: async () => ({ cancelled: false }),
			};
			const exitCode = await runPrintMode(runtimeHost as never, {
				mode: "text",
				initialMessage: "Run print mode",
			});
			expect(exitCode).toBe(0);
		} finally {
			writeSpy.mockRestore();
		}
		expect(stdoutChunks.join("")).toContain("Printed answer.");

		// When claude is absent from PATH, provider is hidden and auth check reports not_ready.
		const emptyBin = createTempDir("saturn-empty-path-");
		vi.stubEnv("PATH", emptyBin);
		expect(findClaudeExecutable()).toBeUndefined();
		const absentRuntime = await createAuthCheckModelRuntime(AuthStorage.inMemory());
		const absentCheck = await checkProviderAuth(parseArgs(["--provider", "claude-code"]), absentRuntime, {
			refresh: true,
		});
		expect(absentCheck.status).toBe("not_ready");
	});

	it("hands off context when switching to and from another model and falls back when a resumed session is gone", async () => {
		const fake = setupFakeClaude({ loggedIn: true, emitTools: true, reply: "Claude checked package.json." });
		const cwd = createTempDir("saturn-cwd-");
		const { ui } = createStubUI();
		const { session, services } = await createClaudeSession({ cwd, ui });

		const otherSeenContexts: TranscriptContext[] = [];
		const otherModel = {
			id: "other-1",
			name: "Other Model",
			api: "other-api" as const,
			provider: "other-provider",
			baseUrl: "",
			reasoning: false,
			input: ["text"] as ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 4096,
		};
		const otherProvider: Provider<"other-api"> = {
			id: "other-provider",
			name: "Other",
			auth: {
				apiKey: {
					name: "Other",
					check: async () => ({ type: "api_key", source: "test" }),
					resolve: async () => ({ auth: { apiKey: "test" }, source: "test" }),
				},
			},
			getModels: () => [otherModel],
			chatApis: ["other-api"],
			stream: (model, context) => {
				otherSeenContexts.push(context);
				const stream = createAssistantMessageEventStream();
				const msg: AssistantMessage = {
					role: "assistant",
					content: [{ type: "text", text: "Other model answer." }],
					api: model.api,
					provider: model.provider,
					model: model.id,
					usage: {
						input: 10,
						output: 5,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 15,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: Date.now(),
				};
				queueMicrotask(() => {
					stream.push({ type: "start", partial: msg });
					stream.push({ type: "done", reason: "stop", message: msg });
					stream.end();
				});
				return stream;
			},
			streamSimple(model, context) {
				return this.stream(model, context);
			},
		};
		services.modelRuntime.registerNativeProvider(otherProvider);
		await services.modelRuntime.refresh({ allowNetwork: false });

		// Turn 1: start on other-provider.
		await session.setModel(otherModel);
		await session.prompt("Initial question on other model");

		// Turn 2: switch to Claude Code -> gets Turn 1 once as context.
		const claudeModel = services.modelRuntime.getModel(CLAUDE_CODE_PROVIDER_ID, "sonnet")!;
		await session.setModel(claudeModel);
		await session.prompt("Now inspect files with Claude");
		const inv1 = fake.readInvocations()[0]!;
		expect(inv1.args).not.toContain("--resume");
		const claudeSid1 = inv1.args[inv1.args.indexOf("--session-id") + 1]!;
		const turn2Text = (inv1.stdinLines[0] as { message: { content: string } }).message.content;
		expect(turn2Text).toContain("Initial question on other model");
		expect(turn2Text).toContain("Other model answer.");
		expect(turn2Text).toContain("Now inspect files with Claude");

		// Turn 3: stay on Claude Code -> resumes claudeSid1 without resending Turn 1.
		fake.setScenario({ loggedIn: true, emitTools: false, reply: "Follow-up on Claude." });
		await session.prompt("Second Claude turn");
		const inv2 = fake.readInvocations()[1]!;
		expect(inv2.args).toContain("--resume");
		expect(inv2.args).toContain(claudeSid1);
		expect((inv2.stdinLines[0] as { message: { content: string } }).message.content).toBe("Second Claude turn");

		// Turn 4: switch away back to other-provider -> sees what Claude said AND what tools Claude ran.
		await session.setModel(otherModel);
		await session.prompt("Summarize what Claude did");
		const lastOtherContext = otherSeenContexts.at(-1)!;
		const flattened = lastOtherContext.messages
			.map((m) =>
				typeof m.content === "string"
					? m.content
					: m.content.map((b) => (b.type === "text" ? b.text : "")).join(" "),
			)
			.join("\n");
		expect(flattened).toContain("Claude checked package.json.");
		expect(flattened).toContain("Read package.json (ok)");

		// Turn 5: switch back to Claude Code -> must NOT resume claudeSid1 because other-provider ran in between.
		await session.setModel(claudeModel);
		await session.prompt("Back on Claude");
		const inv3 = fake.readInvocations()[2]!;
		expect(inv3.args).not.toContain("--resume");
		const claudeSid2 = inv3.args[inv3.args.indexOf("--session-id") + 1]!;
		expect(claudeSid2).not.toBe(claudeSid1);

		// Turn 6: if Claude reports the resumed session is missing on disk, Saturn retries once with a fresh session.
		fake.setScenario({ loggedIn: true, mode: "resume_missing_once", reply: "Recovered in new session." });
		await session.prompt("Trigger resume fallback");
		const invsAfterFallback = fake.readInvocations();
		expect(invsAfterFallback[3]!.args).toContain("--resume");
		expect(invsAfterFallback[3]!.args).toContain(claudeSid2);
		expect(invsAfterFallback[4]!.args).not.toContain("--resume");
		const lastMsg = session.messages.at(-1) as AssistantMessage;
		expect(lastMsg.stopReason).toBe("stop");
		expect(lastMsg.content.map((b) => (b.type === "text" ? b.text : "")).join("")).toContain(
			"Recovered in new session.",
		);

		session.dispose();
	});
});
