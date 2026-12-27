// What Claude Code and its hooks ask the user: approvals, and questions with answers to choose from.

import type { ExtensionUIContext } from "../../core/extensions/types.ts";
import {
	type ClaudeQuestion,
	formatPermissionPrompt,
	type PermissionDecision,
	type PermissionRequest,
} from "./protocol.ts";

const OTHER = "Something else";
const DONE = "Done";

export async function askPermission(
	ui: ExtensionUIContext,
	request: PermissionRequest,
	signal: AbortSignal,
): Promise<PermissionDecision> {
	const choice = await ui.select(formatPermissionPrompt(request), ["Allow", "Deny"], {
		signal,
		blockedKind: "permission",
	});
	return choice === "Allow"
		? { kind: "allow", updatedInput: request.input }
		: { kind: "deny", message: "Denied by user in Saturn." };
}

/** Asks the questions in turn. Resolves to the answers by question, or undefined when the user dismisses one. */
export async function askQuestions(
	ui: ExtensionUIContext,
	questions: readonly ClaudeQuestion[],
	signal: AbortSignal,
): Promise<Record<string, string> | undefined> {
	const answers: Record<string, string> = {};
	for (const question of questions) {
		const answer = question.multiSelect ? await askMany(ui, question, signal) : await askOne(ui, question, signal);
		if (answer === undefined) return undefined;
		answers[question.question] = answer;
	}
	return answers;
}

async function askOne(
	ui: ExtensionUIContext,
	question: ClaudeQuestion,
	signal: AbortSignal,
): Promise<string | undefined> {
	const labels = question.options.map(describeOption);
	const choice = await ui.select(question.question, [...labels, OTHER], { signal });
	if (choice === OTHER) return ui.input(question.question, "Your answer", { signal });
	return question.options[labels.indexOf(choice ?? "")]?.label;
}

async function askMany(
	ui: ExtensionUIContext,
	question: ClaudeQuestion,
	signal: AbortSignal,
): Promise<string | undefined> {
	const chosen = new Set<string>();
	for (;;) {
		const labels = question.options.map(
			(option) => `[${chosen.has(option.label) ? "x" : " "}] ${describeOption(option)}`,
		);
		const choice = await ui.select(`${question.question}\nChoose one or more.`, [...labels, OTHER, DONE], { signal });
		if (choice === undefined) return undefined;
		if (choice === DONE) return [...chosen].join(", ");
		if (choice === OTHER) {
			const answer = await ui.input(question.question, "Your answer", { signal });
			if (answer) return [...chosen, answer].join(", ");
			continue;
		}
		const { label } = question.options[labels.indexOf(choice)]!;
		if (!chosen.delete(label)) chosen.add(label);
	}
}

function describeOption({ label, description }: ClaudeQuestion["options"][number]): string {
	return description ? `${label}: ${description}` : label;
}
