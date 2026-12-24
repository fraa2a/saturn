// Dialog that chooses what to import from Pi, imports it, and shows the outcome in the same place.
import { type Component, Container, getKeybindings, Spacer, Text, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { APP_DISPLAY_NAME } from "../../../config.ts";
import type { PiImportGroup, PiImportGroupId } from "../../../core/pi-import.ts";
import { shortenHomePath } from "../../../utils/paths.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

export interface PiImportOptions {
	piDir: string;
	groups: PiImportGroup[];
	/** Import the selected groups and return the lines that describe the outcome. */
	onImport: (selected: ReadonlySet<PiImportGroupId>) => Promise<string[]>;
	/** Called once the dialog is over: with the outcome, or without it when nothing was imported. */
	onClose: (outcome: string[] | undefined) => void;
	requestRender: () => void;
}

type State = { kind: "select" } | { kind: "importing" } | { kind: "done"; lines: string[] };

const DETAIL_LINES = 4;

/** Text of a fixed height, so moving the selection does not move the page. */
class FixedText implements Component {
	private readonly text: string;
	private readonly height: number;

	constructor(text: string, height: number) {
		this.text = text;
		this.height = height;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const lines = wrapTextWithAnsi(this.text, Math.max(1, width - 2)).slice(0, this.height);
		return Array.from({ length: this.height }, (_, index) => ` ${lines[index] ?? ""}`);
	}
}

/** The dialog: a list of checkboxes, then "Import" and "Not now". */
export class PiImportComponent extends Container {
	private readonly options: PiImportOptions;
	private readonly selected: Set<PiImportGroupId>;
	private index: number;
	private state: State = { kind: "select" };

	constructor(options: PiImportOptions) {
		super();
		this.options = options;
		this.selected = new Set(options.groups.filter((group) => group.selected).map((group) => group.id));
		this.index = options.groups.length;
		this.update();
	}

	/** Rebuild on theme changes, e.g. when the system theme receives the terminal's colors. */
	override invalidate(): void {
		this.update();
		super.invalidate();
	}

	handleInput(data: string): void {
		const keybindings = getKeybindings();
		const confirm = keybindings.matches(data, "tui.select.confirm");
		const cancel = keybindings.matches(data, "tui.select.cancel");
		switch (this.state.kind) {
			case "importing":
				return;
			case "done":
				if (confirm || cancel) this.options.onClose(this.state.lines);
				return;
			case "select": {
				const { groups } = this.options;
				if (cancel) this.options.onClose(undefined);
				else if (keybindings.matches(data, "tui.select.up")) this.index = Math.max(0, this.index - 1);
				else if (keybindings.matches(data, "tui.select.down"))
					this.index = Math.min(groups.length + 1, this.index + 1);
				else if (confirm && this.index < groups.length) this.toggle(groups[this.index].id);
				else if (confirm && this.index === groups.length) void this.runImport();
				else if (confirm) this.options.onClose(undefined);
				this.update();
			}
		}
	}

	private toggle(id: PiImportGroupId): void {
		if (!this.selected.delete(id)) this.selected.add(id);
	}

	private async runImport(): Promise<void> {
		if (this.selected.size === 0) return;
		this.state = { kind: "importing" };
		const lines = await this.options.onImport(this.selected);
		this.state = { kind: "done", lines };
		this.update();
		this.options.requestRender();
	}

	private update(): void {
		const { groups, piDir } = this.options;
		const listLines = groups.length + 3 + DETAIL_LINES;
		this.clear();
		this.addChild(new DynamicBorder());
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("accent", theme.bold(`Import from Pi into ${APP_DISPLAY_NAME}`)), 1, 0));
		this.addChild(
			new Text(
				theme.fg(
					"muted",
					`Copies from ${shortenHomePath(piDir)}. Pi's files do not change, and files already here are kept.`,
				),
				1,
				0,
			),
		);
		this.addChild(new Spacer(1));
		switch (this.state.kind) {
			case "importing":
				this.addChild(new FixedText(theme.fg("text", "Copying..."), listLines));
				break;
			case "done":
				this.addChild(new FixedText(theme.fg("text", this.state.lines.join("\n")), listLines));
				break;
			case "select":
				groups.forEach((group, index) => {
					this.addRow(index, `[${this.selected.has(group.id) ? "x" : " "}] ${group.label}`);
				});
				this.addRow(groups.length, "Import the selected items");
				this.addRow(groups.length + 1, "Not now");
				this.addChild(new Spacer(1));
				this.addChild(new FixedText(theme.fg("muted", this.describeRow()), DETAIL_LINES));
				break;
		}
		this.addChild(new Spacer(1));
		this.addChild(new Text(this.hints(), 1, 0));
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder());
	}

	private addRow(index: number, label: string): void {
		const current = index === this.index;
		this.addChild(
			new Text(`${current ? theme.fg("accent", "→ ") : "  "}${theme.fg(current ? "accent" : "text", label)}`, 1, 0),
		);
	}

	private describeRow(): string {
		const { groups } = this.options;
		if (this.index < groups.length) return groups[this.index].description;
		if (this.index > groups.length) return "Start without importing. You can do it later with the import-pi command.";
		if (this.selected.size === 0) return "Nothing is selected.";
		return this.selected.has("credentials") || !groups.some((group) => group.id === "credentials")
			? "Starts copying."
			: "Starts copying. Credentials are not selected: sign in with /login.";
	}

	private hints(): string {
		switch (this.state.kind) {
			case "importing":
				return theme.fg("muted", "Please wait");
			case "done":
				return keyHint("tui.select.confirm", "continue");
			case "select":
				return [
					rawKeyHint("↑↓", "navigate"),
					keyHint("tui.select.confirm", this.index < this.options.groups.length ? "change" : "select"),
					keyHint("tui.select.cancel", "not now"),
				].join("  ");
		}
	}
}
