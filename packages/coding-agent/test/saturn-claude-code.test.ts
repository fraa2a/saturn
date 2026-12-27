import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ModelInfo, Options, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	contentText,
	createAssistantMessageEventStream,
	normalizeContext,
	type Provider,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/cli/args.ts";
import { checkProviderAuth, createAuthCheckModelRuntime } from "../src/cli/auth-check.ts";
import { listModels } from "../src/cli/list-models.ts";
import { createAgentSessionFromServices, createAgentSessionServices } from "../src/core/agent-session-services.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { AgentActivity, ExtensionUIContext } from "../src/core/extensions/types.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { findClaudeExecutable } from "../src/extensions/claude-code/process.ts";
import {
	buildPlanUsage,
	describeToolTarget,
	ENDED_EARLY_ERROR,
	extractRateLimitResetMs,
	formatClaudeError,
	isClaudeAccountSignedIn,
	mergeSupportedModels,
	NOT_INSTALLED_ERROR,
	NOT_SIGNED_IN_ERROR,
} from "../src/extensions/claude-code/protocol.ts";
import {
	CLAUDE_CODE_PROVIDER_ID,
	createClaudeCodeProviderHandle,
	DEFAULT_CLAUDE_CODE_MODELS,
} from "../src/extensions/claude-code/provider.ts";
import { probeClaudeSdk, runClaudeStep } from "../src/extensions/claude-code/sdk-runner.ts";
import {
	type ClaudeCodeSessionLink,
	SESSION_LINK_ENTRY_TYPE,
	WAKE_MESSAGE_TYPE,
} from "../src/extensions/claude-code/session-link.ts";
import { builtInExtensions } from "../src/extensions/index.ts";
import { runPrintMode } from "../src/modes/print-mode.ts";

interface FakeClaudeInvocation {
	args: string[];
	cwd: string;
	stdinLines: unknown[];
	interrupted?: boolean;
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

/** Reads `--flag=value` or `--flag value` from CLI arguments passed by `@anthropic-ai/claude-agent-sdk`. */
function getFlagValue(args: readonly string[], flag: string): string | undefined {
	const prefix = `${flag}=`;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg.startsWith(prefix)) return arg.slice(prefix.length);
		if (arg === flag && i + 1 < args.length) return args[i + 1];
	}
	return undefined;
}

/**
 * Installs a cross-platform fake `claude` executable first on PATH in an isolated temp home so tests
 * run through the real `@anthropic-ai/claude-agent-sdk` without touching ~/.pi, ~/.saturn, ~/.claude,
 * or a real Claude quota.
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

const getFlag = (flag) => {
  const prefix = flag + "=";
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith(prefix)) return args[i].slice(prefix.length);
    if (args[i] === flag && i + 1 < args.length) return args[i + 1];
  }
  return undefined;
};

const writeJson = (obj) => {
  process.stdout.write(JSON.stringify(obj) + "\\n");
};

if (args[0] === "--version") {
  process.stdout.write("2.1.354 (Fake Claude Code)\\n");
  process.exit(0);
}

const stdinLines = [];
let logged = false;
const logInvocation = (extra = {}) => {
  if (!logPath || logged) return;
  logged = true;
  appendFileSync(logPath, JSON.stringify({ args, cwd: process.cwd(), stdinLines, ...extra }) + "\\n", "utf8");
};

const resumeId = getFlag("--resume");
const sessionId = resumeId || getFlag("--session-id") || "00000000-0000-4000-8000-000000000001";
const model = getFlag("--model") || "sonnet";
const assistantUuid = scenario.assistantUuid || "00000000-0000-4000-8000-0000000000aa";

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let handledUser = false;
let pendingControlResolve = null;
let pendingUserResolve = null;
let stallTimer = null;

rl.on("close", () => {
  if (stallTimer) clearInterval(stallTimer);
  process.exit(0);
});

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

  if (parsed.type === "control_request") {
    const subtype = parsed.request?.subtype;
    if (subtype === "initialize") {
      const loggedIn = scenario.loggedIn !== false;
      const account = loggedIn
        ? { email: "user@example.com", subscriptionType: "max", tokenSource: "oauth", apiProvider: "firstParty" }
        : { tokenSource: "none", apiProvider: "firstParty" };
      const models = scenario.supportedModels || [
        { value: "default", displayName: "Default (recommended)", description: "Default model" },
        { value: "opus", displayName: "Claude Opus", description: "Most capable", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "max"] },
        { value: "sonnet", displayName: "Claude Sonnet", description: "Balanced", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
        { value: "haiku", displayName: "Claude Haiku", description: "Fast", supportsEffort: false },
      ];
      writeJson({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: parsed.request_id,
          response: {
            commands: [],
            output_style: "default",
            available_output_styles: ["default"],
            models,
            account,
          },
        },
      });
      return;
    }

    if (subtype === "interrupt") {
      writeJson({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: parsed.request_id,
          response: {},
        },
      });
      if (stallTimer) clearInterval(stallTimer);
      logInvocation({ interrupted: true });
      writeJson({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        duration_ms: 10,
        duration_api_ms: 0,
        num_turns: 0,
        stop_reason: null,
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        modelUsage: {},
        permission_denials: [],
        errors: ["Interrupted"],
        uuid: "00000000-0000-4000-8000-0000000000ff",
        session_id: sessionId,
      });
      process.exit(0);
    }

    writeJson({
      type: "control_response",
      response: { subtype: "success", request_id: parsed.request_id, response: {} },
    });
    return;
  }

  if (parsed.type === "control_response" && pendingControlResolve) {
    const resolve = pendingControlResolve;
    pendingControlResolve = null;
    resolve(parsed);
    return;
  }

  if (parsed.type === "user" && pendingUserResolve) {
    pendingUserResolve();
    pendingUserResolve = null;
    return;
  }

  if (parsed.type !== "user" || handledUser) return;
  handledUser = true;
  const mode = scenario.mode || "normal";

  // Writes the messages of the scenario in order, stopping where they wait for Saturn's next line.
  if (mode === "script") {
    logInvocation();
    for (const item of scenario.script) {
      if (item === "wait for user") await new Promise((resolve) => { pendingUserResolve = resolve; });
      else if (typeof item === "number") await new Promise((resolve) => setTimeout(resolve, item));
      else writeJson({ session_id: sessionId, uuid: "00000000-0000-4000-8000-0000000000bb", parent_tool_use_id: null, ...item });
      if (item.type === "control_request") {
        const answer = await new Promise((resolve) => { pendingControlResolve = resolve; });
        appendFileSync(logPath + ".answers", JSON.stringify(answer.response.response) + "\\n");
      }
    }
    return;
  }

  if (mode === "crash") {
    logInvocation();
    if (scenario.stderr) process.stderr.write(scenario.stderr + "\\n");
    process.exit(scenario.exitCode ?? 1);
  }

  if (mode === "stall") {
    writeJson({ type: "system", subtype: "init", session_id: sessionId, model: "claude-" + model, uuid: "00000000-0000-4000-8000-000000000010" });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000011",
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000012",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Starting..." } },
    });
    stallTimer = setInterval(() => {}, 10_000);
    return;
  }

  if (mode === "rate_limit") {
    logInvocation();
    if (scenario.resetsAt) {
      writeJson({
        type: "rate_limit_event",
        session_id: sessionId,
        uuid: "00000000-0000-4000-8000-000000000013",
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
      duration_ms: 10,
      duration_api_ms: 0,
      num_turns: 0,
      stop_reason: null,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: {},
      permission_denials: [],
      errors: [scenario.errorText || "You have hit your session limit."],
      uuid: "00000000-0000-4000-8000-000000000014",
      session_id: sessionId,
    });
    process.exit(0);
  }

  if (mode === "model_unavailable") {
    logInvocation();
    writeJson({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 10,
      duration_api_ms: 0,
      num_turns: 0,
      stop_reason: null,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: {},
      permission_denials: [],
      errors: ["Model not found: " + model],
      uuid: "00000000-0000-4000-8000-000000000015",
      session_id: sessionId,
    });
    process.exit(0);
  }

  if (mode === "resume_missing_once" && resumeId) {
    logInvocation();
    writeJson({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 10,
      duration_api_ms: 0,
      num_turns: 0,
      stop_reason: null,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: {},
      permission_denials: [],
      errors: ["No conversation found with session ID: " + sessionId],
      uuid: "00000000-0000-4000-8000-000000000016",
      session_id: sessionId,
    });
    process.exit(0);
  }

  writeJson({ type: "system", subtype: "init", session_id: sessionId, model: "claude-" + model, uuid: "00000000-0000-4000-8000-000000000017" });

  if (scenario.emitMalformedAndSplit) {
    process.stdout.write("not json at all\\n");
    process.stdout.write("{broken json\\n");
    const splitLine = JSON.stringify({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000018",
      event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    });
    process.stdout.write(splitLine.slice(0, 25));
    await new Promise((r) => setTimeout(r, 15));
    process.stdout.write(splitLine.slice(25) + "\\n");
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000019",
      event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking files." } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-00000000001a",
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
        tool_use_id: "tool-perm-1",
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
      session_id: sessionId,
      uuid: assistantUuid,
      message: {
        role: "assistant",
        model: "claude-" + model,
        content: [{ type: "tool_use", id: "tool-perm-1", name: "Bash", input: { command: "git status" } }],
      },
    });
    writeJson({
      type: "user",
      parent_tool_use_id: null,
      session_id: sessionId,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tool-perm-1", is_error: behavior !== "allow" }],
      },
    });
    const reply = behavior === "allow" ? "Permission granted and git status ran." : "Command was denied.";
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000021",
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000022",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000023",
      event: { type: "content_block_stop", index: 0 },
    });
    logInvocation();
    writeJson({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 15,
      duration_api_ms: 10,
      num_turns: 1,
      stop_reason: "end_turn",
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000024",
      result: reply,
      total_cost_usd: 0.12,
      usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 },
      modelUsage: {},
      permission_denials:
        behavior === "allow" ? [] : [{ tool_name: "Bash", tool_use_id: "tool-perm-1", tool_input: { command: "git status" } }],
    });
    process.exit(0);
  }

  if (scenario.emitTools) {
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000030",
      event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Read", input: {} } },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000031",
      event: {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"file_path":"package.json"}' },
      },
    });
    writeJson({
      type: "stream_event",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000032",
      event: { type: "content_block_stop", index: 1 },
    });
    writeJson({
      type: "assistant",
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: "00000000-0000-4000-8000-000000000033",
      message: {
        role: "assistant",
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
      session_id: sessionId,
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", is_error: false },
          { type: "tool_result", tool_use_id: "t2", is_error: true, content: "1 test failed" },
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
    session_id: sessionId,
    uuid: "00000000-0000-4000-8000-000000000040",
    event: { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
  });
  const half = Math.max(1, Math.floor(reply.length / 2));
  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: "00000000-0000-4000-8000-000000000041",
    event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: reply.slice(0, half) } },
  });
  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: "00000000-0000-4000-8000-000000000042",
    event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: reply.slice(half) } },
  });
  writeJson({
    type: "stream_event",
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: "00000000-0000-4000-8000-000000000043",
    event: { type: "content_block_stop", index: 2 },
  });
  writeJson({
    type: "assistant",
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: assistantUuid,
    message: {
      role: "assistant",
      model: "claude-" + model,
      content: [{ type: "text", text: reply }],
    },
  });

  logInvocation();
  writeJson({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 20,
    duration_api_ms: 15,
    num_turns: 1,
    stop_reason: "end_turn",
    session_id: sessionId,
    uuid: "00000000-0000-4000-8000-000000000044",
    result: reply,
    total_cost_usd: 0.42,
    usage: { input_tokens: 200, output_tokens: 45, cache_read_input_tokens: 80, cache_creation_input_tokens: 20 },
    modelUsage: {},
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
	agentLists: Array<{ source: string; agents: readonly AgentActivity[] }>;
} {
	const notifications: Array<{ message: string; type?: string }> = [];
	const agentLists: Array<{ source: string; agents: readonly AgentActivity[] }> = [];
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
		setWidget: () => {},
		setAgents: (source, agents) => {
			agentLists.push({ source, agents });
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
	return { ui, notifications, agentLists };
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

/** One line for a message: who wrote it, its tool calls and its text. */
function describeMessage(message: AgentMessage): string {
	switch (message.role) {
		case "assistant": {
			const parts = message.content.map((block) => {
				if (block.type === "text") return block.text;
				return block.type === "toolCall" ? `${block.name}(${describeToolTarget(block.name, block.arguments)})` : "";
			});
			return `assistant: ${parts.join(" ")}`;
		}
		case "toolResult":
			return `${message.toolName} ${message.isError ? "failed" : "ok"}: ${contentText(message.content, "")}`;
		case "custom":
			return `${message.customType}: ${contentText(message.content, "")}`;
		case "user":
			return `user: ${contentText(message.content, "")}`;
		default:
			return message.role;
	}
}

afterEach(() => {
	vi.unstubAllEnvs();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
});

describe("claude-code formatting, models, and SDK options", () => {
	it("formats tool targets, plan usage, sign-in status, rate limits, models, and plain one-sentence errors", () => {
		expect(describeToolTarget("Bash", { command: "npm test\nsecond line" })).toBe("npm test second line");
		expect(describeToolTarget("Read", { file_path: "src/index.ts" })).toBe("src/index.ts");
		expect(describeToolTarget("Grep", { pattern: "foo", path: "src" })).toBe("foo in src");

		const usage = buildPlanUsage({
			input_tokens: 5,
			output_tokens: 10,
			cache_read_input_tokens: 60,
			cache_creation_input_tokens: 5,
		});
		expect(usage).toMatchObject({ input: 5, output: 10, cacheRead: 60, cacheWrite: 5, totalTokens: 80 });
		expect(usage.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

		expect(extractRateLimitResetMs({ status: "rejected", resetsAt: 1700000000 })).toBe(1700000000 * 1000);
		expect(isClaudeAccountSignedIn({ tokenSource: "none", apiProvider: "firstParty" })).toBe(false);
		expect(isClaudeAccountSignedIn({ tokenSource: "oauth", apiProvider: "firstParty" })).toBe(true);
		expect(isClaudeAccountSignedIn({ tokenSource: "none", apiProvider: "bedrock" })).toBe(true);
		expect(isClaudeAccountSignedIn({ tokenSource: "none", apiKeySource: "env", apiProvider: "firstParty" })).toBe(
			true,
		);

		const merged = mergeSupportedModels(DEFAULT_CLAUDE_CODE_MODELS, [
			{ value: "default", displayName: "Default", description: "Default alias" },
			{
				value: "sonnet[1m]",
				displayName: "Claude Sonnet 1M",
				description: "Long context",
				supportsEffort: true,
				supportedEffortLevels: ["low", "medium", "high"],
			},
		]);
		expect(merged.changed).toBe(true);
		expect(merged.models.map((m) => m.id)).toEqual(["opus", "sonnet", "haiku", "sonnet[1m]"]);
		expect(merged.models.find((m) => m.id === "sonnet[1m]")?.contextWindow).toBe(1_000_000);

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
	});

	it("passes official Claude Code presets, settingSources, pathToClaudeCodeExecutable, resumeSessionAt, and canUseTool to the SDK query", async () => {
		setupFakeClaude();
		const capturedOptions: Options[] = [];
		let interrupted = false;

		const fakeQuery = ((params: { prompt: AsyncIterable<unknown>; options?: Options }) => {
			const opts = params.options ?? {};
			capturedOptions.push(opts);
			const sessionId = opts.resume ?? opts.sessionId ?? randomUUID();
			const assistantUuid = randomUUID();
			const messages: SDKMessage[] = [
				{
					type: "assistant",
					parent_tool_use_id: null,
					session_id: sessionId,
					uuid: assistantUuid,
					message: {
						id: "msg_1",
						type: "message",
						role: "assistant",
						model: "claude-sonnet",
						content: [{ type: "text", text: "From fake query" }],
						stop_reason: "end_turn",
						stop_sequence: null,
						usage: {
							input_tokens: 10,
							output_tokens: 5,
							cache_read_input_tokens: 0,
							cache_creation_input_tokens: 0,
						},
					} as never,
				},
				{
					type: "result",
					subtype: "success",
					is_error: false,
					duration_ms: 5,
					duration_api_ms: 5,
					num_turns: 1,
					stop_reason: "end_turn",
					result: "From fake query",
					total_cost_usd: 0.01,
					usage: {
						input_tokens: 10,
						output_tokens: 5,
						cache_read_input_tokens: 0,
						cache_creation_input_tokens: 0,
					} as never,
					modelUsage: {},
					permission_denials: [],
					uuid: randomUUID(),
					session_id: sessionId,
				},
			];

			async function* iterate(): AsyncGenerator<SDKMessage> {
				// The input stays open for prompts sent while Claude works.
				await params.prompt[Symbol.asyncIterator]().next();
				for (const message of messages) yield message;
			}

			const gen = iterate();
			const stub = Object.assign(gen, {
				accountInfo: async () => ({ tokenSource: "oauth", apiProvider: "firstParty" as const }),
				supportedModels: async (): Promise<ModelInfo[]> => [
					{ value: "opus", displayName: "Claude Opus", description: "" },
					{ value: "sonnet[1m]", displayName: "Claude Sonnet 1M", description: "" },
				],
				interrupt: async () => {
					interrupted = true;
				},
				setModel: async () => {},
				applyFlagSettings: async () => {},
				close: () => {},
			});
			return stub as unknown as Query;
		}) as typeof import("@anthropic-ai/claude-agent-sdk").query;

		const probe = await probeClaudeSdk({ queryFn: fakeQuery });
		expect(probe.kind).toBe("signed_in");
		if (probe.kind === "signed_in") {
			expect(probe.models.some((m) => m.value === "sonnet[1m]")).toBe(true);
		}
		expect(capturedOptions[0]?.pathToClaudeCodeExecutable).toBe(findClaudeExecutable());
		expect(capturedOptions[0]?.settingSources).toEqual(["user", "project", "local"]);
		expect(capturedOptions[0]?.persistSession).toBe(false);

		const handle = createClaudeCodeProviderHandle({ queryFn: fakeQuery });
		const stream = createAssistantMessageEventStream();
		const resumeAt = randomUUID();
		await runClaudeStep(
			stream,
			DEFAULT_CLAUDE_CODE_MODELS[1]!,
			normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: Date.now() }] }),
			{ reasoning: "high" },
			{
				queryFn: fakeQuery,
				conversation: {
					live: undefined,
					askedCalls: new Set(),
					canStay: false,
					resolveSessionAction: () => ({
						kind: "resume",
						claudeSessionId: "00000000-0000-4000-8000-000000000123",
						resumeSessionAt: resumeAt,
						text: "Hello",
						images: [],
						fallbackText: "Hello",
					}),
					readNewPrompt: () => undefined,
					onPermissionRequest: async () => ({ kind: "deny", message: "No." }),
					onQuestions: async () => undefined,
					replaceToolResult: async () => undefined,
					onNotice: () => {},
					onSelfTurn: () => {},
					onAgents: () => {},
					onTurnEnd: () => {},
				},
				onProbeResult: (result) => {
					if (result.kind === "signed_in") handle.updateSupportedModels(result.models);
				},
			},
		);

		const turnOpts = capturedOptions[1]!;
		expect(turnOpts.pathToClaudeCodeExecutable).toBe(findClaudeExecutable());
		expect(turnOpts.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
		expect(turnOpts.tools).toEqual({ type: "preset", preset: "claude_code" });
		expect(turnOpts.settingSources).toEqual(["user", "project", "local"]);
		expect(turnOpts.includePartialMessages).toBe(true);
		expect(turnOpts.resume).toBe("00000000-0000-4000-8000-000000000123");
		expect(turnOpts.resumeSessionAt).toBe(resumeAt);
		expect(turnOpts.effort).toBe("high");
		expect(typeof turnOpts.canUseTool).toBe("function");
		expect(turnOpts.permissionMode).toBeUndefined();
		expect(turnOpts.allowDangerouslySkipPermissions).toBeUndefined();
		expect(interrupted).toBe(false);
		expect(handle.provider.getModels().some((m) => m.id === "sonnet[1m]")).toBe(true);
	});
});

describe("claude-code end-to-end through @anthropic-ai/claude-agent-sdk and fake claude executable", () => {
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
		expect(getFlagValue(invocations[0]!.args, "--effort")).toBe("high");
		expect(getFlagValue(invocations[0]!.args, "--setting-sources")).toBe("user,project,local");
		expect(invocations[0]!.args).not.toContain("--dangerously-skip-permissions");
		expect(invocations[0]!.args.join(" ")).not.toContain("bypassPermissions");
		const userLine = invocations[0]!.stdinLines.find(
			(entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "user",
		) as { message: { content: Array<{ type: string }> } };
		expect(userLine.message.content[0]?.type).toBe("image");

		session.dispose();
	});

	it("makes each step of Claude Code a turn with its calls and results, without running a Saturn tool of the same name", async () => {
		setupFakeClaude({ emitTools: true, reply: "Read package.json and ran tests." });
		const cwd = createTempDir("saturn-cwd-");
		const { ui } = createStubUI();
		const saturnToolSpy = vi.fn(async () => ({
			content: [{ type: "text" as const, text: "should not run" }],
			details: {},
		}));
		const { session } = await createClaudeSession({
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
			],
		});

		await session.prompt("Check tests");

		expect(saturnToolSpy).not.toHaveBeenCalled();
		const steps = session.messages.filter((message) => message.role !== "system").map(describeMessage);
		expect(steps).toEqual([
			"user: Check tests",
			"assistant: Read(package.json) Bash(npm test)",
			"Read ok: ",
			"Bash failed: 1 test failed",
			"assistant: Read package.json and ran tests.",
		]);
		session.dispose();
	});

	it("passes on prompts written while Claude works, and turns it starts by itself", async () => {
		const text = (value: string) => ({ type: "assistant", message: { content: [{ type: "text", text: value }] } });
		const result = {
			type: "result",
			subtype: "success",
			is_error: false,
			result: "",
			permission_denials: [],
			usage: {},
		};
		const task = { type: "system", task_id: "a1", tool_use_id: "t1", description: "Review" };
		const fake = setupFakeClaude({
			mode: "script",
			script: [
				{
					type: "assistant",
					message: { content: [{ type: "tool_use", id: "t1", name: "Agent", input: { description: "Review" } }] },
				},
				{ ...task, subtype: "background_tasks_changed", tasks: [task] },
				{ ...task, subtype: "task_started", task_type: "local_agent", is_backgrounded: true },
				{
					type: "user",
					message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "Started." }] },
				},
				"wait for user",
				text("Noted."),
				result,
				50,
				{ ...task, subtype: "task_notification", status: "completed", summary: "" },
				{ ...task, subtype: "background_tasks_changed", tasks: [] },
				text("The review is done."),
				result,
			],
		});
		const cwd = createTempDir("saturn-cwd-");
		const { ui, agentLists } = createStubUI();
		const { session } = await createClaudeSession({ cwd, ui, mode: "rpc" });
		const steer = session.subscribe((event) => {
			if (event.type === "tool_execution_start") void session.steer("Be brief");
		});

		await session.prompt("Review this");
		steer();
		await vi.waitFor(() => expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" }));
		await vi.waitFor(() =>
			expect(session.messages.map(describeMessage).at(-1)).toBe("assistant: The review is done."),
		);

		expect(session.messages.filter((message) => message.role !== "system").map(describeMessage)).toEqual([
			"user: Review this",
			"assistant: Agent(Review)",
			"Agent ok: Started.",
			"user: Be brief",
			"assistant: Noted.",
			`${WAKE_MESSAGE_TYPE}: Agent "Review" finished.`,
			"assistant: The review is done.",
		]);
		expect(agentLists.at(-1)?.agents).toMatchObject([
			{ id: "a1", title: "Review", status: "done", toolCallId: "t1" },
		]);
		expect(fake.readInvocations()).toHaveLength(1);
		session.dispose();
	});

	it("shows a prompt that a hook refused, without retrying it, and goes on with the same Claude session", async () => {
		const uuid = "00000000-0000-4000-8000-000000000101";
		const fake = setupFakeClaude({ reply: "First.", assistantUuid: uuid });
		const cwd = createTempDir("saturn-cwd-");
		const { ui } = createStubUI();
		const { session } = await createClaudeSession({ cwd, ui, mode: "rpc" });
		await session.prompt("One");
		const claudeSessionId = getFlagValue(fake.readInvocations()[0]!.args, "--session-id");

		// The reason holds a word that Saturn would retry an API error for.
		const reason = "The cache is cold: rate limit of 500";
		const outcome = { kind: "dropped_by_hook", prompt_kept: false, reason };
		fake.setScenario({
			mode: "script",
			script: [
				{
					type: "system",
					subtype: "informational",
					level: "warning",
					content: reason,
					prompt_submit_outcome: outcome,
				},
				{ type: "result", subtype: "success", is_error: false, result: reason, permission_denials: [], usage: {} },
			],
		});
		await session.prompt("Two");
		expect(session.messages.at(-1)).toMatchObject({ stopReason: "error", errorMessage: `Not sent: ${reason}` });

		fake.setScenario({ reply: "Third." });
		await session.prompt("Two again");
		const invocations = fake.readInvocations();
		expect(invocations).toHaveLength(3);
		expect(getFlagValue(invocations[2]!.args, "--resume")).toBe(claudeSessionId);
		expect(getFlagValue(invocations[2]!.args, "--resume-session-at")).toBe(uuid);
		expect(invocations[2]!.stdinLines).toContainEqual(
			expect.objectContaining({ message: { role: "user", content: "Two again" } }),
		);
		session.dispose();
	});

	it("asks the questions of Claude Code and its hooks, and returns the chosen answers", async () => {
		const questions = [
			{ question: "Send?", header: "Cache", options: [{ label: "Send anyway" }, { label: "Don't send" }] },
			{ question: "Which?", multiSelect: true, options: [{ label: "A", description: "first" }, { label: "B" }] },
		];
		const request = {
			subtype: "can_use_tool",
			tool_name: "AskUserQuestion",
			tool_use_id: "q1",
			input: { questions },
		};
		const fake = setupFakeClaude({
			mode: "script",
			script: [
				{ type: "control_request", request_id: "ask-1", request },
				{ type: "result", subtype: "success", is_error: false, result: "Ok.", permission_denials: [], usage: {} },
			],
		});
		const picks = ["Send anyway", "[ ] A: first", "[ ] B", "Done"];
		const { ui } = createStubUI({ select: async () => picks.shift() });
		const { session } = await createClaudeSession({ cwd: createTempDir("saturn-cwd-"), ui });
		await session.prompt("Go");
		const answer = JSON.parse(readFileSync(`${fake.logFile}.answers`, "utf8"));
		expect(answer).toMatchObject({
			behavior: "allow",
			updatedInput: { answers: { "Send?": "Send anyway", "Which?": "A, B" } },
		});
		session.dispose();
	});

	it("handles permission requests through SDK canUseTool + Saturn Allow/Deny dialog and reports automatic refusals", async () => {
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
		expect(describeMessage(session.messages.at(-1)!)).toContain("Permission granted");

		const controlReply = fake
			.readInvocations()[0]!
			.stdinLines.find(
				(entry) =>
					typeof entry === "object" &&
					entry !== null &&
					(entry as { type?: string; response?: { request_id?: string } }).type === "control_response" &&
					(entry as { response?: { request_id?: string } }).response?.request_id === "perm-1",
			) as { response: { response: { behavior: string } } };
		expect(controlReply.response.response.behavior).toBe("allow");
		session.dispose();

		// Automatic refusal notification when Claude Code denies without user dialog.
		fake.setScenario({
			mode: "normal",
			reply: "Could not edit file.",
			automaticDenials: [{ tool_name: "Write", tool_use_id: "t-deny", tool_input: { file_path: ".env" } }],
		});
		const { ui: ui2, notifications } = createStubUI();
		const { session: session2 } = await createClaudeSession({ cwd, ui: ui2 });
		await session2.prompt("Write .env");
		expect(notifications.some((n) => n.message.includes("Write (.env)") && n.message.includes("/permissions"))).toBe(
			true,
		);
		session2.dispose();
	});

	it("resumes with resume + resumeSessionAt on consecutive turns, starts fresh on tree backtrack/fork/compact, and persists across Saturn resume", async () => {
		const uuid1 = "00000000-0000-4000-8000-000000000101";
		const uuid2 = "00000000-0000-4000-8000-000000000102";
		const fake = setupFakeClaude({ reply: "Turn reply.", assistantUuid: uuid1 });
		const cwd = createTempDir("saturn-cwd-");
		const sessionsDir = createTempDir("saturn-sessions-");
		const sessionManager = SessionManager.create(cwd, sessionsDir);
		const { ui } = createStubUI();
		const { session } = await createClaudeSession({ cwd, sessionManager, ui });

		// Turn 1: fresh Claude Code session.
		await session.prompt("First question");
		const inv1 = fake.readInvocations()[0]!;
		const claudeSession1 = getFlagValue(inv1.args, "--session-id")!;
		expect(claudeSession1).toBeTruthy();
		const leafAfterTurn1 = sessionManager.getLeafId()!;

		// Turn 2: consecutive turn resumes claudeSession1 at uuid1 with only the new prompt.
		fake.setScenario({ reply: "Turn 2 reply.", assistantUuid: uuid2 });
		await session.prompt("Second question");
		const inv2 = fake.readInvocations()[1]!;
		expect(getFlagValue(inv2.args, "--resume")).toBe(claudeSession1);
		expect(getFlagValue(inv2.args, "--resume-session-at")).toBe(uuid1);
		const turn2User = inv2.stdinLines.find(
			(entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "user",
		) as { message: { content: string } };
		expect(turn2User.message.content).toBe("Second question");

		// Persist & reopen the Saturn session: next turn still resumes claudeSession1 at uuid2!
		const sessionFile = sessionManager.getSessionFile()!;
		session.dispose();
		const reopenedManager = SessionManager.open(sessionFile);
		const { session: resumedSession } = await createClaudeSession({ cwd, sessionManager: reopenedManager, ui });
		await resumedSession.prompt("Third question after Saturn resume");
		const inv3 = fake.readInvocations()[2]!;
		expect(getFlagValue(inv3.args, "--resume")).toBe(claudeSession1);
		expect(getFlagValue(inv3.args, "--resume-session-at")).toBe(uuid2);

		// Go back in the tree to Turn 1: claudeSession1 already knows Turn 2 & 3, so Saturn must start a NEW session!
		await resumedSession.navigateTree(leafAfterTurn1, { summarize: false });
		await resumedSession.prompt("Alternate second question");
		const inv4 = fake.readInvocations()[3]!;
		expect(getFlagValue(inv4.args, "--resume")).toBeUndefined();
		const claudeSession2 = getFlagValue(inv4.args, "--session-id")!;
		expect(claudeSession2).not.toBe(claudeSession1);
		const turn4User = inv4.stdinLines.find(
			(entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "user",
		) as { message: { content: string } };
		expect(turn4User.message.content).toContain("First question");
		expect(turn4User.message.content).toContain("Alternate second question");

		// Add one more turn so prepareCompaction has earlier messages before the kept tail.
		await resumedSession.prompt("One more turn before compact");
		fake.setScenario({ reply: "## Goal\nSummary of work." });
		const compactResult = await resumedSession.compact();
		expect(compactResult.summary).toContain("Summary of work.");
		const compactInv = fake.readInvocations()[5]!;
		expect(getFlagValue(compactInv.args, "--tools")).toBe("");
		expect(compactInv.args).toContain("--no-session-persistence");
		expect(getFlagValue(compactInv.args, "--resume")).toBeUndefined();

		fake.setScenario({ reply: "After compact." });
		await resumedSession.prompt("Continue after compact");
		const invAfterCompact = fake.readInvocations()[6]!;
		expect(getFlagValue(invAfterCompact.args, "--resume")).toBeUndefined();
		expect(getFlagValue(invAfterCompact.args, "--session-id")).not.toBe(claudeSession2);
		resumedSession.dispose();

		// Forked Saturn session (different saturnSessionId) must not resume the parent's Claude session.
		const forkedFile = reopenedManager.createBranchedSession(leafAfterTurn1)!;
		const forkedManager = SessionManager.open(forkedFile);
		const { session: forkedSession } = await createClaudeSession({ cwd, sessionManager: forkedManager, ui });
		await forkedSession.prompt("Question on fork");
		const forkInv = fake.readInvocations()[7]!;
		expect(getFlagValue(forkInv.args, "--resume")).toBeUndefined();
		forkedSession.dispose();
	});

	it("interrupts cleanly via SDK interrupt() on Escape and does not resume the aborted Claude session", async () => {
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

		const inv1 = fake.readInvocations()[0];
		expect(inv1?.interrupted).toBe(true);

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
		expect(getFlagValue(nextInv.args, "--resume")).toBeUndefined();
		session.dispose();
	});

	it("discovers extra models from supportedModels() and reports sign-in, usage limit, unavailable model, and early exit in one plain sentence", async () => {
		const fake = setupFakeClaude({
			loggedIn: false,
			supportedModels: [
				{ value: "opus", displayName: "Claude Opus", description: "" },
				{ value: "sonnet", displayName: "Claude Sonnet", description: "" },
				{ value: "haiku", displayName: "Claude Haiku", description: "" },
				{ value: "sonnet[1m]", displayName: "Claude Sonnet 1M", description: "1M context" },
			],
		});
		const cwd = createTempDir("saturn-cwd-");
		const { ui, notifications } = createStubUI();
		const { session, services } = await createClaudeSession({ cwd, ui });

		// Choosing a Claude Code model when not signed in runs the lazy SDK probe, updates models, and notifies.
		await session.setModel(services.modelRuntime.getModel(CLAUDE_CODE_PROVIDER_ID, "opus")!);
		expect(notifications.some((n) => n.message === NOT_SIGNED_IN_ERROR)).toBe(true);
		expect(services.modelRuntime.getModel(CLAUDE_CODE_PROVIDER_ID, "sonnet[1m]")).toBeDefined();

		// Prompting while not signed in returns the same one-sentence error without running a user turn.
		await session.prompt("Hello");
		const notSignedInMsg = session.messages.at(-1) as AssistantMessage;
		expect(notSignedInMsg.stopReason).toBe("error");
		expect(notSignedInMsg.errorMessage).toBe(NOT_SIGNED_IN_ERROR);
		expect(fake.readInvocations()).toHaveLength(0);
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
		expect(getFlagValue(inv1.args, "--resume")).toBeUndefined();
		const claudeSid1 = getFlagValue(inv1.args, "--session-id")!;
		const turn2User = inv1.stdinLines.find(
			(entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "user",
		) as { message: { content: string } };
		expect(turn2User.message.content).toContain("Initial question on other model");
		expect(turn2User.message.content).toContain("Other model answer.");
		expect(turn2User.message.content).toContain("Now inspect files with Claude");

		// Turn 3: stay on Claude Code -> resumes claudeSid1 without resending Turn 1.
		fake.setScenario({ loggedIn: true, emitTools: false, reply: "Follow-up on Claude." });
		await session.prompt("Second Claude turn");
		const inv2 = fake.readInvocations()[1]!;
		expect(getFlagValue(inv2.args, "--resume")).toBe(claudeSid1);
		const turn3User = inv2.stdinLines.find(
			(entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "user",
		) as { message: { content: string } };
		expect(turn3User.message.content).toBe("Second Claude turn");

		// Turn 4: switch away back to other-provider -> sees what Claude said AND what tools Claude ran.
		await session.setModel(otherModel);
		await session.prompt("Summarize what Claude did");
		const lastOtherContext = otherSeenContexts.at(-1)!;
		const seen = lastOtherContext.messages.map(describeMessage);
		expect(seen).toContain("assistant: Claude checked package.json.");
		expect(seen).toContain("assistant: Read(package.json) Bash(npm test)");
		expect(seen).toContain("Bash failed: 1 test failed");

		// Turn 5: switch back to Claude Code -> must NOT resume claudeSid1 because other-provider ran in between.
		await session.setModel(claudeModel);
		await session.prompt("Back on Claude");
		const inv3 = fake.readInvocations()[2]!;
		expect(getFlagValue(inv3.args, "--resume")).toBeUndefined();
		const claudeSid2 = getFlagValue(inv3.args, "--session-id")!;
		expect(claudeSid2).not.toBe(claudeSid1);

		// Turn 6: if Claude reports the resumed session is missing on disk, Saturn retries once with a fresh session.
		fake.setScenario({ loggedIn: true, mode: "resume_missing_once", reply: "Recovered in new session." });
		await session.prompt("Trigger resume fallback");
		const invsAfterFallback = fake.readInvocations();
		expect(getFlagValue(invsAfterFallback[3]!.args, "--resume")).toBe(claudeSid2);
		expect(getFlagValue(invsAfterFallback[4]!.args, "--resume")).toBeUndefined();
		const lastMsg = session.messages.at(-1) as AssistantMessage;
		expect(lastMsg.stopReason).toBe("stop");
		expect(lastMsg.content.map((b) => (b.type === "text" ? b.text : "")).join("")).toContain(
			"Recovered in new session.",
		);

		session.dispose();
	});
});
