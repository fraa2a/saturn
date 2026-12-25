/**
 * Saturn's rules for the providers it inherits from Pi: which account sign-ins it offers and which name its requests
 * carry. Upstream code stays as it is and asks this file. Sources: docs/saturn/providers.md at the repository root.
 */

import {
	type ApiKeyAuth,
	type ClientAttribution,
	type ClientIdentity,
	formatUserAgent,
	type OAuthAuth,
	type Provider,
} from "@earendil-works/pi-ai";
import { VERSION } from "../config.ts";

const APP = "Saturn";

const SATURN_ATTRIBUTION: ClientAttribution = {
	name: APP,
	url: "https://github.com/fraa2a/saturn",
	categories: ["cli-agent"],
};

/** Account sign-ins that are off, with what to do instead. */
const SIGN_INS_OFF: ReadonlyMap<string, string> = new Map([
	[
		"anthropic",
		"Saturn does not sign in to Claude accounts or use their tokens. Use Claude Code for your Claude plan, or an Anthropic API key in Saturn.",
	],
	[
		"google-ai-ultra",
		'Saturn has no Google AI Ultra sign-in: Google approves each app separately. Use a Gemini API key with the "google" provider.',
	],
]);

/** Why a provider's account sign-in is off and what to do instead, or undefined when it is not off. */
export function getSignInOffMessage(providerId: string): string | undefined {
	return SIGN_INS_OFF.get(providerId.trim().toLowerCase());
}

/** The built-in provider as Saturn offers it, or undefined when Saturn does not offer it. */
export function applyProviderPolicy(provider: Provider): Provider | undefined {
	const { apiKey, oauth } = provider.auth;
	switch (provider.id) {
		case "google-ai-ultra":
			return undefined;
		case "anthropic":
			return { ...provider, auth: apiKey ? { apiKey: withoutClaudeAccountTokens(apiKey) } : {} };
		case "openai":
			return oauth ? { ...provider, auth: { ...provider.auth, oauth: withSaturnName(oauth) } } : provider;
		default:
			return provider;
	}
}

/** Claude account tokens carry this prefix wherever they are stored, also in API key fields. */
function isClaudeAccountToken(value: string | undefined): boolean {
	return value?.includes("sk-ant-oat") === true;
}

function withoutClaudeAccountTokens(auth: ApiKeyAuth): ApiKeyAuth {
	return {
		...auth,
		resolve: async (input) => {
			if (isClaudeAccountToken(input.credential?.key)) return undefined;
			return auth.resolve({
				...input,
				ctx: {
					...input.ctx,
					env: async (name) => {
						if (name === "ANTHROPIC_OAUTH_TOKEN") return undefined;
						const value = await input.ctx.env(name);
						return isClaudeAccountToken(value) ? undefined : value;
					},
				},
			});
		},
	};
}

/** OpenAI asks each open-source app to register under its own name. */
function withSaturnName(oauth: OAuthAuth): OAuthAuth {
	return { ...oauth, login: (interaction, options) => oauth.login(interaction, { agentName: APP, ...options }) };
}

/**
 * Providers whose account sign-in uses another app's client and whose rules on names are unclear: requests keep the
 * `User-Agent` Pi sends.
 */
const PI_USER_AGENT_PROVIDERS: ReadonlySet<string> = new Set(["github-copilot", "meta", "openai-codex", "xai"]);

/** How a request for `model` identifies Saturn to its provider. */
export function getSaturnIdentity(model: { provider: string; api: string }): ClientIdentity {
	// Radius and its gateways speak pi-messages and know Pi's own client.
	if (model.api === "pi-messages" || PI_USER_AGENT_PROVIDERS.has(model.provider)) {
		return {
			userAgent: "detailed",
			version: VERSION,
			client: "pi-coding-agent",
			attribution: SATURN_ATTRIBUTION,
		};
	}
	const piUserAgent = formatUserAgent({ userAgent: "detailed", version: VERSION, client: "" });
	return { userAgent: { custom: piUserAgent.replace(/^pi\//, "saturn/") }, attribution: SATURN_ATTRIBUTION };
}
