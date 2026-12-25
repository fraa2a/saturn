import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";
import unusedToolsExtension from "../../src/extensions/unused-tools/index.ts";
import { countPrompt, emptyUsage, isUnused } from "../../src/extensions/unused-tools/usage.ts";
import { createHarness, createTestUiContext, type Harness } from "./harness.ts";

describe("counting", () => {
	it("waits for ten prompts over two sessions", () => {
		const file = emptyUsage();
		for (let i = 0; i < 12; i++) countPrompt(file, ["deploy"], new Set(), i === 0);
		expect(isUnused(file, "deploy")).toBe(false);
		countPrompt(file, ["deploy"], new Set(), true);
		expect(isUnused(file, "deploy")).toBe(true);
	});

	it("starts again when the tool is used", () => {
		const file = emptyUsage();
		for (let i = 0; i < 5; i++) countPrompt(file, ["deploy"], new Set(), true);
		expect(isUnused(file, "deploy")).toBe(true);
		countPrompt(file, ["deploy"], new Set(["deploy"]), true);
		expect(isUnused(file, "deploy")).toBe(false);
	});
});

const registerPlugin = (pi: ExtensionAPI) => {
	for (const name of ["deploy", "lookup"]) {
		pi.registerTool({
			name,
			label: name,
			description: `The ${name} tool`,
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: undefined }),
		});
	}
};

describe("sessions", () => {
	let agentDir: string;
	let repository: string;
	const harnesses: Harness[] = [];

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "saturn-tools-"));
		repository = mkdtempSync(join(tmpdir(), "saturn-tools-repo-"));
		execFileSync("git", ["init", "-q"], { cwd: repository });
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		// Every session has its own folder; they belong to one repository.
		vi.stubEnv("GIT_DIR", join(repository, ".git"));
	});

	afterEach(() => {
		for (const harness of harnesses.splice(0)) harness.cleanup();
		for (const dir of [agentDir, repository]) rmSync(dir, { recursive: true, force: true });
	});

	/** Starts a session with a plugin of two tools and sends one prompt, in which the model uses `lookup`. */
	async function runSession() {
		const harness = await createHarness({ extensionFactories: [registerPlugin, unusedToolsExtension] });
		harnesses.push(harness);
		const notices: string[] = [];
		let request = "";
		await harness.session.bindExtensions({
			uiContext: createTestUiContext({ notify: (message) => void notices.push(message) }),
		});
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("lookup", {}), { stopReason: "toolUse" }),
			(context) => {
				request = JSON.stringify(context);
				return fauxAssistantMessage("done");
			},
		]);
		await harness.session.prompt("look it up");
		return { harness, notices, request };
	}

	it("leave out what five sessions did not use until /tools brings it back", async () => {
		for (let i = 0; i < 5; i++) {
			const { harness } = await runSession();
			expect(harness.session.getActiveToolNames()).toContain("deploy");
		}
		const { harness, notices, request } = await runSession();
		expect(harness.session.getActiveToolNames()).toContain("lookup");
		expect(harness.session.getActiveToolNames()).not.toContain("deploy");
		expect(request).toContain("did not use them: deploy.");
		expect(request).not.toContain("The deploy tool");
		expect(notices).toEqual(["Not loaded, unused in this repository: deploy. /tools brings them back."]);

		expect((await runSession()).notices).toEqual([]);
		await harness.session.prompt("/tools deploy");
		expect(harness.session.getActiveToolNames()).toContain("deploy");
		expect((await runSession()).harness.session.getActiveToolNames()).toContain("deploy");
	});
});
