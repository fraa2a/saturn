// Provider and model picker inside the panel for `/chat`: lists programs with not-ready reasons, then models (default first).

import { type KeybindingsManager, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { clip, type Hint, pad, withBg, wrap } from "./draw.ts";
import { INSTALL_URL } from "./list.ts";
import type { ChatProvidersResult } from "./process.ts";
import type { ChatProvider } from "./protocol.ts";

export type ListProvidersFn = () => Promise<ChatProvidersResult>;

export interface ChatSelection {
	provider: string;
	label: string;
	model: string | null;
	/** True when jumped straight from a named `/chat <provider>` without showing the picker. */
	autoPicked?: boolean;
}

export interface ChatPickerOptions {
	theme: Theme;
	keybindings: KeybindingsManager;
	listProviders: ListProvidersFn;
	preferredProvider?: string;
	onSelected: (selection: ChatSelection) => void;
	onCancel: () => void;
	onChange: () => void;
}

type PickerState =
	| { kind: "loading" }
	| { kind: "missing" }
	| { kind: "old" }
	| { kind: "error"; message: string }
	| { kind: "providers"; providers: ChatProvider[]; index: number; notice: string | null }
	| { kind: "models"; providers: ChatProvider[]; providerIndex: number; modelIndex: number };

const WIDE = 54;

/** Two-step picker inside the overlay panel: first program (with not-ready reasons), then model (default first). */
export class ChatPicker {
	private readonly theme: Theme;
	private readonly keybindings: KeybindingsManager;
	private readonly listProviders: ListProvidersFn;
	private readonly preferredProvider: string | undefined;
	private readonly onSelected: (selection: ChatSelection) => void;
	private readonly onCancel: () => void;
	private readonly onChange: () => void;

	private state: PickerState = { kind: "loading" };
	private scrollTop = 0;
	private disposed = false;

	constructor(options: ChatPickerOptions) {
		this.theme = options.theme;
		this.keybindings = options.keybindings;
		this.listProviders = options.listProviders;
		this.preferredProvider = options.preferredProvider?.toLowerCase();
		this.onSelected = options.onSelected;
		this.onCancel = options.onCancel;
		this.onChange = options.onChange;
		void this.load();
	}

	dispose(): void {
		this.disposed = true;
	}

	/** Short note for the panel's top right border. */
	topNote(): string {
		switch (this.state.kind) {
			case "loading":
				return this.theme.fg("muted", "loading");
			case "providers":
				return this.theme.fg("muted", "program");
			case "models": {
				const provider = this.state.providers[this.state.providerIndex]!;
				return this.theme.fg("muted", provider.label);
			}
			case "missing":
			case "old":
			case "error":
				return this.theme.fg("warning", "unavailable");
		}
	}

	/** Optional transient notice for the footer (for example, why a chosen program is not ready). */
	footerNotice(): { text: string; kind: "error" } | null {
		if (this.state.kind === "providers" && this.state.notice !== null) {
			return { text: this.state.notice, kind: "error" };
		}
		return null;
	}

	/** Keybinding hints for the current step. */
	footerHints(): Hint[] {
		switch (this.state.kind) {
			case "providers":
				return [
					["tui.select.up", "move", "tui.select.down"],
					["tui.select.confirm", "pick"],
					[["app.interrupt", "tui.select.cancel"], "close"],
				];
			case "models":
				return [
					["tui.select.up", "move", "tui.select.down"],
					["tui.select.confirm", "start"],
					[["app.interrupt", "tui.select.cancel"], "back"],
				];
			case "error":
				return [
					["tui.select.confirm", "retry"],
					[["app.interrupt", "tui.select.cancel"], "close"],
				];
			case "loading":
			case "missing":
			case "old":
				return [[["app.interrupt", "tui.select.cancel"], "close"]];
		}
	}

	handleWheel(delta: number): void {
		if (delta === 0) return;
		this.move(delta < 0 ? -1 : 1);
		this.onChange();
	}

	handleInput(data: string): void {
		const kb = this.keybindings;
		if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "app.interrupt")) {
			if (this.state.kind === "models") {
				this.state = {
					kind: "providers",
					providers: this.state.providers,
					index: this.state.providerIndex,
					notice: null,
				};
				this.scrollTop = 0;
				this.onChange();
			} else {
				this.onCancel();
			}
			return;
		}
		if (this.state.kind === "error") {
			if (kb.matches(data, "tui.select.confirm")) void this.load();
			return;
		}
		if (this.state.kind !== "providers" && this.state.kind !== "models") return;

		if (kb.matches(data, "tui.select.up")) {
			this.move(-1);
			this.onChange();
			return;
		}
		if (kb.matches(data, "tui.select.down")) {
			this.move(1);
			this.onChange();
			return;
		}
		if (kb.matches(data, "tui.select.pageUp")) {
			this.move(-5);
			this.onChange();
			return;
		}
		if (kb.matches(data, "tui.select.pageDown")) {
			this.move(5);
			this.onChange();
			return;
		}
		if (kb.matches(data, "tui.select.confirm")) {
			this.confirm();
		}
	}

	/** Renders exactly `height` lines of width `width` for the panel body. */
	render(width: number, height: number): string[] {
		const theme = this.theme;
		const say = (text: string) => wrap(text, Math.max(10, width - 4)).map((line) => `  ${line}`);
		switch (this.state.kind) {
			case "loading":
				return this.fill(["", ...say(theme.fg("muted", "Loading chat programs..."))], height, width);
			case "missing":
				return this.fill(
					[
						"",
						...say(theme.fg("warning", "AgentMesh is not installed.")),
						"",
						...say(theme.fg("muted", `Install from ${INSTALL_URL}`)),
					],
					height,
					width,
				);
			case "old":
				return this.fill(
					[
						"",
						...say(theme.fg("warning", "This AgentMesh is too old: it has no chat command.")),
						"",
						...say(theme.fg("muted", `Update from ${INSTALL_URL}`)),
					],
					height,
					width,
				);
			case "error":
				return this.fill(
					[
						"",
						...say(theme.fg("error", `Could not load chat programs: ${this.state.message}`)),
						"",
						...say(theme.fg("muted", "Press Enter to retry.")),
					],
					height,
					width,
				);
			case "providers":
				return this.renderProviders(this.state.providers, this.state.index, width, height);
			case "models":
				return this.renderModels(
					this.state.providers[this.state.providerIndex]!,
					this.state.modelIndex,
					width,
					height,
				);
		}
	}

	private async load(): Promise<void> {
		this.state = { kind: "loading" };
		this.scrollTop = 0;
		this.onChange();
		const result = await this.listProviders();
		if (this.disposed) return;
		switch (result.kind) {
			case "missing":
				this.state = { kind: "missing" };
				break;
			case "old":
				this.state = { kind: "old" };
				break;
			case "failed":
				this.state = { kind: "error", message: result.message };
				break;
			case "ok": {
				const providers = result.providers;
				if (this.preferredProvider !== undefined) {
					const idx = providers.findIndex((p) => p.name.toLowerCase() === this.preferredProvider);
					if (idx >= 0) {
						const match = providers[idx]!;
						if (match.ready) {
							this.state = { kind: "providers", providers, index: idx, notice: null };
							this.onSelected({ provider: match.name, label: match.label, model: null, autoPicked: true });
							return;
						}
						this.state = {
							kind: "providers",
							providers,
							index: idx,
							notice: match.reason ?? `${match.label} is not ready.`,
						};
						this.onChange();
						return;
					}
				}
				const firstReady = providers.findIndex((p) => p.ready);
				this.state = {
					kind: "providers",
					providers,
					index: firstReady >= 0 ? firstReady : 0,
					notice: null,
				};
				break;
			}
		}
		this.onChange();
	}

	private move(delta: number): void {
		if (this.state.kind === "providers") {
			if (this.state.providers.length === 0) return;
			const next = Math.min(this.state.providers.length - 1, Math.max(0, this.state.index + delta));
			this.state = { ...this.state, index: next, notice: null };
		} else if (this.state.kind === "models") {
			const provider = this.state.providers[this.state.providerIndex]!;
			const count = provider.models.length + 1;
			const next = Math.min(count - 1, Math.max(0, this.state.modelIndex + delta));
			this.state = { ...this.state, modelIndex: next };
		}
	}

	private confirm(): void {
		if (this.state.kind === "providers") {
			const provider = this.state.providers[this.state.index];
			if (!provider) return;
			if (!provider.ready) {
				this.state = {
					...this.state,
					notice: provider.reason ?? `${provider.label} is not ready.`,
				};
				this.onChange();
				return;
			}
			if (provider.models.length === 0) {
				this.onSelected({ provider: provider.name, label: provider.label, model: null });
				return;
			}
			this.state = {
				kind: "models",
				providers: this.state.providers,
				providerIndex: this.state.index,
				modelIndex: 0,
			};
			this.scrollTop = 0;
			this.onChange();
			return;
		}
		if (this.state.kind === "models") {
			const provider = this.state.providers[this.state.providerIndex]!;
			const model = this.state.modelIndex === 0 ? null : (provider.models[this.state.modelIndex - 1] ?? null);
			this.onSelected({ provider: provider.name, label: provider.label, model });
		}
	}

	private renderProviders(providers: ChatProvider[], selectedIndex: number, width: number, height: number): string[] {
		const theme = this.theme;
		if (providers.length === 0) {
			const lines = wrap("No chat programs available.", Math.max(10, width - 4)).map(
				(l) => `  ${theme.fg("muted", l)}`,
			);
			return this.fill(["", ...lines], height, width);
		}
		const lines: string[] = [pad(` ${theme.bold("Choose a program")}`, width), " ".repeat(width)];
		let selStart = 0;
		let selEnd = 0;

		providers.forEach((provider, i) => {
			const selected = i === selectedIndex;
			const cursor = selected ? theme.fg("accent", "\u203a") : " ";
			const mark = provider.ready ? theme.fg("accent", "\u25cf") : theme.fg("error", "\u2715");
			const name = provider.ready ? theme.bold(provider.label) : theme.fg("dim", provider.label);
			const reason = provider.ready ? null : (provider.reason ?? "Not ready");
			let block: string[];
			if (width >= WIDE) {
				const left = ` ${cursor} ${mark} ${name}`;
				if (reason !== null) {
					const rem = Math.max(6, width - visibleWidth(left) - 3);
					block = [pad(`${left}  ${theme.fg("warning", clip(reason, rem))}`, width)];
				} else {
					const modelNote =
						provider.models.length > 0
							? theme.fg("dim", `${provider.models.length} models`)
							: theme.fg("dim", "default");
					const rem = Math.max(2, width - visibleWidth(left) - visibleWidth(modelNote) - 1);
					block = [pad(`${left}${" ".repeat(rem)}${modelNote} `, width)];
				}
			} else {
				block = [pad(` ${cursor} ${mark} ${clip(name, Math.max(6, width - 6))}`, width)];
				if (reason !== null) {
					const wrapped = wrap(reason, Math.max(8, width - 6));
					for (const row of wrapped) block.push(pad(`     ${theme.fg("warning", row)}`, width));
				}
			}
			if (selected) {
				selStart = lines.length;
				selEnd = lines.length + block.length;
			}
			lines.push(...(selected ? block.map((line) => withBg(theme, "selectedBg", line)) : block));
		});

		return this.sliceScroll(lines, selStart, selEnd, height, width);
	}

	private renderModels(provider: ChatProvider, selectedIndex: number, width: number, height: number): string[] {
		const theme = this.theme;
		const title = `${provider.label} \u00b7 Choose a model`;
		const lines: string[] = [pad(` ${theme.bold(clip(title, width - 2))}`, width), " ".repeat(width)];
		const choices: Array<{ label: string; note: string }> = [
			{ label: "Default", note: "program default" },
			...provider.models.map((model) => ({ label: model, note: "" })),
		];
		let selStart = 0;
		let selEnd = 0;

		choices.forEach((choice, i) => {
			const selected = i === selectedIndex;
			const cursor = selected ? theme.fg("accent", "\u203a") : " ";
			const maxLabel = Math.max(8, width - 6 - (choice.note ? choice.note.length + 2 : 0));
			const label = selected ? theme.bold(clip(choice.label, maxLabel)) : clip(choice.label, maxLabel);
			const row = choice.note
				? pad(` ${cursor} ${label}  ${theme.fg("dim", choice.note)}`, width)
				: pad(` ${cursor} ${label}`, width);
			if (selected) {
				selStart = lines.length;
				selEnd = lines.length + 1;
			}
			lines.push(selected ? withBg(theme, "selectedBg", row) : row);
		});

		return this.sliceScroll(lines, selStart, selEnd, height, width);
	}

	private sliceScroll(lines: string[], selStart: number, selEnd: number, height: number, width: number): string[] {
		if (selStart < this.scrollTop) this.scrollTop = selStart;
		if (selEnd > this.scrollTop + height) this.scrollTop = selEnd - height;
		this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, lines.length - height)));
		return this.fill(lines.slice(this.scrollTop, this.scrollTop + height), height, width);
	}

	private fill(lines: string[], height: number, width: number): string[] {
		const out = lines.slice(0, height).map((line) => pad(line, width));
		while (out.length < height) out.push(" ".repeat(width));
		return out;
	}
}
