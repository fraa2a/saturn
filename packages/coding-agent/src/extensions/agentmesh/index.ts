// Built-in Saturn extension for AgentMesh: `/agents` panel and a quiet line near the editor while agents work.

import type { Component, TUI } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { Feed } from "./feed.ts";
import { countWorking } from "./format.ts";
import { AgentsPanel, panelOverlayOptions } from "./panel.ts";
import { interruptAgent, sayToAgent, spawnAgentmesh } from "./process.ts";
import { detectRunCommand, formatQuietStatus, hasOpenRun } from "./status.ts";

const WIDGET_KEY = "agentmesh-agents";

export default function agentmeshExtension(pi: ExtensionAPI): void {
	// Constructing Feed starts no process; `agentmesh feed` only spawns when acquired.
	const feed = new Feed(spawnAgentmesh);

	let activeCtx: ExtensionContext | null = null;
	let widgetTui: TUI | null = null;
	let widgetShown = false;
	let ledRunRelease: (() => void) | null = null;
	let ledRunSeenActive = false;

	const releaseLedRun = () => {
		if (!ledRunRelease) return;
		const release = ledRunRelease;
		ledRunRelease = null;
		ledRunSeenActive = false;
		release();
	};

	const acquireLedRun = () => {
		if (ledRunRelease) return;
		ledRunSeenActive = false;
		ledRunRelease = feed.acquire();
	};

	const clearWidget = () => {
		if (!widgetShown || !activeCtx?.hasUI) return;
		widgetShown = false;
		widgetTui = null;
		activeCtx.ui.setWidget(WIDGET_KEY, undefined);
	};

	const syncWidget = () => {
		if (!activeCtx?.hasUI) return;
		const snapshot = feed.snapshot();
		const working = countWorking(snapshot.agents);
		if (working === 0) {
			clearWidget();
			return;
		}
		if (!widgetShown) {
			widgetShown = true;
			activeCtx.ui.setWidget(
				WIDGET_KEY,
				(tui, theme): Component => {
					widgetTui = tui;
					return {
						render(width: number): string[] {
							const line = formatQuietStatus(feed.snapshot().agents, width, theme);
							return line === null ? [] : [line];
						},
						invalidate(): void {},
					};
				},
				{ placement: "aboveEditor" },
			);
		} else {
			widgetTui?.requestRender();
		}
	};

	feed.subscribe(() => {
		const snapshot = feed.snapshot();
		if (ledRunRelease) {
			if (snapshot.state.kind === "missing" || snapshot.state.kind === "old") {
				releaseLedRun();
			} else if (snapshot.state.kind === "live") {
				if (hasOpenRun(snapshot.runs) || countWorking(snapshot.agents) > 0) {
					ledRunSeenActive = true;
				} else if (ledRunSeenActive) {
					releaseLedRun();
				}
			}
		}
		syncWidget();
	});

	pi.on("session_start", (_event, ctx) => {
		activeCtx = ctx;
		syncWidget();
	});

	pi.on("session_shutdown", () => {
		releaseLedRun();
		feed.shutdown();
		clearWidget();
		activeCtx = null;
	});

	const handleCommand = (command: string, ctx: ExtensionContext) => {
		activeCtx = ctx;
		const action = detectRunCommand(command);
		if (action === "start") acquireLedRun();
		else if (action === "end") releaseLedRun();
	};

	pi.on("tool_result", (event, ctx) => {
		if (event.isError) return;
		if (event.toolName === "bash" || event.toolName === "powershell") {
			const command = event.input.command;
			if (typeof command === "string") handleCommand(command, ctx);
		}
	});

	pi.on("user_bash", (event, ctx) => {
		handleCommand(event.command, ctx);
	});

	pi.registerCommand("agents", {
		description: "Open the AgentMesh agents panel",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			activeCtx = ctx;
			if (!ctx.hasUI) {
				ctx.ui.notify("The /agents panel requires interactive mode.", "error");
				return;
			}
			const releasePanel = feed.acquire();
			let panelTui: TUI | null = null;
			try {
				await ctx.ui.custom<void>(
					(tui, theme, keybindings, done) => {
						panelTui = tui;
						return new AgentsPanel({
							tui,
							theme,
							keybindings,
							feed,
							launch: spawnAgentmesh,
							say: sayToAgent,
							interrupt: interruptAgent,
							done: () => done(),
						});
					},
					{
						overlay: true,
						overlayOptions: () =>
							panelOverlayOptions(
								panelTui?.terminal.columns ?? process.stdout.columns ?? 80,
								panelTui?.terminal.rows ?? process.stdout.rows ?? 24,
							),
					},
				);
			} finally {
				releasePanel();
			}
		},
	});
}
