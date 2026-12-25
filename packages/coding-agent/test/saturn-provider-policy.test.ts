import type { CredentialStore } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/cli/args.ts";
import { getProviderCredential } from "../src/cli/auth-check.ts";
import { resolveCredentialForPrint } from "../src/cli/credential-print.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRegistry } from "../src/core/model-registry.ts";
import { findInitialModel } from "../src/core/model-resolver.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

const CLAUDE_TOKEN = "sk-ant-oat01-made-up";

function accountToken(access: string) {
	return { type: "oauth" as const, access, refresh: "made-up", expires: Date.now() + 60 * 60_000 };
}

function createRuntime(credentials: CredentialStore = AuthStorage.inMemory()) {
	return ModelRuntime.create({ credentials, modelsPath: null });
}

/** Provider variables that may be set on the machine running the tests. */
const PROVIDER_ENV = [
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_OAUTH_TOKEN",
	"ANTHROPIC_FEDERATION_RULE_ID",
];

describe("Saturn provider policy", () => {
	beforeEach(() => {
		for (const name of PROVIDER_ENV) vi.stubEnv(name, undefined);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("offers every account sign-in except Claude and Google AI Ultra", async () => {
		const runtime = await createRuntime();
		const signIns = runtime.getProviders().filter((provider) => provider.auth.oauth);
		expect(signIns.map((provider) => provider.id).sort()).toEqual([
			"github-copilot",
			"kimi-coding",
			"meta",
			"openai",
			"openai-codex",
			"openrouter",
			"radius",
			"xai",
		]);
		expect(runtime.getProvider("anthropic")?.auth.apiKey?.login).toBeTypeOf("function");
		expect(runtime.getProvider("google")?.auth.apiKey?.login).toBeTypeOf("function");
		expect(runtime.getProvider("google-ai-ultra")).toBeUndefined();
	});

	it("ignores stored account tokens and still lets the user remove them", async () => {
		const credentials = AuthStorage.inMemory({
			anthropic: accountToken(CLAUDE_TOKEN),
			"google-ai-ultra": accountToken("made-up-google-token"),
		});
		const runtime = await createRuntime(credentials);

		expect(await runtime.getAuth("anthropic")).toBeUndefined();
		expect(await runtime.getAuth("google-ai-ultra")).toBeUndefined();
		expect(runtime.getProviderAuthStatus("anthropic")).toEqual({ configured: false });
		expect(await runtime.listCredentials()).toEqual([]);
		expect([...runtime.getIgnoredProviders()].sort()).toEqual(["anthropic", "google-ai-ultra"]);

		await runtime.logout("anthropic");
		expect(await credentials.read("anthropic")).toBeUndefined();
	});

	it("uses an API key from the environment next to an ignored account token", async () => {
		vi.stubEnv("ANTHROPIC_API_KEY", "made-up-api-key");
		const credentials = AuthStorage.inMemory({ anthropic: accountToken(CLAUDE_TOKEN) });
		const runtime = await createRuntime(credentials);

		expect((await runtime.getAuth("anthropic"))?.auth.apiKey).toBe("made-up-api-key");
		expect(await getProviderCredential("anthropic", runtime, credentials, { refresh: false })).toBe(
			"made-up-api-key",
		);
		expect(await resolveCredentialForPrint(parseArgs(["--provider", "anthropic"]), runtime, "api_key")).toBe(
			"made-up-api-key",
		);
	});

	it("ignores Claude account tokens in environment variables and API key fields", async () => {
		vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", "made-up-token");
		vi.stubEnv("ANTHROPIC_AUTH_TOKEN", CLAUDE_TOKEN);
		expect(await (await createRuntime()).getAuth("anthropic")).toBeUndefined();

		vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "made-up-gateway-token");
		expect((await (await createRuntime()).getAuth("anthropic"))?.auth.headers).toEqual({
			Authorization: "Bearer made-up-gateway-token",
		});

		const stored = await createRuntime(AuthStorage.inMemory({ anthropic: { type: "api_key", key: CLAUDE_TOKEN } }));
		expect(await stored.getAuth("anthropic")).toBeUndefined();
		expect(await stored.getAuth("anthropic", { apiKey: CLAUDE_TOKEN })).toBeUndefined();
	});

	it("leaves a plugin's own sign-in alone", async () => {
		const runtime = await createRuntime(AuthStorage.inMemory({ anthropic: accountToken("plugin-token") }));
		new ModelRegistry(runtime).registerProvider("anthropic", {
			oauth: {
				name: "Plugin sign-in",
				login: async () => accountToken("plugin-token"),
				refreshToken: async (credentials) => credentials,
				getApiKey: (credentials) => credentials.access,
			},
		});
		expect(runtime.hasConfiguredAuth("anthropic")).toBe(true);
		expect((await runtime.getAuth("anthropic"))?.auth.apiKey).toBe("plugin-token");
	});

	it("introduces itself to OpenAI as Saturn", async () => {
		const runtime = await createRuntime();
		const controller = new AbortController();
		let authorizeUrl: string | undefined;
		const login = runtime.login(
			"openai",
			"oauth",
			{
				signal: controller.signal,
				prompt: async (prompt) => (prompt.type === "select" ? prompt.options[0]!.id : new Promise(() => {})),
				notify: (event) => {
					if (event.type === "auth_url") {
						authorizeUrl = event.url;
						controller.abort();
					}
				},
			},
			{ getDeviceId: () => "00000000-0000-4000-8000-000000000000" },
		);
		await expect(login).rejects.toThrow();
		expect(new URL(authorizeUrl!).searchParams.get("agent_name_hint")).toBe("Saturn");
	});

	it.each([
		["anthropic", { type: "api_key" as const, key: "made-up" }],
		["google", { type: "api_key" as const, key: "made-up" }],
		["openai-codex", accountToken("made-up")],
	])("starts with a model of the only connected provider: %s", async (provider, credential) => {
		const modelRuntime = await createRuntime(AuthStorage.inMemory({ [provider]: credential }));
		const result = await findInitialModel({
			scopedModels: [],
			isContinuing: false,
			defaultProvider: "xai",
			defaultModelId: "grok-4.7",
			modelRuntime,
		});
		expect(result.model?.provider).toBe(provider);
		expect(result.fallbackMessage).toBe("The default model xai/grok-4.7 is not available.");
	});
});
