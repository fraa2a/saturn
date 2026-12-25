import { join } from "node:path";
import { getDocsPath } from "../config.ts";
import { getSignInOffMessage } from "./saturn-provider-policy.ts";

const UNKNOWN_PROVIDER = "unknown";

export function getProviderLoginHelp(): string {
	return [
		"Use /login to log into a provider via OAuth or API key. See:",
		`  ${join(getDocsPath(), "providers.md")}`,
		`  ${join(getDocsPath(), "models.md")}`,
	].join("\n");
}

/** `ignoredProviders`: providers whose stored account sign-in Saturn does not use. */
export function formatNoModelsAvailableMessage(ignoredProviders: Iterable<string> = []): string {
	const notes = [...ignoredProviders].map(getSignInOffMessage);
	return ["No models available.", ...notes, getProviderLoginHelp()].filter(Boolean).join(" ");
}

export function formatNoModelSelectedMessage(): string {
	return `No model selected.\n\n${getProviderLoginHelp()}\n\nThen use /model to select a model.`;
}

export function formatNoApiKeyFoundMessage(provider: string): string {
	const providerDisplay = provider === UNKNOWN_PROVIDER ? "the selected model" : provider;
	const note = getSignInOffMessage(provider);
	return `No API key found for ${providerDisplay}.${note ? ` ${note}` : ""}\n\n${getProviderLoginHelp()}`;
}
