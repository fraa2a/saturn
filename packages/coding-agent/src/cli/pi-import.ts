// The import from Pi: offered at the first interactive start, and run by `saturn import-pi`.
import { existsSync } from "node:fs";
import chalk from "chalk";
import { APP_DISPLAY_NAME, APP_NAME, ENV_AGENT_DIR, getAgentDir } from "../config.ts";
import { IS_OFFICIAL_PI } from "../core/distribution.ts";
import {
	findPiImportGroups,
	getPiAgentDir,
	importPiHome,
	isAgentDirUnused,
	type PiImportResult,
} from "../core/pi-import.ts";
import type { SettingsManager } from "../core/settings-manager.ts";
import { PiImportComponent } from "../modes/interactive/components/pi-import.ts";
import { flushStdout } from "../utils/flush-stdout.ts";
import { pathsEqual } from "../utils/paths.ts";
import { createStartupTui, startStartupTui } from "./startup-ui.ts";

const MAX_LISTED = 5;

/** Whether to offer the import before the first interactive start: Pi has a home and Saturn's default one is unused. */
export function shouldOfferPiImport(): boolean {
	if (IS_OFFICIAL_PI || process.env[ENV_AGENT_DIR]) return false;
	return isAgentDirUnused(getAgentDir()) && findPiImportGroups(getPiAgentDir()).length > 0;
}

/** Handle `saturn import-pi`. Returns false for any other command. */
export async function handlePiImportCommand(args: string[], settingsManager: SettingsManager): Promise<boolean> {
	if (IS_OFFICIAL_PI || args[0] !== "import-pi") return false;
	if (args.includes("--help") || args.includes("-h")) {
		console.log(`${chalk.bold("Usage:")}
  ${APP_NAME} import-pi

Choose what to copy from ${getPiAgentDir()} into ${getAgentDir()}: settings, model configuration, keybindings, themes,
prompts, skills, extensions and packages, MCP servers, sessions, and credentials (off by default).
Pi's files do not change, and files ${APP_DISPLAY_NAME} already has are kept.`);
		return true;
	}
	const problem = findImportProblem(args);
	if (problem) {
		console.error(chalk.red(`Error: ${problem}`));
		process.exitCode = 1;
		return true;
	}
	const outcome = await showPiImport(settingsManager);
	console.log(outcome ? outcome.join("\n") : "Nothing was imported.");
	return true;
}

function findImportProblem(args: string[]): string | undefined {
	if (args.length > 1) return `Unexpected argument ${args[1]}. Usage: ${APP_NAME} import-pi`;
	const piDir = getPiAgentDir();
	if (!existsSync(piDir) || findPiImportGroups(piDir).length === 0) return `Nothing to import from ${piDir}.`;
	if (pathsEqual(piDir, getAgentDir())) return `${APP_DISPLAY_NAME} already uses ${piDir}.`;
	if (!process.stdin.isTTY || !process.stdout.isTTY) return "import-pi asks what to copy, so it needs a terminal.";
	return undefined;
}

/** Show the import dialog. Returns the lines describing the outcome, or undefined when the user imported nothing. */
export async function showPiImport(settingsManager: SettingsManager): Promise<string[] | undefined> {
	const piDir = getPiAgentDir();
	const ui = await createStartupTui(settingsManager);
	return new Promise((resolve) => {
		const close = async (outcome: string[] | undefined) => {
			ui.clear();
			ui.requestRender();
			// Lets the empty frame reach the terminal, like the other startup dialogs.
			await new Promise((done) => setTimeout(done, 25));
			ui.stop();
			await flushStdout();
			resolve(outcome);
		};
		const dialog = new PiImportComponent({
			piDir,
			groups: findPiImportGroups(piDir),
			onImport: async (selected) => describeImport(await importPiHome(piDir, getAgentDir(), selected)),
			onClose: (outcome) => void close(outcome),
			requestRender: () => ui.requestRender(),
		});
		ui.addChild(dialog);
		ui.setFocus(dialog);
		startStartupTui(ui, settingsManager);
	});
}

function describeImport(result: PiImportResult): string[] {
	const files = `Copied ${result.copied} file${result.copied === 1 ? "" : "s"}`;
	const lines = [`${files}${result.settingsChanged ? " and your settings" : ""}.`];
	if (result.kept.length > 0) {
		lines.push(`Already in ${APP_DISPLAY_NAME} and kept: ${listSome(result.kept)}.`);
	}
	if (result.failed.length > 0) {
		lines.push(`Not copied: ${listSome(result.failed.map(({ path, reason }) => `${path} (${reason})`))}.`);
	}
	if (result.unknown.length > 0) {
		lines.push(
			`Not copied, because they are not Pi's own: ${listSome(result.unknown)}. If an extension needs one, copy it yourself.`,
		);
	}
	return lines;
}

function listSome(items: string[]): string {
	const more = items.length - MAX_LISTED;
	return `${items.slice(0, MAX_LISTED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
