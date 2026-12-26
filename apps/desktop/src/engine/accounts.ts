/** Providers the user is signed in to, and the sign-in itself, over the same credentials as the terminal's Saturn. */

import { randomUUID } from "node:crypto";
import type { AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Account, SignInStep } from "../shared/api.ts";

const CATALOG_TIMEOUT_MS = 15_000;

export class Accounts {
	private readonly onStep: (step: SignInStep) => void;
	private readonly answers = new Map<string, (value: string) => void>();
	private current: AbortController | undefined;

	constructor(onStep: (step: SignInStep) => void) {
		this.onStep = onStep;
	}

	async list(): Promise<Account[]> {
		// Read again each time: a terminal may have signed in or out meanwhile.
		const runtime = await ModelRuntime.create({ allowModelNetwork: false });
		const stored = new Map((await runtime.listCredentials()).map(({ providerId, type }) => [providerId, type]));
		return Promise.all(
			runtime.getProviders().map(async ({ id, name, auth }) => ({
				id,
				name,
				connected: stored.has(id)
					? stored.get(id) === "oauth"
						? ("account" as const)
						: ("api_key" as const)
					: (await runtime.checkAuth(id))
						? ("environment" as const)
						: undefined,
				canSignIn: auth.oauth !== undefined,
				canUseKey: auth.apiKey?.login !== undefined,
			})),
		);
	}

	async signIn(providerId: string, method: "account" | "api_key"): Promise<void> {
		this.cancel();
		const attempt = new AbortController();
		this.current = attempt;
		try {
			const runtime = await ModelRuntime.create({ allowModelNetwork: false });
			await runtime.login(
				providerId,
				method === "account" ? "oauth" : "api_key",
				this.createInteraction(attempt.signal),
			);
			// Some providers have no models until their list is read once. A failure leaves it to the next start.
			await runtime
				.refresh({ providers: [providerId], signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) })
				.catch(() => undefined);
		} finally {
			if (this.current === attempt) this.current = undefined;
		}
	}

	answer(id: string, value: string): void {
		this.answers.get(id)?.(value);
	}

	cancel(): void {
		this.current?.abort();
	}

	async signOut(providerId: string): Promise<void> {
		const runtime = await ModelRuntime.create({ allowModelNetwork: false });
		await runtime.logout(providerId);
	}

	private createInteraction(signal: AbortSignal): AuthInteraction {
		return {
			signal,
			prompt: (prompt) => this.ask(prompt, signal),
			notify: (event) => {
				switch (event.type) {
					case "auth_url":
						return this.onStep({ kind: "browser", url: event.url, instructions: event.instructions });
					case "device_code":
						return this.onStep({
							kind: "code",
							code: event.userCode,
							url: event.verificationUriComplete ?? event.verificationUri,
						});
					default:
						return this.onStep({ kind: "info", message: event.message });
				}
			},
		};
	}

	private ask(prompt: AuthPrompt, attempt: AbortSignal): Promise<string> {
		const id = randomUUID();
		// The browser can finish a step before the user pastes its code: only that question is withdrawn then.
		const signal = prompt.signal ? AbortSignal.any([attempt, prompt.signal]) : attempt;
		return new Promise<string>((resolve, reject) => {
			const finish = () => {
				this.answers.delete(id);
				signal.removeEventListener("abort", withdraw);
			};
			const withdraw = () => {
				finish();
				this.onStep({ kind: "withdrawn", id });
				reject(new Error("Login cancelled"));
			};
			if (signal.aborted) return withdraw();
			signal.addEventListener("abort", withdraw, { once: true });
			this.answers.set(id, (value) => {
				finish();
				resolve(value);
			});
			this.onStep(
				prompt.type === "select"
					? { kind: "choose", id, message: prompt.message, options: [...prompt.options] }
					: {
							kind: "ask",
							id,
							secret: prompt.type === "secret",
							message: prompt.message,
							placeholder: prompt.placeholder,
						},
			);
		});
	}
}
