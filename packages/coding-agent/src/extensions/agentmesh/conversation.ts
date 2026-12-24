// Conversation view inside the panel: live agent or chat log, manual scrolling, draft chat start, and `agent say`.

import { Input, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { clip, pad, wrap } from "./draw.ts";
import {
	agentElapsed,
	agentName,
	agentProgramLabel,
	agentRuntime,
	formatContext,
	formatDuration,
	formatTime,
	isChatAgent,
	providerLabel,
	statusLook,
} from "./format.ts";
import { INSTALL_URL } from "./list.ts";
import { type LogSnapshot, LogStream } from "./log.ts";
import type { CommandResult, Launch, StartChatOptions, StartChatResult } from "./process.ts";
import type { FeedAgent, LogEntry, StartedChat } from "./protocol.ts";

export type SayFn = (session: string, message: string) => Promise<CommandResult>;
export type StartChatFn = (options: StartChatOptions) => Promise<StartChatResult>;

export interface ChatProgramInfo {
	provider: string;
	label: string;
	model: string | null;
}

export interface DraftChatOptions {
	provider: string;
	label: string;
	model: string | null;
	cwd: string;
	initialMessage?: string;
	theme: Theme;
	launch: Launch;
	say: SayFn;
	startChat: StartChatFn;
	onChange: () => void;
	onStarted?: (chat: StartedChat) => void;
}

interface DraftTarget {
	provider: string;
	label: string;
	model: string | null;
	cwd: string;
	startChat: StartChatFn;
	onStarted?: (chat: StartedChat) => void;
}

const HEADER_WIDE = 56;
const EMPTY_LOG_SNAPSHOT: LogSnapshot = {
	state: { kind: "closed" },
	entries: [],
	ended: null,
	version: 0,
	resetVersion: 0,
};

export class AgentConversation {
	private _sessionId: string | null;
	private readonly theme: Theme;
	private readonly launch: Launch;
	private readonly say: SayFn;
	private readonly onChange: () => void;
	private readonly input: Input;
	private readonly draft: DraftTarget | null;

	private chatProgram: ChatProgramInfo | null;
	private stream: LogStream | null = null;
	private unsubscribe: (() => void) | null = null;

	private scrollTop = 0;
	private following = true;
	private lastBodyHeight = 10;
	private sending = false;
	private sendError: string | null = null;
	private disposed = false;

	private cachedVersion = -1;
	private cachedResetVersion = -1;
	private cachedEntryCount = 0;
	private cachedWidth = -1;
	private cachedEnded: string | null | undefined = undefined;
	private cachedEntryLines: string[] = [];
	private cachedLines: string[] = [];

	constructor(
		sessionId: string | null,
		theme: Theme,
		launch: Launch,
		say: SayFn,
		onChange: () => void,
		chatProgram: ChatProgramInfo | null = null,
		draft: DraftTarget | null = null,
		initialMessage?: string,
	) {
		this._sessionId = sessionId;
		this.theme = theme;
		this.launch = launch;
		this.say = say;
		this.onChange = onChange;
		this.chatProgram = chatProgram;
		this.draft = draft;
		const targetName = chatProgram ? chatProgram.label : "agent";
		this.input = new Input({
			prompt: `${theme.fg("accent", ">")} `,
			placeholder: `Message ${targetName} (Enter to send)`,
			placeholderStyle: (text) => theme.fg("dim", text),
		});
		if (initialMessage) this.input.setValue(initialMessage);
		if (sessionId !== null) this.attachStream(sessionId);
	}

	/** Creates a conversation view for starting a new direct `/chat` before its session exists. */
	static forChat(options: DraftChatOptions): AgentConversation {
		const program: ChatProgramInfo = {
			provider: options.provider,
			label: options.label || providerLabel(options.provider),
			model: options.model,
		};
		return new AgentConversation(
			null,
			options.theme,
			options.launch,
			options.say,
			options.onChange,
			program,
			{
				provider: options.provider,
				label: program.label,
				model: options.model,
				cwd: options.cwd,
				startChat: options.startChat,
				onStarted: options.onStarted,
			},
			options.initialMessage,
		);
	}

	get sessionId(): string | null {
		return this._sessionId;
	}

	isChat(): boolean {
		return this.chatProgram !== null;
	}

	isDraft(): boolean {
		return this._sessionId === null;
	}

	chatLabel(agent?: FeedAgent): string | null {
		if (this.chatProgram) return this.chatProgram.label;
		if (agent && isChatAgent(agent)) return agentProgramLabel(agent) || null;
		return null;
	}

	snapshot(): LogSnapshot {
		return this.stream ? this.stream.snapshot() : EMPTY_LOG_SNAPSHOT;
	}

	isFollowing(): boolean {
		return this.following;
	}

	isSending(): boolean {
		return this.sending;
	}

	getSendError(): string | null {
		return this.sendError;
	}

	getInputValue(): string {
		return this.input.getValue();
	}

	setFocused(focused: boolean): void {
		this.input.focused = focused;
	}

	invalidate(): void {
		this.cachedWidth = -1;
		this.input.invalidate();
	}

	dispose(): void {
		this.disposed = true;
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.stream?.stop();
		this.stream = null;
	}

	/** Scrolls the transcript by `delta` lines. Scrolling up detaches live follow; reaching the bottom re-attaches it. */
	scroll(delta: number): void {
		const maxScroll = Math.max(0, this.cachedLines.length - this.lastBodyHeight);
		if (delta < 0) {
			const base = this.following ? maxScroll : this.scrollTop;
			this.scrollTop = Math.max(0, base + delta);
			if (this.scrollTop < maxScroll) this.following = false;
		} else if (delta > 0) {
			if (this.following) return;
			this.scrollTop = Math.min(maxScroll, this.scrollTop + delta);
			if (this.scrollTop >= maxScroll) this.following = true;
		}
	}

	scrollPage(direction: -1 | 1): void {
		this.scroll(direction * Math.max(1, this.lastBodyHeight - 2));
	}

	scrollToTop(): void {
		const maxScroll = Math.max(0, this.cachedLines.length - this.lastBodyHeight);
		this.scrollTop = 0;
		if (maxScroll > 0) this.following = false;
	}

	scrollToBottom(): void {
		this.following = true;
		this.scrollTop = Math.max(0, this.cachedLines.length - this.lastBodyHeight);
	}

	/** Passes text-editing input to the input line. Typing clears any prior send error. */
	handleTextInput(data: string): void {
		if (this.sending) return;
		const before = this.input.getValue();
		this.input.handleInput(data);
		if (this.input.getValue() !== before) this.sendError = null;
	}

	/** Starts a draft chat via `chat start` or sends a message via `agent say`. Keeps typed text on failure. */
	async submit(): Promise<void> {
		if (this.sending) return;
		const text = this.input.getValue().trim();
		if (!text) return;

		if (this._sessionId === null) {
			await this.submitStart(text);
			return;
		}

		this.sending = true;
		this.sendError = null;
		this.onChange();

		const result = await this.say(this._sessionId, text);
		if (this.disposed) return;
		this.sending = false;
		if (result.kind === "ok") {
			this.input.setValue("");
			this.sendError = null;
			this.following = true;
			if (this.stream && (this.stream.snapshot().ended !== null || this.stream.snapshot().state.kind === "closed")) {
				this.stream.start();
			}
		} else {
			// Keep the user's text untouched so they can retry or edit it.
			this.sendError = result.message;
		}
		this.onChange();
	}

	/** Renders the compact agent or chat metadata header (1-2 lines depending on width). */
	renderHeader(agent: FeedAgent | undefined, width: number, now: number): string[] {
		const theme = this.theme;
		const program = this.chatLabel(agent);

		if (this._sessionId === null && this.chatProgram) {
			const statusMark = this.sending ? theme.fg("accent", "\u25cf starting") : theme.fg("muted", "\u25cb new");
			const model = this.chatProgram.model ?? "default";
			const line1 = pad(
				` ${statusMark}  ${theme.bold(clip(this.chatProgram.label, Math.max(8, width - 16)))} `,
				width,
			);
			const line2 = pad(
				`   ${theme.fg("dim", clip(`${this.chatProgram.label} \u00b7 ${model}`, width - 4))} `,
				width,
			);
			return [line1, line2];
		}

		if (!agent) {
			if (this.chatProgram) {
				const status = theme.fg("accent", "\u25cf running");
				const model = this.chatProgram.model;
				const sub = model ? `${this.chatProgram.label} \u00b7 ${model}` : this.chatProgram.label;
				return [
					pad(` ${status}  ${theme.bold(clip(this.chatProgram.label, Math.max(8, width - 16)))} `, width),
					pad(`   ${theme.fg("dim", clip(sub, width - 4))} `, width),
				];
			}
			return [pad(` ${theme.bold(clip(this._sessionId ?? "", width - 2))} `, width)];
		}

		const look = statusLook(agent.status);
		const state = theme.fg(look.color, `${look.mark} ${look.word}`);
		const stateW = visibleWidth(state);
		const elapsedSec = agentElapsed(agent, now);
		const elapsed = elapsedSec === null ? "" : formatDuration(elapsedSec);
		const context = formatContext(agent);
		const model = agent.model ?? this.chatProgram?.model ?? null;
		const runtime = program ? [program, model].filter(Boolean).join(" \u00b7 ") : agentRuntime(agent);
		const metrics = [elapsed, context].filter(Boolean).join(" \u00b7 ");

		if (width >= HEADER_WIDE) {
			const rightW = metrics ? visibleWidth(metrics) + 2 : 0;
			const titleW = Math.max(8, width - 2 - stateW - 2 - rightW - 1);
			const title = pad(theme.bold(clip(agentName(agent), titleW)), titleW);
			const line1 = metrics ? ` ${state}  ${title}  ${theme.fg("muted", metrics)} ` : ` ${state}  ${title} `;
			const line2 = runtime ? `   ${theme.fg("dim", clip(runtime, width - 4))} ` : "";
			return line2 ? [pad(line1, width), pad(line2, width)] : [pad(line1, width)];
		}
		const titleW = Math.max(6, width - 2 - stateW - 1 - 1);
		const line1 = pad(` ${state} ${theme.bold(clip(agentName(agent), titleW))} `, width);
		// Put runtime first on narrow terminals so the answering program is never clipped away.
		const meta = [runtime, metrics].filter(Boolean).join(" \u00b7 ");
		return meta ? [line1, pad(` ${theme.fg("dim", clip(meta, width - 2))} `, width)] : [line1];
	}

	/** Renders exactly `height` lines of the scrollable transcript. */
	renderTranscript(width: number, height: number, now: number): string[] {
		this.lastBodyHeight = Math.max(1, height);
		if (this._sessionId === null) {
			return this.fill(this.draftLines(width), height, width);
		}
		const snap = this.snapshot();
		if (snap.entries.length === 0) {
			return this.fill(this.emptyLines(snap, width, now), height, width);
		}
		const lines = this.transcriptLines(snap, width);
		const maxScroll = Math.max(0, lines.length - height);
		if (this.following) {
			this.scrollTop = maxScroll;
		} else {
			this.scrollTop = Math.max(0, Math.min(this.scrollTop, maxScroll));
		}
		return this.fill(lines.slice(this.scrollTop, this.scrollTop + height), height, width);
	}

	/** Renders the input line (plus one error/sending status line above it when relevant). */
	renderInputLines(width: number): string[] {
		const theme = this.theme;
		const lines: string[] = [];
		const draftMode = this._sessionId === null;
		if (this.sendError !== null) {
			const prefix = draftMode ? "Start failed: " : "Send failed: ";
			lines.push(pad(` ${theme.fg("error", clip(`${prefix}${this.sendError}`, width - 2))}`, width));
		} else if (this.sending) {
			lines.push(pad(` ${theme.fg("muted", draftMode ? "Starting chat..." : "Sending...")}`, width));
		}
		const innerWidth = Math.max(4, width - 2);
		const inputLine = this.input.render(innerWidth)[0] ?? "";
		lines.push(` ${pad(inputLine, innerWidth)} `);
		return lines;
	}

	/** Short note for the divider above the input (scroll state or reconnect status). */
	dividerNote(now: number): string {
		if (this._sessionId === null) return "";
		const snap = this.snapshot();
		const parts: string[] = [];
		if (!this.following) parts.push("scroll paused");
		if (snap.state.kind === "stopped") {
			const wait = Math.max(1, Math.ceil((snap.state.retryAt - now * 1000) / 1000));
			parts.push(`reconnecting in ${wait}s`);
		}
		return parts.join(" \u00b7 ");
	}

	private attachStream(sessionId: string): void {
		this.unsubscribe?.();
		this.stream?.stop();
		this.stream = new LogStream(this.launch, sessionId);
		this.unsubscribe = this.stream.subscribe(() => this.onChange());
		this.stream.start();
	}

	private async submitStart(text: string): Promise<void> {
		if (!this.draft) return;
		this.sending = true;
		this.sendError = null;
		this.onChange();

		const result = await this.draft.startChat({
			provider: this.draft.provider,
			model: this.draft.model,
			cwd: this.draft.cwd,
			prompt: text,
		});
		if (this.disposed) return;
		this.sending = false;
		switch (result.kind) {
			case "ok": {
				this._sessionId = result.chat.session;
				this.chatProgram = {
					provider: result.chat.provider,
					label: this.draft.label || providerLabel(result.chat.provider),
					model: result.chat.model ?? this.draft.model,
				};
				this.input.setValue("");
				this.sendError = null;
				this.following = true;
				this.attachStream(result.chat.session);
				this.draft.onStarted?.(result.chat);
				break;
			}
			case "missing":
				this.sendError = `AgentMesh is not installed. Install from ${INSTALL_URL}`;
				break;
			case "old":
				this.sendError = `This AgentMesh is too old: it has no chat command. Update from ${INSTALL_URL}`;
				break;
			case "failed":
				this.sendError = result.message;
				break;
		}
		this.onChange();
	}

	private draftLines(width: number): string[] {
		const theme = this.theme;
		const label = this.chatProgram?.label ?? "agent";
		const say = (text: string) => wrap(text, Math.max(10, width - 4)).map((line) => `  ${line}`);
		if (this.sending) {
			return ["", ...say(theme.fg("muted", `Starting conversation with ${label}...`))];
		}
		const modelNote = this.chatProgram?.model ? ` (${this.chatProgram.model})` : "";
		return [
			"",
			...say(theme.fg("text", `Direct chat with ${label}${modelNote}.`)),
			"",
			...say(theme.fg("muted", "Type your first message below and press Enter.")),
		];
	}

	private transcriptLines(snap: LogSnapshot, width: number): string[] {
		if (this.cachedVersion === snap.version && this.cachedWidth === width && this.cachedEnded === snap.ended) {
			return this.cachedLines;
		}
		const canAppend =
			this.cachedWidth === width &&
			this.cachedResetVersion === snap.resetVersion &&
			this.cachedEntryCount <= snap.entries.length;
		if (!canAppend) {
			this.cachedEntryLines = [];
			this.cachedEntryCount = 0;
		}
		for (let i = this.cachedEntryCount; i < snap.entries.length; i++) {
			if (i > 0) this.cachedEntryLines.push("");
			this.cachedEntryLines.push(...this.formatEntry(snap.entries[i]!, width));
		}
		this.cachedEntryCount = snap.entries.length;
		this.cachedResetVersion = snap.resetVersion;
		this.cachedVersion = snap.version;
		this.cachedWidth = width;
		this.cachedEnded = snap.ended;
		this.cachedLines =
			snap.ended === null
				? this.cachedEntryLines
				: [
						...this.cachedEntryLines,
						"",
						pad(` ${this.theme.fg("dim", `Conversation ended (${snap.ended})`)}`, width),
					];
		return this.cachedLines;
	}

	private formatEntry(entry: LogEntry, width: number): string[] {
		const theme = this.theme;
		const time = formatTime(entry.at);
		const timeSuffix = time ? `  ${theme.fg("dim", time)}` : "";
		const bodyW = Math.max(8, width - 4);
		switch (entry.kind) {
			case "user": {
				const header = ` ${theme.fg("accent", theme.bold("You"))}${timeSuffix}`;
				const body = wrap(entry.text, bodyW).map((line) => `   ${theme.fg("userMessageText", line)}`);
				return [header, ...body];
			}
			case "assistant": {
				const speaker = this.chatProgram?.label ?? "Agent";
				const header = ` ${theme.fg("text", theme.bold(speaker))}${timeSuffix}`;
				const body = wrap(entry.text, bodyW).map((line) => `   ${theme.fg("text", line)}`);
				return [header, ...body];
			}
			case "tool": {
				const name = entry.tool ?? "tool";
				if (entry.ok === null) {
					const first = ` ${theme.fg("accent", ">")} ${theme.bold(name)}${timeSuffix}`;
					const body = entry.text ? wrap(entry.text, bodyW).map((line) => `   ${theme.fg("muted", line)}`) : [];
					return [first, ...body];
				}
				const status = entry.ok
					? theme.fg("success", `\u2713 ${name} ok`)
					: theme.fg("error", `\u2715 ${name} failed`);
				const first = ` ${status}${timeSuffix}`;
				const color = entry.ok ? "toolOutput" : "error";
				const body = entry.text ? wrap(entry.text, bodyW).map((line) => `   ${theme.fg(color, line)}`) : [];
				return [first, ...body];
			}
			case "notice": {
				const body = wrap(entry.text, Math.max(8, width - 4));
				return body.map((line, i) => ` ${i === 0 ? theme.fg("dim", "\u00b7") : " "} ${theme.fg("muted", line)}`);
			}
			case "error": {
				const body = wrap(entry.text, Math.max(8, width - 4));
				return body.map((line, i) => ` ${i === 0 ? theme.fg("error", "\u2715") : " "} ${theme.fg("error", line)}`);
			}
		}
	}

	private emptyLines(snap: LogSnapshot, width: number, now: number): string[] {
		const theme = this.theme;
		const say = (text: string) => wrap(text, Math.max(10, width - 4)).map((line) => `  ${line}`);
		if (snap.ended !== null) {
			return ["", ...say(theme.fg("muted", `No messages (${snap.ended}).`))];
		}
		switch (snap.state.kind) {
			case "missing":
				return [
					"",
					...say(theme.fg("warning", "AgentMesh is not installed.")),
					"",
					...say(theme.fg("muted", `Install from ${INSTALL_URL}`)),
				];
			case "old":
				return [
					"",
					...say(theme.fg("warning", "This AgentMesh is too old: it has no agent log command.")),
					"",
					...say(theme.fg("muted", `Update from ${INSTALL_URL}`)),
				];
			case "stopped": {
				const wait = Math.max(1, Math.ceil((snap.state.retryAt - now * 1000) / 1000));
				return [
					"",
					...say(theme.fg("warning", `Log stream stopped (${snap.state.reason}).`)),
					"",
					...say(theme.fg("muted", `Reconnecting in ${wait}s...`)),
				];
			}
			case "connecting":
			case "closed":
				return ["", ...say(theme.fg("muted", "Loading conversation..."))];
			case "live":
				return ["", ...say(theme.fg("muted", "No messages yet."))];
		}
	}

	private fill(lines: string[], height: number, width: number): string[] {
		const out = lines.slice(0, height).map((line) => pad(line, width));
		while (out.length < height) out.push(" ".repeat(width));
		return out;
	}
}
