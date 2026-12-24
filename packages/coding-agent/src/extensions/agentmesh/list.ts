// The first view of the panel: runs with their agents, aligned on wide terminals and stacked cleanly on narrow ones.

import { visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { clip, pad, withBg, wrap } from "./draw.ts";
import type { FeedSnapshot } from "./feed.ts";
import {
	agentElapsed,
	agentName,
	agentProgramLabel,
	agentRuntime,
	formatContext,
	formatDuration,
	groupAgents,
	isChatAgent,
	isOpenRun,
	type RunGroup,
	STATUS_WORD_WIDTH,
	statusLook,
} from "./format.ts";
import type { FeedAgent } from "./protocol.ts";

export const INSTALL_URL = "https://github.com/fraa2a/AgentMesh";

// Below this inner width, each agent stacks title+elapsed on line 1, state+meta on line 2, activity on line 3.
const WIDE = 56;
const MARK_WIDTH = 2 + STATUS_WORD_WIDTH;

/** Selection and scrolling of the list. The selection is an agent id, so a reorder does not move it. */
export class AgentList {
	private readonly theme: Theme;
	private readonly preferOpenRun: boolean;
	private selectedId: string | null = null;
	private scrollTop = 0;
	private order: string[] = [];

	constructor(theme: Theme, preferOpenRun = false) {
		this.theme = theme;
		this.preferOpenRun = preferOpenRun;
	}

	selected(snapshot: FeedSnapshot): FeedAgent | undefined {
		this.sync(snapshot);
		if (this.selectedId === null) return undefined;
		return snapshot.agents.find((agent) => agent.id === this.selectedId);
	}

	/** Moves the selection by `delta` agents in the order shown. */
	move(snapshot: FeedSnapshot, delta: number): void {
		this.sync(snapshot);
		if (this.order.length === 0) return;
		const current = Math.max(0, this.order.indexOf(this.selectedId ?? ""));
		this.selectedId = this.order[Math.min(this.order.length - 1, Math.max(0, current + delta))]!;
	}

	/** `height` lines for the body of the list: the runs, or the state message when there is nothing to list. */
	render(snapshot: FeedSnapshot, width: number, height: number, now: number): string[] {
		const groups = groupAgents(snapshot.runs, snapshot.agents);
		const empty = this.emptyMessage(snapshot, groups.length, width, now);
		if (empty) return this.fill(empty, height, width);
		this.sync(snapshot);

		const lines: string[] = [];
		let selectedStart = 0;
		let selectedEnd = 0;
		// Where the run of the selected agent starts, so its header scrolls into view with its first agent.
		let runStart = 0;
		groups.forEach((group, index) => {
			if (index > 0) lines.push(" ".repeat(width));
			const groupStart = lines.length;
			lines.push(this.groupHeader(group, width));
			if (group.agents.length === 0) {
				lines.push(pad(`   ${this.theme.fg("dim", "No agents yet")}`, width));
			}
			for (const agent of group.agents) {
				const selected = agent.id === this.selectedId;
				const block = this.agentLines(agent, selected, width, now);
				if (selected) {
					runStart = groupStart;
					selectedStart = lines.length;
					selectedEnd = lines.length + block.length;
				}
				lines.push(...block);
			}
		});

		const top = selectedStart === runStart + 1 ? runStart : selectedStart;
		if (top < this.scrollTop) this.scrollTop = top;
		if (selectedEnd > this.scrollTop + height) this.scrollTop = selectedEnd - height;
		this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, lines.length - height)));
		return this.fill(lines.slice(this.scrollTop, this.scrollTop + height), height, width);
	}

	/** Makes the selection an agent that exists, and keeps the order the keys move through. */
	private sync(snapshot: FeedSnapshot): void {
		const groups = groupAgents(snapshot.runs, snapshot.agents);
		this.order = groups.flatMap((group) => group.agents.map((a) => a.id));
		if (this.selectedId === null || !this.order.includes(this.selectedId)) {
			if (this.preferOpenRun) {
				const openRunAgent = groups.find(
					(group) => group.kind === "run" && group.run !== null && isOpenRun(group.run) && group.agents.length > 0,
				)?.agents[0];
				if (openRunAgent) {
					this.selectedId = openRunAgent.id;
					return;
				}
			}
			this.selectedId = this.order[0] ?? null;
		}
	}

	private fill(lines: string[], height: number, width: number): string[] {
		const out = lines.slice(0, height).map((line) => pad(line, width));
		while (out.length < height) out.push(" ".repeat(width));
		return out;
	}

	/** What the panel says instead of a list, or undefined when there is a list to show. */
	private emptyMessage(snapshot: FeedSnapshot, groups: number, width: number, now: number): string[] | undefined {
		const theme = this.theme;
		const say = (text: string) => wrap(text, Math.max(10, width - 4)).map((line) => `  ${line}`);
		switch (snapshot.state.kind) {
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
					...say(theme.fg("warning", "This AgentMesh is too old: it has no feed command.")),
					"",
					...say(theme.fg("muted", `Update from ${INSTALL_URL}`)),
				];
			case "connecting":
			case "closed":
				return groups === 0 ? ["", ...say(theme.fg("muted", "Connecting to AgentMesh..."))] : undefined;
			case "stopped": {
				if (groups > 0) return undefined;
				const wait = Math.max(1, Math.ceil((snapshot.state.retryAt - now * 1000) / 1000));
				return [
					"",
					...say(theme.fg("warning", `AgentMesh feed stopped (${snapshot.state.reason}).`)),
					"",
					...say(theme.fg("muted", `Reconnecting in ${wait}s...`)),
				];
			}
			case "live":
				if (groups > 0) return undefined;
				return [
					"",
					...say(theme.fg("text", "No runs yet.")),
					"",
					...say(theme.fg("muted", "Agents appear here as soon as a run starts.")),
				];
		}
	}

	private groupHeader(group: RunGroup, width: number): string {
		const theme = this.theme;
		let title: string;
		let note = "";
		switch (group.kind) {
			case "run": {
				const run = group.run!;
				title = run.title ?? run.id;
				note = [run.project, run.status].filter(Boolean).join(" \u00b7 ");
				break;
			}
			case "chats":
				title = "Chats";
				break;
			case "other":
				title = "Other agents";
				break;
		}
		if (!note) return pad(` ${theme.bold(clip(title, width - 2))}`, width);
		const maxNote = Math.max(0, Math.min(note.length, Math.floor(width * 0.4)));
		const fittedNote = clip(note, maxNote);
		const leftWidth = Math.max(6, width - 2 - visibleWidth(fittedNote) - 2);
		return pad(` ${theme.bold(clip(title, leftWidth))}  ${theme.fg("dim", fittedNote)}`, width);
	}

	private agentLines(agent: FeedAgent, selected: boolean, width: number, now: number): string[] {
		const theme = this.theme;
		const look = statusLook(agent.status);
		const elapsedSeconds = agentElapsed(agent, now);
		const elapsed = elapsedSeconds === null ? "" : formatDuration(elapsedSeconds);
		const context = formatContext(agent);
		const runtime = isChatAgent(agent)
			? [agentProgramLabel(agent), agent.model].filter(Boolean).join(" \u00b7 ")
			: agentRuntime(agent);
		const cursor = selected ? theme.fg("accent", "\u203a") : " ";
		const what = agent.activity ?? agent.error;
		const whatStyled = what === null ? "" : theme.fg(agent.activity === null ? "error" : "muted", what);

		let lines: string[];
		if (width >= WIDE) {
			const state = pad(theme.fg(look.color, `${look.mark} ${look.word}`), MARK_WIDTH);
			const prefix = ` ${cursor} ${state}  `;
			const prefixW = 3 + MARK_WIDTH + 2;
			const rightW = 2 + 6 + 2 + 9 + 1;
			const titleW = Math.max(8, width - prefixW - rightW);
			const title = pad(theme.bold(clip(agentName(agent), titleW)), titleW);
			const tail = theme.fg("muted", `  ${elapsed.padStart(6)}  ${context.padStart(9)} `);
			const first = `${prefix}${title}${tail}`;

			const detailParts = [runtime ? theme.fg("dim", runtime) : "", whatStyled].filter(Boolean);
			const second =
				detailParts.length > 0 ? `   ${clip(detailParts.join(theme.fg("dim", " \u00b7 ")), width - 4)}` : "";
			lines = [pad(first, width), pad(second, width)];
		} else {
			// Compact layout for narrow terminals (e.g. 40 columns): full width for title, state + metadata below.
			const elapsedTail = elapsed ? ` ${elapsed}` : "";
			const titleW = Math.max(6, width - 4 - elapsedTail.length);
			const first = ` ${cursor} ${pad(theme.bold(clip(agentName(agent), titleW)), titleW)}${theme.fg("muted", elapsedTail)} `;
			const stateText = theme.fg(look.color, `${look.mark} ${look.word}`);
			const meta = [context, runtime].filter(Boolean).join(" \u00b7 ");
			const secondText = meta ? `${stateText}${theme.fg("dim", ` \u00b7 ${meta}`)}` : stateText;
			const second = `   ${clip(secondText, width - 4)}`;
			lines = [pad(first, width), pad(second, width)];
			if (whatStyled) {
				lines.push(pad(`   ${clip(whatStyled, width - 4)}`, width));
			}
		}
		return selected ? lines.map((line) => withBg(theme, "selectedBg", line)) : lines;
	}
}
