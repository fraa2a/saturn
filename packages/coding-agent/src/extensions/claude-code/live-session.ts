// One running `claude` process: it takes prompts while it works, and its turns reach Saturn one step at a time.

import { randomUUID } from "node:crypto";
import type {
	EffortLevel,
	Options,
	Query,
	query,
	SDKAssistantMessage,
	SDKMessage,
	SDKPartialAssistantMessage,
	SDKResultMessage,
	SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAgents } from "./agents.ts";
import { createClaudeProcessSpawner } from "./process.ts";
import {
	extractRateLimitResetMs,
	formatClaudeError,
	isClaudeAccountSignedIn,
	isSessionNotFoundError,
	NOT_SIGNED_IN_ERROR,
	type PermissionDenial,
} from "./protocol.ts";
import type { ClaudeSdkProbeResult } from "./sdk-runner.ts";
import type { StepWriter } from "./step-writer.ts";
import { ClaudeToolCalls } from "./tool-calls.ts";

/** Where a step of a turn stops. */
export type StepOutcome =
	/** At tool calls: Claude runs them and goes on. */
	| { kind: "tools" }
	| { kind: "done"; denials: PermissionDenial[] }
	/** A hook refused the prompt: Claude never saw it. */
	| { kind: "blocked"; reason: string }
	| { kind: "aborted" }
	/** The session to resume does not exist any more. */
	| { kind: "not_found" }
	| { kind: "failed"; message: string };

export interface LiveSessionHost {
	/** What Claude Code or a hook says outside the conversation. */
	onNotice: (text: string) => void;
	/** Claude starts a turn by itself, as after a background task, and the host has to follow it. */
	onSelfTurn: (reason: string) => void;
	onAgents: ConstructorParameters<typeof ClaudeAgents>[0];
	onProbeResult: (result: ClaudeSdkProbeResult) => void;
}

export interface LiveSessionParams {
	claudeSessionId: string;
	modelId: string;
	effort: EffortLevel | undefined;
	options: Options;
	queryFn: typeof query;
	/** Whether to spawn `claude` here, with cleanup of its whole process tree. Tests replace the SDK instead. */
	spawns: boolean;
	host: LiveSessionHost;
	/** Whether the process may outlive a turn, for what Claude left running in the background. */
	canStay: boolean;
	observe?: (message: SDKMessage) => Promise<void> | void;
}

/** What the current step reads. Everything else is handled as it comes, also between two steps. */
type StepInput =
	| SDKPartialAssistantMessage
	| SDKAssistantMessage
	| SDKResultMessage
	| { type: "tool_results" }
	| { type: "blocked"; reason: string }
	| { type: "ended"; error: string };

interface CurrentStep {
	writer: StepWriter;
	finish: (outcome: StepOutcome) => void;
}

const INTERRUPT_GRACE_MS = 1_500;
const EXIT_GRACE_MS = 1_200;
/** Claude answers the end of a background task within seconds. After this long, nothing else will come. */
const IDLE_CLOSE_MS = 30_000;
const STDERR_LIMIT = 8_192;

export class ClaudeLiveSession {
	readonly toolCalls = new ClaudeToolCalls();
	sessionId: string;
	/** The last message of Claude, where the session can be resumed. */
	lastMessageUuid: string | undefined;
	/** Whether Claude is at work on a turn, which the next step goes on with. */
	isTurnOpen = false;
	isClosed = false;
	private readonly params: LiveSessionParams;
	private readonly agents: ClaudeAgents;
	private readonly query: Query;
	private readonly spawner: ReturnType<typeof createClaudeProcessSpawner> | undefined;
	private readonly abort = new AbortController();
	private readonly prompts: SDKUserMessage[] = [];
	private wakeInput: (() => void) | undefined;
	/** Prompts Claude Code has received and not begun to read. */
	private readonly unread = new Set<string>();
	private step: CurrentStep | undefined;
	private waiting: StepInput[] = [];
	private blockedReason: string | undefined;
	private turnHasContent = false;
	private isInterrupted = false;
	private closing: Promise<void> | undefined;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private stderrText = "";
	private messageError: string | undefined;
	private resetsAtMs: number | undefined;

	constructor(params: LiveSessionParams) {
		this.params = params;
		this.sessionId = params.claudeSessionId;
		this.agents = new ClaudeAgents(params.host.onAgents);
		const onStderr = (chunk: string) => {
			if (this.stderrText.length < STDERR_LIMIT) this.stderrText += chunk;
		};
		this.spawner = params.spawns ? createClaudeProcessSpawner(onStderr) : undefined;
		this.query = params.queryFn({
			prompt: this.readPrompts(),
			options: {
				...params.options,
				abortController: this.abort,
				...(this.spawner ? { spawnClaudeCodeProcess: this.spawner.spawn } : { stderr: onStderr }),
			},
		});
		void this.run();
	}

	/** Sends a prompt. While Claude works, it reads it after the running tools. */
	send(message: SDKUserMessage): void {
		clearTimeout(this.idleTimer);
		this.isTurnOpen = true;
		this.prompts.push({ ...message, uuid: randomUUID(), priority: "next" });
		this.wakeInput?.();
	}

	/** Applies a model or effort chosen after the process started. */
	async configure(modelId: string, effort: EffortLevel | undefined): Promise<void> {
		if (modelId !== this.params.modelId) {
			this.params.modelId = modelId;
			await this.query.setModel(modelId);
		}
		if (effort !== this.params.effort) {
			this.params.effort = effort;
			await this.query.applyFlagSettings({ effortLevel: effort ?? null });
		}
	}

	/** Writes the next step of the open turn. */
	async runStep(writer: StepWriter, signal: AbortSignal | undefined): Promise<StepOutcome> {
		if (!this.isTurnOpen) return { kind: "aborted" };
		const onAbort = () => this.interrupt();
		signal?.addEventListener("abort", onAbort, { once: true });
		const outcome = await new Promise<StepOutcome>((finish) => {
			this.step = { writer, finish };
			if (signal?.aborted) this.interrupt();
			for (const input of this.waiting.splice(0)) this.feed(input);
		});
		signal?.removeEventListener("abort", onAbort);
		if (outcome.kind === "tools") return outcome;
		// The process ends before the turn does, so its session is on disk when the next one resumes it.
		if (outcome.kind !== "done" || !this.params.canStay || !this.agents.hasBackgroundWork) await this.close();
		return outcome;
	}

	/** Ends the turn at the user's request. */
	interrupt(): void {
		if (this.isInterrupted) return;
		this.isInterrupted = true;
		void this.query.interrupt().catch(() => {});
		setTimeout(() => this.finishStep({ kind: "aborted" }), INTERRUPT_GRACE_MS).unref();
	}

	/** Ends the process and everything Claude runs in it. */
	close(): Promise<void> {
		this.closing ??= this.shutDown();
		return this.closing;
	}

	private async shutDown(): Promise<void> {
		this.isClosed = true;
		clearTimeout(this.idleTimer);
		this.wakeInput?.();
		this.toolCalls.close();
		this.agents.stopAll();
		this.query.close();
		if (!this.abort.signal.aborted) this.abort.abort();
		this.finishStep({ kind: "aborted" });
		await this.spawner?.waitForExit(EXIT_GRACE_MS);
	}

	private async *readPrompts(): AsyncGenerator<SDKUserMessage> {
		// The SDK may read the first prompt before the constructor has the query.
		await Promise.resolve();
		// A signed-out user gets an error at once, without a prompt being sent.
		if (!(await this.checkSignIn())) return;
		while (!this.isClosed) {
			const prompt = this.prompts.shift();
			if (prompt) {
				yield prompt;
			} else {
				await new Promise<void>((resolve) => {
					this.wakeInput = resolve;
				});
			}
		}
	}

	private async checkSignIn(): Promise<boolean> {
		try {
			const [account, models] = await Promise.all([this.query.accountInfo(), this.query.supportedModels()]);
			const isSignedIn = isClaudeAccountSignedIn(account);
			this.params.host.onProbeResult({ kind: isSignedIn ? "signed_in" : "signed_out", models: models ?? [] });
			if (!isSignedIn) this.feed({ type: "ended", error: NOT_SIGNED_IN_ERROR });
			return isSignedIn;
		} catch {
			// The reason of a failed start arrives as a result, an error of the message loop, or on stderr.
			return true;
		}
	}

	private async run(): Promise<void> {
		let error = "";
		try {
			for await (const message of this.query) {
				await this.params.observe?.(message);
				this.receive(message);
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
		this.toolCalls.close();
		if (this.isTurnOpen) this.feed({ type: "ended", error });
		else await this.close();
	}

	private receive(message: SDKMessage): void {
		// Newer than the types of the SDK.
		if ((message.type as string) === "command_lifecycle") {
			this.handleLifecycle(message as unknown as { command_uuid: string; state: string });
			return;
		}
		switch (message.type) {
			case "system":
				if (message.subtype === "init") this.sessionId = message.session_id;
				else if (message.subtype === "informational") this.handleNotice(message);
				else this.agents.handleSystem(message);
				if (message.subtype === "background_tasks_changed") this.watchIdle();
				return;
			case "rate_limit_event":
				this.resetsAtMs = extractRateLimitResetMs(message.rate_limit_info) ?? this.resetsAtMs;
				return;
			case "stream_event":
				if (message.parent_tool_use_id !== null) return;
				if (message.event.type === "content_block_start" && message.event.content_block.type === "tool_use") {
					this.toolCalls.add(message.event.content_block.id);
				}
				this.feedTurn(message);
				return;
			case "assistant":
				if (message.parent_tool_use_id !== null) {
					this.agents.handleNested(message);
					return;
				}
				for (const block of message.message.content) if (block.type === "tool_use") this.toolCalls.add(block.id);
				this.lastMessageUuid = message.uuid;
				this.messageError = message.error;
				this.feedTurn(message);
				return;
			case "user":
				if (message.parent_tool_use_id !== null || typeof message.message.content === "string") return;
				if (!message.message.content.some((block) => block.type === "tool_result")) return;
				this.toolCalls.handleResults(message);
				this.feed({ type: "tool_results" });
				return;
			case "result":
				this.sessionId = message.session_id;
				// Claude Code also ends turns that had nothing to say, as after a stopped task.
				if (this.isTurnOpen) this.feed(message);
				return;
		}
	}

	private handleLifecycle({ command_uuid, state }: { command_uuid: string; state: string }): void {
		if (state === "queued") this.unread.add(command_uuid);
		else this.unread.delete(command_uuid);
	}

	private handleNotice(message: Extract<SDKMessage, { subtype: "informational" }>): void {
		// Not in the types of the SDK yet.
		const { prompt_submit_outcome: outcome } = message as {
			prompt_submit_outcome?: { kind: string; reason?: string };
		};
		if (outcome?.kind.endsWith("_by_hook")) {
			this.feed({ type: "blocked", reason: outcome.reason || message.content });
		} else if (message.level === "warning" || message.level === "suggestion") {
			this.params.host.onNotice(message.content);
		}
	}

	/** Passes on what Claude writes. Without an open turn, Claude has begun one by itself. */
	private feedTurn(input: SDKPartialAssistantMessage | SDKAssistantMessage): void {
		if (!this.isTurnOpen) {
			this.isTurnOpen = true;
			clearTimeout(this.idleTimer);
			this.params.host.onSelfTurn(this.agents.lastEnd ?? "Claude Code went on by itself.");
		}
		this.feed(input);
	}

	private feed(input: StepInput): void {
		if (!this.step) {
			this.waiting.push(input);
			return;
		}
		const { writer } = this.step;
		switch (input.type) {
			case "stream_event":
				writer.writeEvent(input);
				if (input.event.type === "message_stop" && writer.hasToolCalls) this.finishStep({ kind: "tools" });
				break;
			case "assistant":
				writer.writeMessage(input.message);
				break;
			case "tool_results":
				// A tool may finish while Claude still writes the calls after it.
				if (writer.hasToolCalls && !writer.isStreaming) this.finishStep({ kind: "tools" });
				break;
			case "blocked":
				this.blockedReason = input.reason;
				break;
			case "result":
				if (writer.hasToolCalls && !this.isInterrupted) {
					this.finishStep({ kind: "tools" });
					this.waiting.push(input);
				} else {
					this.handleResult(writer, input);
				}
				break;
			case "ended":
				if (this.isInterrupted) this.finishStep({ kind: "aborted" });
				else this.fail([this.messageError, input.error].filter(Boolean).join("\n"));
				break;
		}
		this.turnHasContent ||= writer.output.content.length > 0;
	}

	private handleResult(writer: StepWriter, result: SDKResultMessage): void {
		if (this.isInterrupted) {
			this.finishStep({ kind: "aborted" });
			return;
		}
		if (result.is_error) {
			const error = result.subtype === "success" ? result.result : result.errors.join("\n");
			this.fail(error || this.messageError || this.stderrText || result.subtype);
			return;
		}
		const reason = this.blockedReason;
		this.blockedReason = undefined;
		if (reason !== undefined) {
			if (!this.turnHasContent) {
				this.finishStep({ kind: "blocked", reason });
				return;
			}
			this.params.host.onNotice(reason);
		}
		// A prompt sent while Claude wrote its last words gets its answer in the same message.
		if (this.unread.size > 0) return;
		if (!this.turnHasContent && result.subtype === "success" && result.result) writer.writeText(result.result);
		writer.addMissingUsage(result.usage);
		this.finishStep({
			kind: "done",
			denials: result.permission_denials.map((denial) => ({
				toolName: denial.tool_name,
				toolUseId: denial.tool_use_id,
				input: denial.tool_input,
			})),
		});
	}

	private fail(rawMessage: string): void {
		if (!this.turnHasContent && isSessionNotFoundError(`${rawMessage}\n${this.stderrText}`)) {
			this.finishStep({ kind: "not_found" });
			return;
		}
		this.finishStep({
			kind: "failed",
			message: formatClaudeError({
				rawMessage,
				stderr: this.stderrText,
				modelId: this.params.modelId,
				resetsAtMs: this.resetsAtMs,
			}),
		});
	}

	private finishStep(outcome: StepOutcome): void {
		if (outcome.kind !== "tools") {
			this.isTurnOpen = false;
			this.turnHasContent = false;
		}
		const step = this.step;
		this.step = undefined;
		step?.finish(outcome);
	}

	/** Closes a process that stayed for background work once that is over and Claude has nothing to say about it. */
	private watchIdle(): void {
		clearTimeout(this.idleTimer);
		if (this.isTurnOpen || this.agents.hasBackgroundWork) return;
		this.idleTimer = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
		this.idleTimer.unref();
	}
}
