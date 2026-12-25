/** Learns how programs start in a repository from the commands sessions run, without asking a model. */

import type { ExtensionAPI, ExtensionCommandContext } from "../../core/extensions/types.ts";
import type { BashToolInput, BashToolOutput } from "../../core/tools/bash.ts";
import { runAgentmesh } from "../agentmesh/process.ts";
import { findRepository, RepositoryStore } from "../repository-store.ts";
import {
	CONFIRMATIONS,
	describe,
	emptyFacts,
	type Fact,
	type FactFile,
	formatSection,
	isConfirmed,
	SessionFacts,
} from "./facts.ts";
import { observe } from "./observe.ts";

const SECTION = "repository_facts";

export default function repositoryFactsExtension(pi: ExtensionAPI): void {
	let store: RepositoryStore<FactFile> | undefined;
	let session = new SessionFacts();
	/** Read once per session: a section that changes during it would cost the provider's cache. */
	let section: string | undefined;
	/** Writes one after the other. The end of the session waits for them. */
	let writing: Promise<void> = Promise.resolve();
	/** The end of the session does not wait for the brain, which is slower: the next one saves what is missing. */
	let saving: Promise<void> = Promise.resolve();

	const saveLater = (work: () => Promise<void>) => {
		saving = saving.then(work).catch(() => {});
	};

	pi.on("session_start", async (_event, ctx) => {
		session = new SessionFacts();
		section = undefined;
		const repository = await findRepository(pi, ctx.cwd);
		store = repository ? new RepositoryStore("facts", repository, emptyFacts) : undefined;
		if (!store) return;
		const file = await store.read();
		section = formatSection(file);
		const { cwd } = ctx;
		const current = store;
		if (Object.values(file.facts).some(isUnsaved)) saveLater(() => saveToBrain(current, file, cwd));
	});

	pi.on("before_agent_start", (event) => {
		if (section) event.systemPromptOptions.sections[SECTION] = section;
	});

	pi.on("tool_result", (event, ctx) => {
		if (!store || (event.toolName !== "bash" && event.toolName !== "powershell") || !event.structuredContent) return;
		// The shell tools' input and structured content follow their schemas.
		const { command } = event.input as BashToolInput;
		const { output, exit_code } = event.structuredContent as BashToolOutput;
		const observation = observe(command, output, exit_code);
		const change = observation && session.fold(observation, ctx.sessionManager.getSessionId());
		if (!change) return;
		const current = store;
		const { cwd } = ctx;
		const write = async () => {
			let dropped: Fact[] = [];
			const file = await current.update((data) => {
				dropped = change(data);
			});
			saveLater(async () => {
				for (const fact of dropped) await retireInBrain(fact, "Later sessions saw the opposite.", cwd);
				await saveToBrain(current, file, cwd);
			});
		};
		// A fact that cannot be written is learned again later.
		writing = writing.then(write).catch(() => {});
	});

	pi.on("session_shutdown", async () => {
		await writing;
	});

	pi.registerCommand("facts", {
		description: "Show what Saturn learned about this repository, or forget a fact",
		handler: async (_args, ctx) => {
			await writing;
			await showFacts(store, ctx);
		},
	});
}

async function showFacts(store: RepositoryStore<FactFile> | undefined, ctx: ExtensionCommandContext): Promise<void> {
	if (!store) return ctx.ui.notify("Facts are kept per git repository, and this folder is in none.", "info");
	const entries = Object.entries((await store.read()).facts);
	if (entries.length === 0) {
		return ctx.ui.notify(`Nothing learned here yet. A fact needs ${CONFIRMATIONS} sessions that agree.`, "info");
	}
	const options = new Map(
		entries
			.sort(([, a], [, b]) => b.confirmedBy.length - a.confirmedBy.length)
			.map(([key, fact]) => [
				isConfirmed(fact)
					? describe(fact)
					: `${describe(fact)} (seen in ${fact.confirmedBy.length} of ${CONFIRMATIONS} sessions)`,
				{ key, fact },
			]),
	);
	const chosen = options.get(
		(await ctx.ui.select("Facts about this repository. Choose one to forget", [...options.keys()])) ?? "",
	);
	if (
		!chosen ||
		!(await ctx.ui.confirm("Forget this fact?", `${describe(chosen.fact)} Saturn will not learn it again.`))
	)
		return;
	await store.update((file) => {
		delete file.facts[chosen.key];
		file.forgotten.push(chosen.key);
	});
	if (chosen.fact.saved) await retireInBrain(chosen.fact, "The user removed it in Saturn.", ctx.cwd);
	ctx.ui.notify("Forgotten. New sessions start without it.", "info");
}

function isUnsaved(fact: Fact): boolean {
	return isConfirmed(fact) && !fact.saved;
}

/** Saves confirmed facts in the brain. Without AgentMesh, or in a folder it has no project for, they stay in Saturn. */
async function saveToBrain(store: RepositoryStore<FactFile>, file: FactFile, cwd: string): Promise<void> {
	const saved: string[] = [];
	for (const [key, fact] of Object.entries(file.facts)) {
		if (!isUnsaved(fact)) continue;
		const evidence = `seen by Saturn in ${CONFIRMATIONS} sessions`;
		const entry = [
			"--title",
			brainTitle(fact),
			"--body",
			describe(fact),
			"--status",
			"verified",
			"--evidence",
			evidence,
		];
		const result = await runAgentmesh(["brain", "learn", "--registered-only", "--kind", "command", ...entry], cwd);
		if (result.kind === "failed") return;
		saved.push(key);
	}
	if (saved.length === 0) return;
	await store.update((data) => {
		for (const key of saved) if (data.facts[key]) data.facts[key].saved = true;
	});
}

async function retireInBrain(fact: Fact, reason: string, cwd: string): Promise<void> {
	await runAgentmesh(["brain", "retire", "--kind", "command", "--title", brainTitle(fact), "--reason", reason], cwd);
}

function brainTitle(fact: Fact): string {
	return fact.kind === "command" ? `Works: ${fact.form}` : `Use ${fact.form} instead of ${fact.broken}`;
}
