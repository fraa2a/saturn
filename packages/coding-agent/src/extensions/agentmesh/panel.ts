// The overlay panel for `/agents` and `/chat`: switches between list, chat picker, and conversation views.

import type {
	Component,
	Focusable,
	KeybindingsManager,
	OverlayOptions,
	TUI,
	TuiMouseEvent,
	TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { formatKeyText } from "../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { ChatPicker, type ChatSelection, type ListProvidersFn } from "./chat-picker.ts";
import { AgentConversation, type ChatProgramInfo, type SayFn, type StartChatFn } from "./conversation.ts";
import { boxBottom, boxDivider, boxRow, boxTop, clip, type Hint, hintLine, pad } from "./draw.ts";
import type { Feed } from "./feed.ts";
import { agentName, agentProgramLabel, countWorking, isActiveAgent, isChatAgent, providerLabel } from "./format.ts";
import { AgentList } from "./list.ts";
import type { CommandResult, Launch } from "./process.ts";
import type { FeedAgent } from "./protocol.ts";

export type InterruptFn = (session: string) => Promise<CommandResult>;

export type PanelInitialMode =
	| { kind: "list"; preferOpenRun?: boolean }
	| { kind: "chat-pick"; preferredProvider?: string; draftMessage?: string }
	| {
			kind: "chat-compose";
			provider: string;
			label?: string;
			model: string | null;
			initialMessage?: string;
			autoSend?: boolean;
	  };

export interface AgentsPanelOptions {
	tui: TUI;
	theme: Theme;
	keybindings: KeybindingsManager;
	feed: Feed;
	launch: Launch;
	say: SayFn;
	interrupt: InterruptFn;
	listProviders?: ListProvidersFn;
	startChat?: StartChatFn;
	cwd?: string;
	initialMode?: PanelInitialMode;
	done: () => void;
	now?: () => number;
}

type ConfirmState = { kind: "none" } | { kind: "ask"; agentId: string; name: string } | { kind: "busy"; name: string };

interface Notice {
	text: string;
	kind: "info" | "error";
}

const TICK_MS = 1000;

/** Responsive overlay sizing for 40x24, 80x24, 120x36 and larger terminals. */
export function panelOverlayOptions(cols: number, rows: number): OverlayOptions {
	if (cols <= 50) return { anchor: "center", width: Math.max(20, cols), maxHeight: Math.max(10, rows), margin: 0 };
	if (cols <= 90) {
		return { anchor: "center", width: Math.max(30, cols - 2), maxHeight: Math.max(12, rows - 2), margin: 1 };
	}
	return { anchor: "center", width: Math.min(112, cols - 6), maxHeight: Math.max(14, rows - 4), margin: 1 };
}

function resolvePanelHeight(cols: number, rows: number): number {
	const opt = panelOverlayOptions(cols, rows);
	return typeof opt.maxHeight === "number" ? opt.maxHeight : Math.max(10, rows - 2);
}

export class AgentsPanel implements Component, Focusable {
	readonly capturesViewportInput = true;
	private _focused = false;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly keybindings: KeybindingsManager;
	private readonly feed: Feed;
	private readonly launch: Launch;
	private readonly say: SayFn;
	private readonly interrupt: InterruptFn;
	private readonly listProviders: ListProvidersFn | undefined;
	private readonly startChat: StartChatFn | undefined;
	private readonly cwd: string;
	private readonly closeOnConversationEscape: boolean;
	private readonly done: () => void;
	private readonly now: () => number;
	private readonly list: AgentList;
	private readonly unsubscribeFeed: () => void;
	private readonly ticker: ReturnType<typeof setInterval>;

	private picker: ChatPicker | null = null;
	private pickerDraftMessage: string | undefined;
	private conversation: AgentConversation | null = null;
	private confirm: ConfirmState = { kind: "none" };
	private notice: Notice | null = null;
	private disposed = false;

	constructor(options: AgentsPanelOptions) {
		this.tui = options.tui;
		this.theme = options.theme;
		this.keybindings = options.keybindings;
		this.feed = options.feed;
		this.launch = options.launch;
		this.say = options.say;
		this.interrupt = options.interrupt;
		this.listProviders = options.listProviders;
		this.startChat = options.startChat;
		this.cwd = options.cwd ?? process.cwd();
		const mode = options.initialMode ?? { kind: "list" };
		this.closeOnConversationEscape = mode.kind !== "list";
		this.done = options.done;
		this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
		this.list = new AgentList(this.theme, mode.kind === "list" && mode.preferOpenRun === true);
		this.unsubscribeFeed = this.feed.subscribe(() => this.refresh());
		this.ticker = setInterval(() => this.refresh(), TICK_MS);
		this.ticker.unref();

		if (mode.kind === "chat-pick") {
			this.pickerDraftMessage = mode.draftMessage;
			this.openPicker(mode.preferredProvider);
		} else if (mode.kind === "chat-compose") {
			this.openChatCompose(
				{
					provider: mode.provider,
					label: mode.label ?? providerLabel(mode.provider),
					model: mode.model,
				},
				mode.initialMessage,
				mode.autoSend === true,
			);
		}
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.syncFocus();
	}

	invalidate(): void {
		this.conversation?.invalidate();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		clearInterval(this.ticker);
		this.unsubscribeFeed();
		this.picker?.dispose();
		this.picker = null;
		this.conversation?.dispose();
		this.conversation = null;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "wheel") return undefined;
		const delta = event.wheelDelta ?? 0;
		if (delta === 0) return undefined;
		if (this.conversation) {
			this.conversation.scroll(delta);
		} else if (this.picker) {
			this.picker.handleWheel(delta);
		} else {
			this.list.move(this.feed.snapshot(), delta < 0 ? -1 : 1);
		}
		this.refresh();
		return { handled: true };
	}

	handleInput(data: string): void {
		const kb = this.keybindings;
		if (this.confirm.kind === "busy") return;
		if (this.confirm.kind === "ask") {
			if (kb.matches(data, "tui.select.confirm")) {
				void this.runInterrupt(this.confirm.agentId, this.confirm.name);
			} else if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "app.interrupt")) {
				this.confirm = { kind: "none" };
				this.syncFocus();
				this.refresh();
			}
			return;
		}

		// Any fresh key clears an old transient notice.
		this.notice = null;

		if (this.conversation) {
			this.handleConversationInput(data);
		} else if (this.picker) {
			this.picker.handleInput(data);
		} else {
			this.handleListInput(data);
		}
	}

	render(width: number): string[] {
		const height = resolvePanelHeight(this.tui.terminal.columns, this.tui.terminal.rows);
		const inner = Math.max(10, width - 2);
		const now = this.now();
		if (this.conversation) {
			return this.renderConversation(width, inner, height, now);
		}
		if (this.picker) {
			return this.renderPicker(width, inner, height);
		}
		return this.renderList(width, inner, height, now);
	}

	private openPicker(preferredProvider?: string): void {
		this.picker?.dispose();
		const listProviders =
			this.listProviders ?? (async () => ({ kind: "failed" as const, message: "Chat is not available" }));
		this.picker = new ChatPicker({
			theme: this.theme,
			keybindings: this.keybindings,
			listProviders,
			preferredProvider,
			onSelected: (selection) => {
				if (selection.autoPicked) {
					this.picker?.dispose();
					this.picker = null;
				}
				this.openChatCompose(selection, this.pickerDraftMessage, false);
			},
			onCancel: () => this.done(),
			onChange: () => this.refresh(),
		});
	}

	private openChatCompose(selection: ChatSelection, initialMessage: string | undefined, autoSend: boolean): void {
		this.conversation?.dispose();
		this.notice = null;
		this.confirm = { kind: "none" };
		const startChat =
			this.startChat ?? (async () => ({ kind: "failed" as const, message: "Chat start is not available" }));
		const conv = AgentConversation.forChat({
			provider: selection.provider,
			label: selection.label,
			model: selection.model,
			cwd: this.cwd,
			initialMessage,
			theme: this.theme,
			launch: this.launch,
			say: this.say,
			startChat,
			onChange: () => this.refresh(),
			onStarted: () => {
				this.picker?.dispose();
				this.picker = null;
			},
		});
		this.conversation = conv;
		this.syncFocus();
		this.refresh();
		if (autoSend && initialMessage?.trim()) {
			void conv.submit();
		}
	}

	private handleListInput(data: string): void {
		const kb = this.keybindings;
		const snapshot = this.feed.snapshot();
		if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "app.interrupt")) {
			this.done();
			return;
		}
		if (kb.matches(data, "tui.select.up")) {
			this.list.move(snapshot, -1);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.select.down")) {
			this.list.move(snapshot, 1);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.select.pageUp")) {
			this.list.move(snapshot, -5);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.select.pageDown")) {
			this.list.move(snapshot, 5);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.select.confirm")) {
			const agent = this.list.selected(snapshot);
			if (agent) this.openAgent(agent);
			return;
		}
		if (kb.matches(data, "app.agents.interrupt")) {
			const agent = this.list.selected(snapshot);
			if (agent) this.askInterrupt(agent);
		}
	}

	private handleConversationInput(data: string): void {
		const kb = this.keybindings;
		const conv = this.conversation!;
		if (kb.matches(data, "app.interrupt") || kb.matches(data, "tui.select.cancel")) {
			if (conv.isDraft() && this.picker !== null) {
				this.pickerDraftMessage = conv.getInputValue() || undefined;
				this.closeConversation();
			} else if (this.closeOnConversationEscape) {
				this.done();
			} else {
				this.closeConversation();
			}
			return;
		}
		if (kb.matches(data, "app.agents.interrupt")) {
			if (conv.sessionId === null) return;
			const agent = this.currentAgent(conv.sessionId);
			if (agent) this.askInterrupt(agent);
			else this.askInterruptById(conv.sessionId, conv.chatLabel() ?? conv.sessionId);
			return;
		}
		if (
			kb.matches(data, "tui.select.up") ||
			kb.matches(data, "tui.editor.cursorUp") ||
			kb.matches(data, "tui.altScreen.lineUp")
		) {
			conv.scroll(-1);
			this.refresh();
			return;
		}
		if (
			kb.matches(data, "tui.select.down") ||
			kb.matches(data, "tui.editor.cursorDown") ||
			kb.matches(data, "tui.altScreen.lineDown")
		) {
			conv.scroll(1);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.select.pageUp") || kb.matches(data, "tui.altScreen.pageUp")) {
			conv.scrollPage(-1);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.select.pageDown") || kb.matches(data, "tui.altScreen.pageDown")) {
			conv.scrollPage(1);
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.altScreen.top")) {
			conv.scrollToTop();
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.altScreen.bottom")) {
			conv.scrollToBottom();
			this.refresh();
			return;
		}
		if (kb.matches(data, "tui.input.submit")) {
			void conv.submit();
			return;
		}
		conv.handleTextInput(data);
		this.refresh();
	}

	private openAgent(agent: FeedAgent): void {
		this.conversation?.dispose();
		this.notice = null;
		this.confirm = { kind: "none" };
		const chatProgram: ChatProgramInfo | null = isChatAgent(agent)
			? {
					provider: agent.program ?? agent.provider ?? "chat",
					label: agentProgramLabel(agent) || "Chat",
					model: agent.model,
				}
			: null;
		this.conversation = new AgentConversation(
			agent.id,
			this.theme,
			this.launch,
			this.say,
			() => this.refresh(),
			chatProgram,
		);
		this.syncFocus();
		this.refresh();
	}

	private closeConversation(): void {
		this.conversation?.dispose();
		this.conversation = null;
		this.confirm = { kind: "none" };
		this.notice = null;
		this.syncFocus();
		this.refresh();
	}

	private askInterrupt(agent: FeedAgent): void {
		const name = agentName(agent);
		if (agent.status !== null && !isActiveAgent(agent)) {
			this.notice = { kind: "info", text: `${name} is already ${agent.status}.` };
			this.refresh();
			return;
		}
		this.askInterruptById(agent.id, name);
	}

	private askInterruptById(agentId: string, name: string): void {
		this.confirm = { kind: "ask", agentId, name };
		this.syncFocus();
		this.refresh();
	}

	private async runInterrupt(agentId: string, name: string): Promise<void> {
		this.confirm = { kind: "busy", name };
		this.syncFocus();
		this.refresh();
		const result = await this.interrupt(agentId);
		if (this.disposed) return;
		this.confirm = { kind: "none" };
		this.syncFocus();
		this.notice =
			result.kind === "ok"
				? { kind: "info", text: `Interrupt sent to ${name}.` }
				: { kind: "error", text: `Interrupt failed: ${result.message}` };
		this.refresh();
	}

	private renderPicker(width: number, inner: number, height: number): string[] {
		const picker = this.picker!;
		const top = boxTop(this.theme, this.theme.fg("accent", this.theme.bold("Chat")), picker.topNote(), width);
		const chrome = 4; // top + divider + footer + bottom
		const bodyHeight = Math.max(1, height - chrome);
		const body = picker.render(inner, bodyHeight);
		const pickerNotice = picker.footerNotice();
		const footer = pickerNotice
			? pad(` ${this.theme.fg("error", clip(pickerNotice.text, inner - 2))}`, inner)
			: hintLine(this.theme, this.keybindings, picker.footerHints(), inner);

		const lines: string[] = [top];
		for (const row of body) lines.push(boxRow(this.theme, row, width));
		lines.push(boxDivider(this.theme, width));
		lines.push(boxRow(this.theme, footer, width));
		lines.push(boxBottom(this.theme, width));
		return lines;
	}

	private renderList(width: number, inner: number, height: number, now: number): string[] {
		const snapshot = this.feed.snapshot();
		const working = countWorking(snapshot.agents);
		let topNote = "";
		if (snapshot.state.kind === "stopped") {
			const wait = Math.max(1, Math.ceil((snapshot.state.retryAt - now * 1000) / 1000));
			topNote = this.theme.fg("warning", `reconnecting ${wait}s`);
		} else if (working > 0) {
			topNote = this.theme.fg("accent", `${working} working`);
		} else if (snapshot.agents.length > 0) {
			topNote = this.theme.fg("muted", `${snapshot.agents.length} agents`);
		}

		const top = boxTop(this.theme, this.theme.fg("accent", this.theme.bold("Agents")), topNote, width);
		const banner =
			snapshot.state.kind === "stopped" && (snapshot.runs.length > 0 || snapshot.agents.length > 0)
				? this.stoppedBanner(snapshot.state.reason, snapshot.state.retryAt, inner, now)
				: null;
		const compact = inner < 54;
		const footer = this.footerLine(inner, [
			["tui.select.up", "move", "tui.select.down"],
			["tui.select.confirm", "open"],
			["app.agents.interrupt", compact ? "stop" : "interrupt"],
			[["app.interrupt", "tui.select.cancel"], "close"],
		]);

		const chrome = 2 + (banner ? 1 : 0) + 2; // top + bottom + optional banner + divider + footer
		const bodyHeight = Math.max(1, height - chrome);
		const body = this.list.render(snapshot, inner, bodyHeight, now);

		const lines: string[] = [top];
		if (banner) lines.push(boxRow(this.theme, banner, width));
		for (const row of body) lines.push(boxRow(this.theme, row, width));
		lines.push(boxDivider(this.theme, width));
		lines.push(boxRow(this.theme, footer, width));
		lines.push(boxBottom(this.theme, width));
		return lines;
	}

	private renderConversation(width: number, inner: number, height: number, now: number): string[] {
		const conv = this.conversation!;
		const agent = conv.sessionId === null ? undefined : this.currentAgent(conv.sessionId);
		const headerLines = conv.renderHeader(agent, inner, now);
		const inputLines = conv.renderInputLines(inner);
		const compact = inner < 54;
		const backLabel =
			conv.isDraft() && this.picker !== null ? "back" : this.closeOnConversationEscape ? "close" : "back";
		const hints: Hint[] = conv.isDraft()
			? [
					["tui.input.submit", "send"],
					[["app.interrupt", "tui.select.cancel"], backLabel],
				]
			: [
					["tui.select.up", "scroll", "tui.select.down"],
					["tui.input.submit", "send"],
					["app.agents.interrupt", compact ? "stop" : "interrupt"],
					[["app.interrupt", "tui.select.cancel"], backLabel],
				];
		const footer = this.footerLine(inner, hints);

		const chatLabel = conv.chatLabel(agent);
		const topTitle = this.theme.fg("accent", this.theme.bold(chatLabel ? "Chat" : "Agents"));
		const topNote = this.theme.fg("muted", chatLabel ?? (agent ? agentName(agent) : (conv.sessionId ?? "")));
		const top = boxTop(this.theme, topTitle, topNote, width);

		const chrome = 2 + headerLines.length + 1 + 1 + inputLines.length + 1;
		const bodyHeight = Math.max(1, height - chrome);
		const body = conv.renderTranscript(inner, bodyHeight, now);
		const divNote = conv.dividerNote(now);

		const lines: string[] = [top];
		for (const row of headerLines) lines.push(boxRow(this.theme, row, width));
		lines.push(boxDivider(this.theme, width));
		for (const row of body) lines.push(boxRow(this.theme, row, width));
		lines.push(boxDivider(this.theme, width, divNote ? this.theme.fg("warning", divNote) : ""));
		for (const row of inputLines) lines.push(boxRow(this.theme, row, width));
		lines.push(boxRow(this.theme, footer, width));
		lines.push(boxBottom(this.theme, width));
		return lines;
	}

	private stoppedBanner(reason: string, retryAt: number, inner: number, now: number): string {
		const wait = Math.max(1, Math.ceil((retryAt - now * 1000) / 1000));
		return pad(
			` ${this.theme.fg("warning", clip(`Feed stopped (${reason}). Retrying in ${wait}s...`, inner - 2))}`,
			inner,
		);
	}

	private footerLine(inner: number, hints: Hint[]): string {
		if (this.confirm.kind === "ask") {
			const confirmKey = formatKeyText(this.keybindings.getKeys("tui.select.confirm")[0] ?? "enter");
			const rawCancel = formatKeyText(this.keybindings.getKeys("tui.select.cancel")[0] ?? "escape");
			const cancelKey = inner < 54 && rawCancel === "escape" ? "esc" : rawCancel;
			const actions = `${confirmKey} confirm \u00b7 ${cancelKey} cancel`;
			const maxName = Math.max(6, inner - 2 - "Interrupt ?  ".length - actions.length);
			const prompt = `Interrupt ${clip(this.confirm.name, maxName)}?  ${actions}`;
			return pad(` ${this.theme.fg("warning", clip(prompt, inner - 2))}`, inner);
		}
		if (this.confirm.kind === "busy") {
			return pad(` ${this.theme.fg("muted", clip(`Interrupting ${this.confirm.name}...`, inner - 2))}`, inner);
		}
		if (this.notice !== null) {
			const color = this.notice.kind === "error" ? "error" : "muted";
			return pad(` ${this.theme.fg(color, clip(this.notice.text, inner - 2))}`, inner);
		}
		return hintLine(this.theme, this.keybindings, hints, inner);
	}

	private currentAgent(sessionId: string): FeedAgent | undefined {
		return this.feed.snapshot().agents.find((agent) => agent.id === sessionId);
	}

	private syncFocus(): void {
		this.conversation?.setFocused(this._focused && this.confirm.kind === "none");
	}

	private refresh(): void {
		if (!this.disposed) this.tui.requestRender();
	}
}
