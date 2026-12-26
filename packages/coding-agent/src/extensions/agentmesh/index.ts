// Built-in Saturn extension for AgentMesh: `/agents`, `/agentmesh`, quiet status line, and led-run wake notices.

import { type Component, Text, type TUI } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { Feed } from "./feed.ts";
import { countWorking } from "./format.ts";
import { registerHandoff } from "./handoff.ts";
import { INSTALL_URL } from "./list.ts";
import { AgentsPanel, panelOverlayOptions } from "./panel.ts";
import { interruptAgent, isAgentmeshAvailable, runAgentmesh, sayToAgent, spawnAgentmesh } from "./process.ts";
import { detectAttachedRunId, detectRunCommand, formatQuietStatus } from "./status.ts";
import { type EndedAgent, formatWakeNotice, LED_RUN_PROMPT_LINE, RunWatcher, WAKE_MESSAGE_TYPE } from "./wake.ts";

const WIDGET_KEY = "agentmesh-agents";
/** `git commit`, also as `git -C folder commit`. */
const GIT_COMMIT = /\bgit\b[^;&|\n]*\scommit\b/;

interface WakeNoticeDetails {
	agents: EndedAgent[];
}

export default function agentmeshExtension(pi: ExtensionAPI): void {
	const handoff = registerHandoff(pi);
	// Constructing Feed starts no process; `agentmesh feed` only spawns when acquired.
	const feed = new Feed(spawnAgentmesh);

	let activeCtx: ExtensionContext | null = null;
	let widgetTui: TUI | null = null;
	let widgetShown = false;
	let ledRunRelease: (() => void) | null = null;
	let ledRunSeenActive = false;

	const watcher = new RunWatcher((ended) => {
		const content = formatWakeNotice(ended);
		const hasModel = activeCtx?.model !== undefined && activeCtx.model.provider !== "unknown";
		pi.sendMessage<WakeNoticeDetails>(
			{
				customType: WAKE_MESSAGE_TYPE,
				content,
				display: true,
				details: { agents: ended },
			},
			{ triggerTurn: hasModel, deliverAs: "followUp" },
		);
	});

	const releaseLedRun = () => {
		watcher.stop();
		if (!ledRunRelease) return;
		const release = ledRunRelease;
		ledRunRelease = null;
		ledRunSeenActive = false;
		release();
	};

	const acquireLedRun = (runId: string | null) => {
		if (!ledRunRelease) {
			ledRunSeenActive = false;
			ledRunRelease = feed.acquire();
		}
		watcher.start(feed.snapshot(), runId);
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

	const openPanel = async (ctx: ExtensionCommandContext, preferOpenRun: boolean, commandName: string) => {
		activeCtx = ctx;
		if (!ctx.hasUI) {
			ctx.ui.notify(`The /${commandName} panel requires interactive mode.`, "error");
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
						preferOpenRun,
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
	};

	feed.subscribe(() => {
		const snapshot = feed.snapshot();
		if (ledRunRelease) {
			if (snapshot.state.kind === "missing" || snapshot.state.kind === "old") {
				releaseLedRun();
			} else if (snapshot.state.kind === "live" && snapshot.version > 0) {
				watcher.observe(snapshot);
				if (watcher.hasWatchedOpenRun(snapshot) || watcher.hasWatchedWorkingAgent(snapshot)) {
					ledRunSeenActive = true;
				} else if (ledRunSeenActive) {
					releaseLedRun();
				}
			}
		}
		syncWidget();
	});

	pi.registerMessageRenderer<WakeNoticeDetails>(WAKE_MESSAGE_TYPE, (message, { outputPad }, theme) => {
		const header = theme.fg("dim", "\u00b7 AgentMesh notice");
		const body =
			typeof message.content === "string"
				? message.content
				: message.content
						.filter((part) => part.type === "text")
						.map((part) => part.text)
						.join("\n");
		const lines = [header, ...body.split("\n").map((line) => theme.fg("muted", line))];
		return new Text(lines.join("\n"), outputPad, 0);
	});

	pi.on("before_agent_start", (event, ctx) => {
		// Without a UI Saturn ends with the model's turn, so no notice could wake it: the model has to wait.
		if (ctx.hasUI && ledRunRelease !== null && watcher.hasWatchedOpenRun(feed.snapshot())) {
			event.systemPromptOptions.sections.agentmesh = LED_RUN_PROMPT_LINE;
		}
	});

	pi.on("session_start", (event, ctx) => {
		if (event.reason === "new" || event.reason === "resume" || event.reason === "fork") {
			releaseLedRun();
		}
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
		if (action === "start") acquireLedRun(detectAttachedRunId(command));
		else if (action === "end") releaseLedRun();
	};

	pi.on("tool_result", (event, ctx) => {
		if (event.isError) return;
		if (event.toolName === "bash" || event.toolName === "powershell") {
			const command = event.input.command;
			if (typeof command !== "string") return;
			handleCommand(command, ctx);
			// AgentMesh does nothing when the commit is not in the project's main folder or Graphify is missing.
			if (GIT_COMMIT.test(command)) void runAgentmesh(["brain", "map", "refresh", "--background"], ctx.cwd);
		}
	});

	pi.on("user_bash", (event, ctx) => {
		handleCommand(event.command, ctx);
	});

	pi.registerCommand("agents", {
		description: "Open the AgentMesh agents panel",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			await openPanel(ctx, false, "agents");
		},
	});

	pi.registerCommand("agentmesh", {
		description: "Lead an AgentMesh run (--model <model> picks the orchestrator) or open the agents panel",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			activeCtx = ctx;
			// Leading flags only: `--model` picks the orchestrator, `--built` starts it on a saved prompt.
			let request = args.trim();
			let model: string | undefined;
			let built: string | undefined;
			for (;;) {
				const flag = /^--(model|built)\s+(\S+)\s*/.exec(request);
				if (!flag) break;
				if (flag[1] === "model") model = flag[2];
				else built = flag[2];
				request = request.slice(flag[0].length);
			}
			if (built) {
				await handoff.start(built, model, ctx);
				return;
			}
			if (!request) {
				await openPanel(ctx, true, "agentmesh");
				return;
			}
			const available = await isAgentmeshAvailable();
			if (!available) {
				ctx.ui.notify(`AgentMesh is not installed. Install from ${INSTALL_URL}`, "warning");
				return;
			}
			const hasSkill = pi.getCommands().some((cmd) => cmd.source === "skill" && cmd.name === "agentmesh");
			if (!hasSkill) {
				ctx.ui.notify(`The agentmesh skill is not installed. Install it from ${INSTALL_URL}`, "warning");
				return;
			}
			handoff.nameModel(model);
			pi.sendUserMessage(`$agentmesh ${request}`, {
				expandPromptTemplates: true,
				deliverAs: "followUp",
			});
		},
	});
}
